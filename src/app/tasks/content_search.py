"""Background задачи загрузки контента.

Экспорт: bg_download_file, bg_download_manga, bg_download_joyreactor,
         bg_download_plugin, dl_plugin_page,
         start_background_task, download_tasks, download_tasks_lock
"""

import asyncio
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import time
from urllib.parse import urlparse

import httpx
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from typing import cast

from ..config import (
    _AUDIO_EXTS,
    _AUTO_TAG_MAP,
    _IMAGE_EXTS,
    _VIDEO_EXTS,
    HTTP_TIMEOUT_LONG,
    HTTP_TIMEOUT_MEDIUM,
    load_settings,
)
from ..database import (
    _NHENTAI_TYPE_MAP,
    _ensure_categories,
    find_file_in_db,
    get_async_session,
)
from ..helpers import log_debug, log_error, log_info
from ..state import spawn_task


# ── Background download manager ──

download_tasks = {}
download_tasks_lock = asyncio.Lock()


def start_background_task(task_type, fn, *args, **kwargs):
    """Запускает background задачу. Возвращает task_id.

    Синхронная обёртка: вызывается из async-роутов без await (тесты
    подменяют её sync-функцией, возвращающей task_id). Регистрация — в
    потоке event loop, поэтому простая запись в dict безопасна; статус
    задачи обновляется из фоновой корутины под asyncio.Lock.
    """
    task_id = secrets.token_hex(8)
    download_tasks[task_id] = {
        'type': task_type, 'status': 'running',
        'progress': 0, 'total': 0, 'errors': 0,
        'message': '', 'result_data': None
    }
    log_info('[BgTask] start task_id=%s type=%s fn=%s', task_id, task_type, fn.__name__)

    async def _run():
        try:
            result = fn(*args, **kwargs)
            if asyncio.iscoroutine(result):
                result = await result
            if isinstance(result, tuple):
                result = result[0]
            async with download_tasks_lock:
                t = download_tasks[task_id]
                t['status'] = 'completed'
                t['result_data'] = result if isinstance(result, dict) else None
            log_info('[BgTask] completed task_id=%s type=%s', task_id, task_type)
        except Exception as e:
            async with download_tasks_lock:
                t = download_tasks.get(task_id, {})
                t['status'] = 'failed'
                t['message'] = str(e)
            log_error('[BgTask] FAILED task_id=%s type=%s: %s', task_id, task_type, e)

    spawn_task(f'bg-dl:{task_type}:{task_id}', _run())
    return task_id


# ── Вспомогательные функции ──

def _video_has_audio(filepath):
    """Проверяет наличие аудиодорожки через ffprobe."""
    ffprobe = shutil.which('ffprobe')
    if not ffprobe:
        return False
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
             '--', filepath],
            capture_output=True, text=True, timeout=5
        )
        return result.returncode == 0 and result.stdout.strip() == 'audio'
    except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError):
        return False


def _get_auto_tags(filepath):
    """Return auto-tags based on file extension + audio detection for video."""
    ext = os.path.splitext(filepath)[1].lower()
    tags = _AUTO_TAG_MAP.get(ext, '')
    if ext in _VIDEO_EXTS and tags and _video_has_audio(filepath):
        tags += ',sound'
    return tags


def _get_aspect_ratio_tag(width, height):
    """Return aspect ratio tag like '16:9', '4:3' from width/height."""
    if not width or not height:
        return ''
    try:
        g = math.gcd(width, height)
        return f'{width // g}:{height // g}'
    except Exception:
        return ''


def _get_file_type(ext):
    """Returns 'image', 'video', 'audio', or 'other' based on file extension."""
    if ext in _IMAGE_EXTS:
        return 'image'
    if ext in _VIDEO_EXTS:
        return 'video'
    if ext in _AUDIO_EXTS:
        return 'audio'
    return 'other'


def _get_image_dimensions(filepath):
    """Returns (width, height) tuple or (0, 0) for non-image files."""
    try:
        from PIL import Image
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0


def _compute_dhash(filepath):
    """Compute difference hash (dHash) for an image file."""
    try:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = None
        with Image.open(filepath) as img:
            gray = img.convert('L')
            small = gray.resize((9, 8), Image.Resampling.LANCZOS)
            data = small.tobytes()
            bits = []
            for y in range(8):
                row = y * 9
                for x in range(8):
                    bits.append('1' if data[row + x] > data[row + x + 1] else '0')
            hex_str = hex(int(''.join(bits), 2))[2:]
            return hex_str.zfill(16)
    except Exception:
        return ''


# ── Background задачи ──

