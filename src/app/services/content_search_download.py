"""Content-search download operations — extracted from routes/content_search.py.

Single-file download (_download_content) and NHentai manga download logic.
No route handlers here — only callable operations.
"""

import asyncio
import os
import re
import time
from typing import cast

import httpx
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ..config import HTTP_TIMEOUT_LONG, HTTP_TIMEOUT_MEDIUM, load_settings
from ..database import (
    _NHENTAI_TYPE_MAP,
    _ensure_categories,
    find_file_in_db,
    get_async_session,
)
from ..helpers import log_debug, log_debug_red, log_error, log_info
from ..i18n import _t
from ..plugins import get_plugin_download_folder
from ..tasks.content_search import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_file_type,
    _get_image_dimensions,
)

_SOURCE_FOLDER = {
    'r34': 'Rule34', 'dan': 'Danbooru',
    'nhentai': 'nHentai', 'eh': 'E-Hentai',
    'realbooru': 'Realbooru', 'gelbooru': 'Gelbooru', 'e621': 'E621',
}


async def _download_content(url: str, source: str, tags_str: str, tags_by_category: dict):
    """Shared logic for download endpoint."""
    log_debug_red('[ContentSearch] _download_content: source="%s" url="%s"', source, url[:80] if url else '')
    raw_source = source
    if not url or not source:
        log_debug_red('[ContentSearch] _download_content: missing url or source, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    if not re.match(r'^[a-zA-Z0-9]+$', source):
        return JSONResponse(status_code=400, content={'error': 'Invalid source name'})

    plugin_folder = get_plugin_download_folder(source)
    source = plugin_folder or _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = settings.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    try:
        os.makedirs(target_dir, exist_ok=True)
    except Exception as e:
        log_error('[ContentSearch] download: mkdir failed for target=%s: %s', target_dir, e)
        return JSONResponse(status_code=500, content={'error': 'download_failed'})

    from urllib.parse import urlparse
    parsed = urlparse(url)
    filename = os.path.basename(parsed.path) or 'download'
    filename = os.path.basename(filename)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        try:
            log_debug_red('[ContentSearch] download: fetching url="%s" -> "%s"', url[:80], target_path)
            async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_LONG) as client:
                _headers: dict[str, str] = {'User-Agent': 'MediaVault/1.0'}
                if 'donmai.us' in parsed.netloc:
                    _headers['Referer'] = 'https://danbooru.donmai.us/'
                async with client.stream('GET', url, headers=_headers) as r:
                    r.raise_for_status()
                    with open(target_path, 'wb') as f:
                        async for chunk in r.aiter_bytes(chunk_size=8192):
                            f.write(chunk)
            log_info('[ContentSearch] Downloaded: %s -> %s', url, target_path)
            was_downloaded = True
        except Exception as e:
            log_debug_red('[ContentSearch] download: fetch ERROR url="%s" error=%s', url[:80], e)
            return JSONResponse(status_code=500, content={'error': 'download_failed'})
    else:
        log_debug_red('[ContentSearch] download: file already exists: "%s"', target_path)

    rel_path = os.path.relpath(target_path, media_dir)

    if tags_str:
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
        name = os.path.basename(rel_path)
        width = height = 0
        if ftype == 'image':
            width, height = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        gd = settings.get('gallery_dir', 'Gallery')
        cd = settings.get('comics_dir', 'Comics')
        dd = settings.get('downloads_dir', 'Downloads')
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
                    {'path': rel_path, 'name': name, 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': width, 'height': height,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            await session.commit()
        log_info('[ContentSearch] Saved tags for %s: %d tags', rel_path, len(auto_set))

    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dan_result = {}
        for short_cat, tag_list in tags_by_category.items():
            if isinstance(tag_list, list):
                dan_result['tag_' + short_cat] = tag_list
        await _ensure_categories(dan_result)

    log_debug_red('[ContentSearch] _download_content: done path="%s" downloaded=%s tags_saved=%s', target_path, was_downloaded, bool(tags_str))
    from ..services import metrics
    metrics.record_download(raw_source)
    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)}


