"""bg_download_joyreactor: загрузка поста JoyReactor через GraphQL-клиент."""

import asyncio
import json
import os
import re
import time

import httpx
from sqlalchemy import text

from ..config import HTTP_TIMEOUT_MEDIUM, load_settings
from ..database import find_file_in_db, get_async_session
from ..helpers import log_debug, log_error, log_info
from .content_search_helpers import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_file_type,
    _get_image_dimensions,
)


def _joyreactor_slug(client, post, title=''):
    """Build a CDN-compatible filename slug from post tags/author.

    Prefers client._build_slug(post) (author username + tag names), which both
    JoyReactor clients implement; falls back to a slug derived from the post
    title. Output is sanitized to filename-safe characters and truncated.
    """
    slug = ''
    build = getattr(client, '_build_slug', None)
    if callable(build):
        try:
            slug = str(build(post))
        except Exception:
            slug = ''
    if not slug and title:
        slug = re.sub(r'[^a-zA-Z0-9-]', '-', title.lower()).strip('-')
    slug = re.sub(r'[^a-zA-Z0-9-]', '-', slug).strip('-')
    slug = re.sub(r'-+', '-', slug)
    return slug[:80].rstrip('-')


async def bg_download_joyreactor(post_id, title, tags_str, settings, mode='set'):
    """Background task: download all files from a JoyReactor post.

    1. Fetches post via GraphQLClient.get_post()
    2. mode='set': creates {media_dir}/Downloads/JoyReactor/{safe_title}_{post_id}/
       and writes a metadata.json; mode='files': downloads straight into
       {media_dir}/Downloads/JoyReactor/ without a post folder or metadata.json
    3. Downloads each content file (images, videos) as {slug}-{post_id+offset}.{ext}
    4. Indexes all downloaded files in the DB with tags
    """
    if mode not in ('files', 'set'):
        raise ValueError(f'Invalid JoyReactor download mode "{mode}"')
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    # ── Fetch post details via GraphQL ──
    credentials = settings.get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')

    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()

    details = await client.get_post(post_id)
    if not details or not details.post:
        raise ValueError(f'Post {post_id} not found')

    contents = details.contents or []
    if not contents:
        raise ValueError(f'Post {post_id} has no downloadable content')

    try:
        post_numeric = int(post_id)
    except (TypeError, ValueError):
        post_numeric = details.post.numeric_id

    # ── Create target directory ──
    dl_dir = settings.get('downloads_dir', 'Downloads')
    # Slug from post tags (CDN-compatible), fallback to title / post id
    slug = _joyreactor_slug(client, details.post, title)
    if not slug:
        slug = str(post_numeric)
    joy_dir = os.path.join(media_dir, dl_dir, 'JoyReactor')
    if mode == 'set':
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80] if title else ''
        folder_name = f'{safe_title}_{post_id}' if safe_title else str(post_id)
        target_dir = os.path.join(joy_dir, folder_name)
    else:
        target_dir = joy_dir
    os.makedirs(target_dir, exist_ok=True)

    gd = settings.get('gallery_dir', 'Gallery')
    cd = settings.get('comics_dir', 'Comics')
    dd = settings.get('downloads_dir', 'Downloads')

    # ── Build tags ──
    all_tags = set()
    if tags_str:
        all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
    if details.post.tags:
        for tag in details.post.tags:
            if tag.name:
                all_tags.add(tag.name)

    # ── Download all content files ──
    headers = {
        'User-Agent': 'MediaVault/1.0',
        'Referer': 'https://joyreactor.cc/',
    }

    downloaded = {}
    errors = 0

    async def _dl_file(url, path):
        async with httpx.AsyncClient() as client:
            r = await client.get(url, headers=headers, timeout=HTTP_TIMEOUT_MEDIUM)
            r.raise_for_status()
            with open(path, 'wb') as f:
                f.write(r.content)

    dl_tasks = []
    dl_meta = []
    for i, content in enumerate(contents):
        url = content.url
        if not url:
            log_error('[BgTask] joyreactor post=%s: content %d has no url, skipping', post_id, i + 1)
            errors += 1
            continue

        ext = url.rsplit('.', 1)[-1].split('?')[0] if '.' in url else ''
        if not ext or len(ext) > 6:
            if content.content_type == 'video':
                ext = 'webm'
            else:
                ext = 'jpg'

        filename = f'{slug}-{post_numeric + i}.{ext}'
        target_path = os.path.join(target_dir, filename)

        if os.path.exists(target_path):
            downloaded[i] = (target_path, filename, ext)
            continue

        dl_tasks.append(_dl_file(url, target_path))
        dl_meta.append((i, filename, ext))

    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext), result in zip(dl_meta, dl_results):
        target_path = os.path.join(target_dir, filename)
        if isinstance(result, Exception):
            log_error('[BgTask] joyreactor post=%s: file %d FAILED: %s', post_id, n + 1, result)
            errors += 1
        else:
            downloaded[n] = (target_path, filename, ext)
            log_debug('[BgTask] joyreactor post=%s: file %d/%d downloaded',
                      post_id, n + 1, len(contents))

    # ── Index downloaded files in DB ──
    count = 0
    log_debug('[BgTask] joyreactor post=%s: saving %d files to DB...', post_id, len(downloaded))
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = _get_file_type(ext)
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in all_tags:
            auto_set.add(t)
        stat = os.stat(target_path)
        w, h = _get_image_dimensions(target_path) if ftype == 'image' else (0, 0)
        ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        existing = await find_file_in_db(rel_path)
        async with get_async_session() as session:
            if existing:
                existing_tags = existing['tags'] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height WHERE path=:path'),
                    {'tags': merged, 'width': w or existing.get('width', 0),
                     'height': h or existing.get('height', 0), 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': filename, 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            # Save individual tags to file_tags table
            if all_tags:
                for tag in all_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': 'joyreactor'}
                    )
            await session.commit()
        count += 1

    # ── metadata.json for set mode (following bg_download_plugin convention) ──
    if mode == 'set':
        try:
            files = [filename for _, (_, filename, _) in sorted(downloaded.items())]
            metadata = {
                'version': 1,
                'post_id': str(post_numeric),
                'slug': slug,
                'title': title or (details.post.title or f'JoyReactor post {post_numeric}'),
                'source': 'joyreactor',
                'source_id': str(post_numeric),
                'source_url': f'https://joyreactor.cc/post/{post_numeric}',
                'tags': sorted(all_tags),
                'count': len(downloaded),
                'files': files,
                'cover': files[0] if files else None,
                'download_date': int(time.time()),
            }
            with open(os.path.join(target_dir, 'metadata.json'), 'w', encoding='utf-8') as mf:
                json.dump(metadata, mf, ensure_ascii=False, indent=2)
            log_info('[BgTask] joyreactor post=%s: metadata.json created', post_id)
        except Exception as e:
            log_error('[BgTask] joyreactor post=%s: metadata.json creation failed: %s', post_id, e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': '' if mode == 'files' else target_dir}