async def bg_download_file(url: str, source: str, tags_str: str, tags_by_category: dict):
    """Download helper that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')
    if not re.match(r'^[a-zA-Z0-9]+$', source):
        raise ValueError('Invalid source name')

    _SOURCE_FOLDER = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
    source = _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = s.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    os.makedirs(target_dir, exist_ok=True)

    filename = os.path.basename(urlparse(url).path) or 'download'
    filename = os.path.basename(filename)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_LONG) as client:
            _headers: dict[str, str] = {'User-Agent': 'MediaVault/1.0'}
            if 'donmai.us' in urlparse(url).netloc:
                _headers['Referer'] = 'https://danbooru.donmai.us/'
            async with client.stream('GET', url, headers=_headers) as r:
                r.raise_for_status()
                with open(target_path, 'wb') as f:
                    async for chunk in r.aiter_bytes(chunk_size=8192):
                        f.write(chunk)
        was_downloaded = True

    if tags_str:
        rel_path = os.path.relpath(target_path, media_dir)
        existing = await find_file_in_db(rel_path)
        ext = os.path.splitext(target_path)[1].lower()
        ftype = _get_file_type(ext)
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        width = height = 0
        if ftype == 'image':
            width, height = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        gd = s.get('gallery_dir', 'Gallery')
        cd = s.get('comics_dir', 'Comics')
        dd = s.get('downloads_dir', 'Downloads')
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        async with get_async_session() as session:
            if existing:
                existing_tags = existing['tags'] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height, mtime=:mtime WHERE path=:path'),
                    {'tags': merged, 'width': width or existing.get('width', 0),
                     'height': height or existing.get('height', 0),
                     'mtime': int(os.path.getmtime(target_path)), 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': os.path.basename(rel_path), 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': width, 'height': height,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            await session.commit()

    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dr = {}
        for sc, tl in tags_by_category.items():
            if isinstance(tl, list):
                dr['tag_' + sc] = tl
        await _ensure_categories(dr)

    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)}


async def bg_download_manga(gid, media_id, num_pages, title, tags_str, overwrite=False):
    """Download helper for manga that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)

    # If overwrite requested, delete existing files
    if overwrite and os.path.isdir(target_dir):
        for f in os.listdir(target_dir):
            fp = os.path.join(target_dir, f)
            try:
                if os.path.isfile(fp):
                    os.remove(fp)
            except Exception:
                pass
        log_info('[BgTask] manga gid=%s: cleared existing files for re-download', gid)

    os.makedirs(target_dir, exist_ok=True)

    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        async with httpx.AsyncClient() as client:
            r = await client.get(f'https://nhentai.net/api/v2/galleries/{gid}', timeout=HTTP_TIMEOUT_MEDIUM,
                                headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'})
            if r.status_code == 200:
                d = r.json()
                for t in d.get('tags', []):
                    name = t.get('name', '')
                    ttype = t.get('type', 'tag')
                    if name:
                        api_tags.append(name)
                        api_tag_types[name] = ttype
                pages = d.get('pages', [])
                for _i, pg in enumerate(pages, 1):
                    path = pg.get('path', '')
                    if path:
                        page_urls.append(f"https://i.nhentai.net/{path}")
    except Exception:
        pass
    # Merge frontend tags with API tags
    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))
        log_debug('[BgTask] manga gid=%s: merged %d API tags with frontend tags -> %d total', gid, len(api_tags), len(all_tags))
    if not page_urls:
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    async def _dl(url, path):
        async with httpx.AsyncClient() as client:
            r = await client.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=HTTP_TIMEOUT_MEDIUM)
            r.raise_for_status()
            with open(path, 'wb') as f:
                f.write(r.content)

    downloaded = {}
    errors = 0
    dl_tasks = []
    dl_meta = []
    for n, url in enumerate(page_urls, 1):
        ext = url.rsplit('.', 1)[-1]
        filename = str(n) + '.' + ext
        target_path = os.path.join(target_dir, filename)
        if os.path.exists(target_path):
            downloaded[n] = (target_path, filename, ext)
            continue
        dl_tasks.append(_dl(url, target_path))
        dl_meta.append((n, filename, ext))
    total_pages = len(page_urls)
    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log_error('[BgTask] manga gid=%s: page %d FAILED: %s', gid, n, result)
            errors += 1
        else:
            downloaded[n] = (os.path.join(target_dir, filename), filename, ext)
            done = len(downloaded)
            log_debug('[BgTask] manga gid=%s: page %d/%d downloaded (%d/%d)',
                     gid, n, total_pages, done, total_pages)

    count = 0
    log_debug('[BgTask] manga gid=%s: saving %d pages to DB...', gid, len(downloaded))
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = 'image'
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        w, h = _get_image_dimensions(target_path)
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
            if api_tags:
                for tag in api_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': 'nhentai'}
                    )
            await session.commit()
        count += 1

    comics_id = None
    if count > 0:
        try:
            async with get_async_session() as session:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': 'nhentai', 'source_id': str(gid)}
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    if tags_str:
                        await session.execute(
                            text('UPDATE comics SET tags=:tags WHERE id=:id'),
                            {'tags': tags_str, 'id': comics_id}
                        )
                    await session.commit()
                    log_info('[BgTask] manga gid=%s: comics already exists id=%d, updated tags', gid, comics_id)
                else:
                    comics_title = title or 'NHentai #' + str(gid)
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f))
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover, :source, :source_id, :tags)'),
                        {'title': comics_title, 'cover': cover, 'source': 'nhentai',
                         'source_id': str(gid), 'tags': tags_str or None}
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p}
                        )
                    await session.commit()
                    log_info('[BgTask] manga gid=%s: comics created id=%d title="%s" pages=%d tags=%d',
                             gid, comics_id, comics_title, len(pages_rel), len(api_tags))
        except Exception as e:
            log_error('[BgTask] Comics auto-create failed for gid=%s: %s', gid, e)

    # Insert NHentai tags into tag_category_members for left panel
    if api_tags and api_tag_types:
        try:
            async with get_async_session() as session:
                for _ntype, cat in _NHENTAI_TYPE_MAP.items():
                    await session.execute(
                        text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                        {'name': cat, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')}
                    )
                for tag_name in api_tags:
                    ntype = api_tag_types.get(tag_name, 'tag')
                    cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                    await session.execute(
                        text("""
                            INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (:tag, :cat, 'nhentai', :ts, '')
                            ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = 'nhentai',
                                last_updated = excluded.last_updated,
                                site_id = excluded.site_id
                        """),
                        {'tag': tag_name, 'cat': cat, 'ts': int(time.time())}
                    )
                await session.commit()
                log_info('[BgTask] manga gid=%s: inserted %d tags into tag_category_members',
                         gid, len(api_tags))
        except Exception as e:
            log_error('[BgTask] Failed to insert NHentai categories for gid=%s: %s', gid, e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}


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


async def bg_download_plugin(site, manga_url, title, tags_str, scraper, request_comic=False, comic_title=''):
    """Background task: download all pages of a plugin manga.

    site — plugin search_site name (e.g. 'hentailive'), used for folder/source resolution.
    request_comic — if True and all downloaded files are images, create a comics entry.
    comic_title — optional custom title for the comics entry.
    """
    from ..plugins import get_plugin_download_folder

    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    if not scraper:
        raise ValueError(f'scraper for site "{site}" not available')

    dl_dir = s.get('downloads_dir', 'Downloads')
    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    # Resolve download folder from plugin metadata (generic, no hardcoded names)
    download_folder = get_plugin_download_folder(site) or site.capitalize()

    # Get pages via scraper
    pages = scraper.get_pages(manga_url)
    if not pages:
        raise ValueError('no pages returned from scraper')

    # Extract manga ID from URL
    manga_id = scraper._extract_manga_id(manga_url) or manga_url.rstrip('/').rsplit('/', 1)[-1]
    if manga_id and manga_id.endswith('.html'):
        manga_id = manga_id.rsplit('.', 1)[0]
    manga_id_str = str(manga_id)

    # Get tags for indexing (need early for folder naming)
    all_tags = set()
    if tags_str:
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                all_tags.add(t)

    # Try to get details for richer tags
    api_tags = []
    details = None
    details = scraper.get_details(manga_url)
    if details:
        inner = details.get('details') if isinstance(details, dict) else details
        if inner and inner.get('tags'):
            api_tags = []
            for t in (inner.get('tags', []) or []):
                tag_name = t.get('name', '') if isinstance(t, dict) else t
                if tag_name:
                    all_tags.add(tag_name)
                    api_tags.append(tag_name)
        if inner and inner.get('author'):
            author_val = inner['author']
            if isinstance(author_val, dict):
                author_name = author_val.get('username', '') or author_val.get('name', '')
            else:
                author_name = author_val
            if author_name:
                author_tag = 'author:' + author_name.replace(' ', '_')
                all_tags.add(author_tag)
                api_tags.append(author_tag)
        if inner and inner.get('series'):
            series_val = inner['series']
            if isinstance(series_val, dict):
                series_name = series_val.get('name', '') or series_val.get('title', '')
            else:
                series_name = series_val
            if series_name:
                series_tag = 'series:' + series_name.replace(' ', '_')
                all_tags.add(series_tag)
                api_tags.append(series_tag)
        if inner and inner.get('translator'):
            translator_val = inner['translator']
            if isinstance(translator_val, dict):
                translator_name = translator_val.get('name', '') or translator_val.get('username', '')
            else:
                translator_name = translator_val
            if translator_name:
                translator_tag = 'translator:' + translator_name.replace(' ', '_')
                all_tags.add(translator_tag)
                api_tags.append(translator_tag)

    def _slugify_tag(tag):
        return re.sub(r'[^\w\s-]', '', tag).strip().replace(' ', '-')[:50]

    sorted_tags = sorted(all_tags)
    tag_slugs = [_slugify_tag(t) for t in sorted_tags[:3] if _slugify_tag(t)]
    if tag_slugs:
        folder_name = '-'.join(tag_slugs) + '-' + manga_id_str
    else:
        folder_name = manga_id_str
    target_dir = os.path.join(media_dir, dl_dir, download_folder, folder_name)
    os.makedirs(target_dir, exist_ok=True)

    log_info('[BgTask] plugin site=%s manga=%s: target dir=%s, pages=%d', site, manga_id_str, target_dir, len(pages))

    merged_tags_str = ','.join(sorted(all_tags))

    # Download pages concurrently
    downloaded = {}
    errors = 0
    page_types = {}

    dl_tasks = []
    dl_meta = []
    for p in pages:
        n = p['page_number'] if isinstance(p, dict) else p.page_number
        page_content_type = ''
        if isinstance(p, dict):
            page_content_type = (p.get('type') or p.get('content_type') or '').lower()
        img_url = p.get('cdn_url') if isinstance(p, dict) else getattr(p, 'cdn_url', None) or ''
        if not img_url:
            img_url = p['image_url'] if isinstance(p, dict) else p.image_url
        if site == 'joyreactor' and '/manganew_thumbs/' in img_url:
            img_url = re.sub(r'img(\d)\.imgschan\.xyz/manganew_thumbs/', r'mimg\1.imgschan.xyz/manganew/', img_url)
        ext = img_url.rsplit('.', 1)[-1].split('?')[0] if '.' in img_url else 'jpg'
        filename = f"{n}.{ext}"
        target_path = os.path.join(target_dir, filename)
        page_types[n] = page_content_type
        if os.path.exists(target_path):
            downloaded[n] = (target_path, filename, ext)
            continue
        dl_tasks.append(dl_plugin_page(scraper, img_url, site))
        dl_meta.append((n, filename, ext, target_path))

    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext, target_path), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log_error('[BgTask] plugin site=%s manga=%s: page %d FAILED: %s', site, manga_id_str, n, result)
            errors += 1
        elif result and isinstance(result, bytes):
            with open(target_path, 'wb') as fout:
                fout.write(result)
            downloaded[n] = (target_path, filename, ext)
            log_debug('[BgTask] plugin site=%s manga=%s: page %d OK', site, manga_id_str, n)
        else:
            log_error('[BgTask] plugin site=%s manga=%s: page %d EMPTY', site, manga_id_str, n)
            errors += 1

    count = 0
    log_debug('[BgTask] plugin site=%s manga=%s: saving %d pages to DB...', site, manga_id_str, len(downloaded))

    any(t in ('video',) for t in page_types.values())
    all_images = all(t in ('image', 'gif', '') for t in page_types.values())
    should_create_comic = request_comic and len(downloaded) > 1 and all_images

    # Single session for all DB ops to avoid "database is locked" from thread contention
    async with get_async_session() as session:
        for n in sorted(downloaded):
            target_path, filename, ext = downloaded[n]
            rel_path = os.path.relpath(target_path, media_dir)
            ftype = 'image'
            auto_tags = _get_auto_tags(target_path)
            auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
            for t in merged_tags_str.split(','):
                t = t.strip()
                if t:
                    auto_set.add(t)
            stat = os.stat(target_path)
            w, h = _get_image_dimensions(target_path)
            ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
            if ar_tag:
                auto_set.add(ar_tag)
            merged = ','.join(sorted(auto_set))
            first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
            folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')

            existing_row = (
                await session.execute(text('SELECT tags FROM files WHERE path=:path'), {'path': rel_path})
            ).fetchone()
            if existing_row:
                existing_tags = existing_row[0] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height WHERE path=:path'),
                    {'tags': merged, 'width': w or 0, 'height': h or 0, 'path': rel_path}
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
            if api_tags:
                for tag in api_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': site}
                    )
            count += 1

            # Commit every 10 pages to keep WAL manageable
            if count % 10 == 0:
                await session.commit()

        await session.commit()

        # Insert tags into tag_category_members for category-aware display in lightbox
        if api_tags:
            try:
                for ttag in api_tags:
                    cat_name = 'general'
                    if ttag.startswith('author:'):
                        cat_name = 'artist'
                    elif ttag.startswith('series:'):
                        cat_name = 'copyright'
                    elif ttag.startswith('translator:'):
                        cat_name = 'translator'
                    await session.execute(
                        text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                        {'name': cat_name, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')}
                    )
                    await session.execute(
                        text("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (:tag, :cat, :site, :ts, '')
                            ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category, last_updated = excluded.last_updated,
                                site_id = excluded.site_id"""),
                        {'tag': ttag, 'cat': cat_name, 'site': site, 'ts': int(time.time())}
                    )
            except Exception:
                pass

        if request_comic:
            try:
                sorted_pages = sorted(
                    os.path.relpath(os.path.join(target_dir, f), media_dir)
                    for f in os.listdir(target_dir)
                    if os.path.isfile(os.path.join(target_dir, f)) and f.lower().endswith(('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'))
                )
                sorted_pages.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                meta_author = ''
                meta_series = ''
                meta_translator = ''
                if inner:
                    author_val = inner.get('author', '')
                    if isinstance(author_val, dict):
                        meta_author = author_val.get('username', '') or author_val.get('name', '')
                    else:
                        meta_author = author_val or ''
                    series_val = inner.get('series', '')
                    if isinstance(series_val, dict):
                        meta_series = series_val.get('name', '') or series_val.get('title', '')
                    else:
                        meta_series = series_val or ''
                    translator_val = inner.get('translator', '')
                    if isinstance(translator_val, dict):
                        meta_translator = translator_val.get('name', '') or translator_val.get('username', '')
                    else:
                        meta_translator = translator_val or ''
                metadata = {
                    'version': 1,
                    'title': title or f'{download_folder} #{manga_id_str}',
                    'source': site,
                    'source_id': manga_id_str,
                    'source_url': manga_url,
                    'author': meta_author,
                    'series': meta_series,
                    'translator': meta_translator,
                    'tags': sorted(all_tags),
                    'cover': sorted_pages[0] if sorted_pages else None,
                    'pages': sorted_pages,
                    'download_date': int(time.time()),
                }
                with open(os.path.join(target_dir, 'metadata.json'), 'w', encoding='utf-8') as mf:
                    json.dump(metadata, mf, ensure_ascii=False, indent=2)
                log_info('[BgTask] plugin site=%s manga=%s: metadata.json created', site, manga_id_str)
            except Exception as e:
                log_error('[BgTask] metadata.json creation failed for plugin site=%s manga=%s: %s', site, manga_id_str, e)

        comics_id = None
        if should_create_comic and count > 0:
            try:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': site, 'source_id': manga_id_str}
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    if merged_tags_str:
                        await session.execute(
                            text('UPDATE comics SET tags=:tags WHERE id=:id'),
                            {'tags': merged_tags_str, 'id': comics_id}
                        )
                    await session.commit()
                    log_info('[BgTask] plugin site=%s manga=%s: comics already exists id=%d, updated tags', site, manga_id_str, comics_id)
                else:
                    resolved_comic_title = comic_title or title or f'{download_folder} #{manga_id_str}'
                    _img_exts = ('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif')
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f)) and f.lower().endswith(_img_exts)
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover, :source, :source_id, :tags)'),
                        {'title': resolved_comic_title, 'cover': cover, 'source': site,
                         'source_id': manga_id_str, 'tags': merged_tags_str or None}
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p}
                        )
                    await session.commit()
                    log_info('[BgTask] plugin site=%s manga=%s: comics created id=%d title="%s" pages=%d tags=%d',
                             site, manga_id_str, comics_id, resolved_comic_title, len(pages_rel), len(all_tags))
            except Exception as e:
                log_error('[BgTask] Comics auto-create failed for plugin site=%s manga=%s: %s', site, manga_id_str, e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}


async def dl_plugin_page(scraper, img_url, site='plugin') -> bytes | None:
    """Download one page image via plugin scraper. Returns bytes or None."""
    try:
        return await asyncio.to_thread(scraper.download_image, img_url)
    except Exception as e:
        log_error('[plugin] site=%s download failed: %s: %s', site, img_url, e)
        return None