async def download_manga(gid, media_id, num_pages: int, title: str, tags_str: str) -> dict | JSONResponse:
    """Download all pages of an NHentai gallery into a subfolder."""
    if not gid or not media_id:
        return JSONResponse(status_code=400, content={'error': 'Missing gid or media_id'})

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    dl_dir = settings.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)
    try:
        os.makedirs(target_dir, exist_ok=True)
    except Exception as e:
        log_error('[ContentSearch] download-manga: mkdir failed for target=%s: %s', target_dir, e)
        return JSONResponse(status_code=500, content={'error': 'download_failed'})

    gd = settings.get('gallery_dir', 'Gallery')
    cd = settings.get('comics_dir', 'Comics')
    dd = settings.get('downloads_dir', 'Downloads')

    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        log_debug_red('[ContentSearch] download_manga: fetching nhentai api for gid=%s', gid)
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
                log_debug_red('[ContentSearch] download_manga: nhentai api ok, tags=%d page_urls=%d', len(api_tags), len(page_urls))
            else:
                log_debug_red('[ContentSearch] download_manga: nhentai api status=%d, using fallback urls', r.status_code)
    except Exception as e:
        log_debug_red('[ContentSearch] download_manga: nhentai api ERROR: %s, using fallback urls', e)

    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))

    if not page_urls:
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    log_info('[ContentSearch] Manga start: gid=%s title="%s" pages=%d dir=%s',
             gid, title or '(no title)', len(page_urls), target_dir)

    async def _dl_page(url, path):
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
        dl_tasks.append(_dl_page(url, target_path))
        dl_meta.append((n, filename, ext))

    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log_error('[ContentSearch] manga page %d FAILED: %s', n, result)
            errors += 1
        else:
            downloaded[n] = (os.path.join(target_dir, filename), filename, ext)

    count = 0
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

        log_debug('[ContentSearch] manga page %d/%d: OK %dx%d %.1fKB tags=%d',
                 n, len(page_urls), w, h, stat.st_size / 1024, len(auto_set))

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
            if api_tags:
                for tag in api_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': 'nhentai'},
                    )
            await session.commit()
        count += 1

    log_info('[ContentSearch] Manga downloaded: gid=%s, %d pages, %d errors', gid, count, errors)
    log_debug_red('[ContentSearch] download_manga: done gid=%s count=%d errors=%d dir=%s', gid, count, errors, target_dir)

    comics_id = None
    if count > 0:
        try:
            async with get_async_session() as session:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': 'nhentai', 'source_id': str(gid)},
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    log_info('[ContentSearch] manga gid=%s: comics already exists id=%d, skipping', gid, comics_id)
                else:
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f))
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    comics_title = title or 'NHentai #' + str(gid)
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover_path, :source, :source_id, :tags)'),
                        {'title': comics_title, 'cover_path': cover, 'source': 'nhentai',
                         'source_id': str(gid), 'tags': tags_str or None},
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) '
                                 'VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p},
                        )
                    await session.commit()
                    if api_tags and api_tag_types:
                        try:
                            for _ntype, cat in _NHENTAI_TYPE_MAP.items():
                                await session.execute(
                                    text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                                    {'name': cat, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')},
                                )
                            for tag_name in api_tags:
                                ntype = api_tag_types.get(tag_name, 'tag')
                                cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                                await session.execute(
                                    text("""
                                        INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                                        VALUES (:tag_name, :cat, 'nhentai', :ts, '')
                                        ON CONFLICT(tag_name) DO UPDATE SET
                                            category = excluded.category,
                                            source = 'nhentai',
                                            last_updated = excluded.last_updated,
                                            site_id = excluded.site_id
                                    """),
                                    {'tag_name': tag_name, 'cat': cat, 'ts': int(time.time())},
                                )
                            await session.commit()
                            log_info('[ContentSearch] manga gid=%s: inserted %d tags into tag_category_members',
                                     gid, len(api_tags))
                        except Exception as e:
                            log_error('[ContentSearch] Failed to insert NHentai categories for gid=%s: %s', gid, e)
                    log_info('[ContentSearch] Comics auto-created: id=%d title="%s" pages=%d', comics_id, comics_title, len(pages_rel))
        except Exception as e:
            log_error('[ContentSearch] Comics auto-create failed: %s', e)

    from ..services import metrics
    metrics.record_download('nhentai')
    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}
