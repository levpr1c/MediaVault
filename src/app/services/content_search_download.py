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

from ..config import HTTP_TIMEOUT_LONG, HTTP_TIMEOUT_MEDIUM, UA, load_settings, proxy_client_kwargs
from ..database import (
    _NHENTAI_TYPE_MAP,
    _ensure_categories,
    _ensure_r34_categories,
    find_file_in_db,
    get_async_session,
)
from ..helpers import log_debug, log_debug_red, log_error, log_info
from ..i18n import _t
from ..plugins import get_plugin_download_folder
from .db_index import index_downloaded_file
from .media_helpers import compute_md5, get_file_type

_SOURCE_FOLDER = {
    'r34': 'Rule34', 'dan': 'Danbooru',
    'nhentai': 'nHentai', 'eh': 'E-Hentai',
    'realbooru': 'Realbooru', 'gelbooru': 'Gelbooru', 'e621': 'E621',
}


async def _ensure_r34_download_categories(*, source, tags, post_id='', settings=None, target_path=''):
    """Categorize R34 content-search download tags with authoritative types.

    Preferred: keyed JSON lookup by post id (s=post&q=index&id={id}&fields=tag_info&json=1);
    fallback when id is absent: keyed md5 lookup of the downloaded file via the existing
    _fetch_rule34 path (tags=md5:{md5}&fields=tag_info). Both reuse the rule34:[uid,key]
    credential plumbing (presence-logging only, never key values) and the shared
    _parse_r34_tag_info / _ensure_r34_categories machinery (wire strings only,
    merge-only upsert with source='rule34'). Without creds (or on lookup failure)
    falls back to the existing :-prefix heuristic inside _ensure_r34_categories —
    behavior never regresses. Non-R34 sources and empty tag lists are no-ops.
    """
    s = (source or '').strip().lower()
    if s not in ('r34', 'rule34'):
        return
    tag_list = [t.strip() for t in tags.split(',') if t.strip()] if isinstance(tags, str) else []
    if not tag_list:
        return
    creds = ((settings or {}).get('credentials', {}) or {}).get('rule34', {}) or {}
    uid, key = creds.get('uid', ''), creds.get('key', '')
    log_debug_red('[ContentSearch] r34 categories: tags=%d post_id=%s uid=%s key=%s',
                  len(tag_list), post_id or 'NONE', 'SET' if uid else 'MISSING', 'SET' if key else 'MISSING')
    tag_info = {}
    if uid and key:
        try:
            from backends.api_raw import ApiRawBackend
            backend = ApiRawBackend()
            res = {}
            if post_id and str(post_id).strip().isdigit():
                res = await backend._fetch_rule34_by_id(str(post_id).strip(), uid, key)
            elif target_path:
                md5 = await asyncio.to_thread(compute_md5, target_path)
                if md5:
                    res = await backend._fetch_rule34(md5, uid, key)
            tag_info = (res or {}).get('tag_info', {}) or {}
        except Exception as e:
            log_debug_red('[ContentSearch] r34 categories: tag_info lookup ERROR: %s', e)
            tag_info = {}
    await _ensure_r34_categories(tag_list, tag_info or None)


async def _download_content(url: str, source: str, tags_str: str, tags_by_category: dict, post_id: str = ''):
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
            async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_LONG, **proxy_client_kwargs(settings)) as client:
                _headers: dict[str, str] = {'User-Agent': UA}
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
        ftype = get_file_type(ext)
        gd = settings.get('gallery_dir', 'Gallery')
        cd = settings.get('comics_dir', 'Comics')
        dd = settings.get('downloads_dir', 'Downloads')
        async with get_async_session() as session:
            res = await index_downloaded_file(
                session, rel_path=rel_path, target_path=target_path, ftype=ftype,
                existing=existing, extra_tags=tags_str,
                folder_map={gd: 'gallery', cd: 'comics', dd: 'downloads'},
                include_mtime=True, source=raw_source)
            await session.commit()
        log_info('[ContentSearch] Saved tags for %s: %d tags', rel_path, res['added'])

    # E621 ships the same native buckets (tag_artist/tag_character/...) as
    # Danbooru, so the same dict shape persists with its own source value.
    # Realbooru/Gelbooru have NO typed source anywhere — they intentionally
    # keep the untyped heuristic path (no fake category types invented).
    if tags_by_category and source.lower() in ('danbooru', 'dan', 'e621'):
        dan_result = {}
        for short_cat, tag_list in tags_by_category.items():
            if isinstance(tag_list, list):
                dan_result['tag_' + short_cat] = tag_list
        cat_source = 'e621' if source.lower() == 'e621' else 'danbooru'
        await _ensure_categories(dan_result, source=cat_source)

    if raw_source.strip().lower() in ('r34', 'rule34'):
        await _ensure_r34_download_categories(
            source=raw_source, tags=tags_str, post_id=post_id,
            settings=settings, target_path=target_path)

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
        async with httpx.AsyncClient(**proxy_client_kwargs(settings)) as client:
            r = await client.get(f'https://nhentai.net/api/v2/galleries/{gid}', timeout=HTTP_TIMEOUT_MEDIUM,
                                headers={'User-Agent': UA})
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
        async with httpx.AsyncClient(**proxy_client_kwargs(settings)) as client:
            r = await client.get(url, headers={'User-Agent': UA}, timeout=HTTP_TIMEOUT_MEDIUM)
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
        existing = await find_file_in_db(rel_path)
        async with get_async_session() as session:
            res = await index_downloaded_file(
                session, rel_path=rel_path, target_path=target_path, ftype=ftype,
                existing=existing, extra_tags=tags_str,
                file_tags=[(tag, 'nhentai') for tag in api_tags] if api_tags else None,
                folder_map={gd: 'gallery', cd: 'comics', dd: 'downloads'},
                include_mtime=False, dims_always=True, source='nhentai')
            await session.commit()
        log_debug('[ContentSearch] manga page %d/%d: OK %dx%d %.1fKB tags=%d',
                 n, len(page_urls), res['width'], res['height'], res['size'] / 1024, res['added'])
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
