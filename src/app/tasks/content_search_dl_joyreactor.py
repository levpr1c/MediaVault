"""bg_download_joyreactor: загрузка поста JoyReactor через GraphQL-клиент."""

import asyncio
import json
import os
import re
import time

import httpx
from ..config import HTTP_TIMEOUT_MEDIUM, UA, load_settings, proxy_client_kwargs
from ..database import find_file_in_db, get_async_session
from ..logging_setup import get_logger
from ..services.db_index import index_downloaded_file
from ..services.media_helpers import get_file_type
from backends.joyreactor.factory import get_joyreactor_client

log = get_logger(__name__)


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
    client = await get_joyreactor_client(settings)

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
        'User-Agent': UA,
        'Referer': 'https://joyreactor.cc/',
    }

    downloaded = {}
    errors = 0

    async def _dl_file(url, path):
        async with httpx.AsyncClient(**proxy_client_kwargs(settings)) as client:
            r = await client.get(url, headers=headers, timeout=HTTP_TIMEOUT_MEDIUM)
            r.raise_for_status()
            with open(path, 'wb') as f:
                f.write(r.content)

    dl_tasks = []
    dl_meta = []
    for i, content in enumerate(contents):
        url = content.url
        if not url:
            log.error(
                '[BgTask] joyreactor: content has no url, skipping',
                post=post_id,
                index=i + 1,
            )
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
            log.error('[BgTask] joyreactor: file FAILED', post=post_id, file_number=n + 1, error=result)
            errors += 1
        else:
            downloaded[n] = (target_path, filename, ext)
            log.debug(
                '[BgTask] joyreactor: file downloaded',
                post=post_id,
                file_number=n + 1,
                count_1=len(contents),
            )

    # ── Index downloaded files in DB ──
    count = 0
    log.debug('[BgTask] joyreactor: saving files to DB', post=post_id, count=len(downloaded))
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = get_file_type(ext)
        existing = await find_file_in_db(rel_path)
        async with get_async_session() as session:
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=target_path, ftype=ftype,
                existing=existing, extra_tags=all_tags,
                file_tags=[(tag, 'joyreactor') for tag in all_tags] if all_tags else None,
                folder_map={gd: 'gallery', cd: 'comics', dd: 'downloads'},
                include_mtime=False, source='joyreactor',
                post_id=str(post_numeric),
                # `Post.created_at` is an aware datetime parsed by the GraphQL
                # parser (backends/joyreactor/models.py); coerce_post_date turns
                # it into epoch seconds. `getattr` keeps duck-typed posts (tests,
                # older parsers) working — a missing date stays NULL.
                post_date=getattr(details.post, 'created_at', None))
            await session.commit()
        count += 1

    # ── metadata.json for set mode ──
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
            log.info('[BgTask] joyreactor: metadata.json created', post=post_id)
        except Exception as e:
            log.error('[BgTask] joyreactor: metadata.json creation failed', post=post_id, error=e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': '' if mode == 'files' else target_dir}