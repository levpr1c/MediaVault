"""Routes for tagfetch — auto/manual tag fetching.

Thin router: business logic lives in services/tagfetch_helpers.py and
services/tagfetch_ops.py; background coroutines in tasks/tagfetch_*.py.

Export: tagfetch_router
"""

import asyncio
import os
import traceback
from typing import cast

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import text

from ..auth import _admin_required, require_auth
from ..config import _DB_PATH
from ..database import (
    _has_non_meta_tags,
    find_file_in_db,
    get_async_session,
)
from ..helpers import log_debug, log_error, log_info
from ..services.cache import tag_read_cache
from ..services.tagfetch_helpers import (
    _check_internet,
    _filter_paths_by_folders,
    _walk_tree,
)
from ..services.tagfetch_ops import categories_post, check_status
from ..services.tagfetch_save import save_all_fetched, save_file
from ..services.tagfetch_scan import auto_scan_generator
from ..state import (
    api_cache,
    browse_status_cache,
    md5_cache,
    settings,
)
from ..tasks.scan import (
    ensure_auto_scan_table,
    ensure_scan_results_table,
    has_tags_found,
    is_auto_scanned,
    was_tags_not_found,
)

tagfetch_router = APIRouter()
# _db_lock: защищает блок записи прогресса/тегов в api_auto_scan. Единственный
# потребитель — async-генератор SSE, работающий в event loop → asyncio.Lock
# (Todo 14). Threading-версия была бы блокирующей для loop при контенции.
_db_lock = asyncio.Lock()


# Статус проверки для списка файлов (авто-режим Tagfetch).
@tagfetch_router.post('/api/auto_status')
async def api_auto_status(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return {}
    log_debug('auto_status checking %d paths', len(paths))
    await ensure_scan_results_table()
    result = {}
    for p in paths:
        md5 = md5_cache.get(p, '')
        status = 'no_tags'
        found_src = []
        has_db_tags = False
        row = None
        if os.path.exists(_DB_PATH):
            row = await find_file_in_db(p)
            if row and _has_non_meta_tags(row['tags']):
                has_db_tags = True
        if has_db_tags:
            status = 'db'
        elif await has_tags_found(p):
            status = 'found'
        elif await was_tags_not_found(p):
            status = 'not_found'
        elif md5:
            r34 = api_cache.get(f'{md5}_r34', {})
            dan = api_cache.get(f'{md5}_dan', {})
            if isinstance(r34, dict) and r34.get('tags'):
                found_src.append('r34')
            if isinstance(dan, dict) and dan.get('tags'):
                found_src.append('dan')
            if found_src:
                status = 'found'
        # File in DB with auto-tags only (or no MD5 yet) → needs checking
        elif row:
            status = 'no_tags'
        result[p] = {'status': status}
    return result


# Статус проверки для списка файлов (ручной режим Tagfetch).
@tagfetch_router.post('/api/check_status')
async def api_check_status(request: Request, user: dict = Depends(require_auth)):
    """Return per-file status (db/found/not_found/no_tags) for a list of file paths."""
    data = await request.json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return {}
    return await check_status(paths)


# Очистка кэша API/MD5 для одного файла.
@tagfetch_router.post('/api/clear_cache')
async def api_clear_cache(request: Request):
    """Clear API/MD5 cache for a single file (Tagfetch manual view)."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    rel_path = data.get('path', '') if data else ''
    if not rel_path:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    log_debug('clear_cache path=%s', rel_path)
    browse_status_cache.clear()
    md5 = md5_cache.get(rel_path, '')
    if md5:
        api_cache.pop(f'{md5}_r34', None)
        api_cache.pop(f'{md5}_dan', None)
        log_debug('clear_cache removed cache for md5=%s', md5)
    return {'ok': True}


# Популярные теги: GET — глобальная статистика.
@tagfetch_router.get('/api/popular_tags')
async def api_popular_tags_get(request: Request, user: dict = Depends(require_auth)):
    """Return aggregated list of popular tags (global counts from all files)."""
    if not os.path.exists(_DB_PATH):
        return {'tags': []}
    cached = tag_read_cache.get('popular_tags')
    if cached is not None:
        return cached
    try:
        async with get_async_session() as session:
            rows = (await session.execute(text('SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ""'))).fetchall()
        counter = {}
        for r in rows:
            tag_str = r[0]
            for t in tag_str.split(','):
                t = t.strip()
                if t:
                    counter[t] = counter.get(t, 0) + 1
        sorted_tags = sorted(counter.items(), key=lambda x: -x[1])
        payload = {'tags': [{'name': t, 'count': c} for t, c in sorted_tags]}
        tag_read_cache['popular_tags'] = payload
        return payload
    except Exception as e:
        log_error('tagfetch.py api_popular_tags_get: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# Популярные теги: POST — по конкретным путям.
@tagfetch_router.post('/api/popular_tags')
async def api_popular_tags_post(request: Request, user: dict = Depends(require_auth)):
    """Return contextual tag counts for given paths."""
    if not os.path.exists(_DB_PATH):
        return {'tags': []}
    try:
        data = await request.json()
        paths = data.get('paths', []) if data else []
        async with get_async_session() as session:
            if paths:
                placeholders = ', '.join(f':p{i}' for i in range(len(paths)))
                params = {f'p{i}': p for i, p in enumerate(paths)}
                rows = (await session.execute(
                    text(f'SELECT tags FROM files WHERE path IN ({placeholders}) AND tags IS NOT NULL AND tags != ""'),
                    params
                )).fetchall()
            else:
                rows = []
        counter = {}
        for r in rows:
            tag_str = r[0]
            for t in tag_str.split(','):
                t = t.strip()
                if t:
                    counter[t] = counter.get(t, 0) + 1
        sorted_tags = sorted(counter.items(), key=lambda x: -x[1])
        return {'tags': [{'name': t, 'count': c} for t, c in sorted_tags]}
    except Exception as e:
        log_error('tagfetch.py api_popular_tags_post: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Единый эндпоинт категорий (GET — чтение) ──
@tagfetch_router.get('/api/categories')
async def api_categories_get(request: Request, user: dict = Depends(require_auth)):
    """GET: return categories with tags/colors."""
    if not os.path.exists(_DB_PATH):
        return {'categories': [], 'members': {}, 'cat_colors': {}, 'cat_map': {}}
    try:
        sources_param = request.query_params.get('sources', '')
        cache_key = f'categories:{sources_param}'
        cached = tag_read_cache.get(cache_key)
        if cached is not None:
            return cached
        async with get_async_session() as session:
            if sources_param:
                sources_list = [s.strip().lower() for s in sources_param.split(',') if s.strip()]
                placeholders = ', '.join(f':s{i}' for i in range(len(sources_list)))
                params = {f's{i}': s for i, s in enumerate(sources_list)}
                rows = (await session.execute(text(f'''
                    SELECT c.name, c.color, m.tag_name
                    FROM tag_categories c
                    LEFT JOIN tag_category_members m ON c.name = m.category AND LOWER(m.source) IN ({placeholders})
                    ORDER BY c.name, m.tag_name
                '''), params)).fetchall()
            else:
                rows = (await session.execute(text('''
                    SELECT c.name, c.color, m.tag_name
                    FROM tag_categories c
                    LEFT JOIN tag_category_members m ON c.name = m.category
                    ORDER BY c.name, m.tag_name
                '''))).fetchall()
        cat_names = []
        cat_colors = {}
        members_full = {}
        cat_map = {}
        for cat_name, color, tag_name in rows:
            if cat_name not in cat_colors:
                cat_names.append(cat_name)
                cat_colors[cat_name] = color
                members_full[cat_name] = []
            if tag_name:
                members_full[cat_name].append(tag_name)
                cat_map[tag_name] = cat_name
        categories = [{'name': n, 'color': cat_colors[n]} for n in cat_names]
        payload = {
            'categories': categories,
            'members': members_full,
            'cat_colors': cat_colors,
            'cat_map': cat_map,
        }
        tag_read_cache[cache_key] = payload
        return payload
    except Exception as e:
        log_error('tagfetch.py api_categories_get: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Единый эндпоинт категорий (POST — мутации, admin only) ──
@tagfetch_router.post('/api/categories')
async def api_categories_post(request: Request):
    """POST: mutate categories (admin only)."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    return await categories_post(data)


# Сохранение тегов для одного файла (r34/dan/both/tag_editor).
@tagfetch_router.post('/api/save_file')
async def api_save_file(request: Request):
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    rel_path = data.get('path', '')
    tags_str = data.get('tags', '')
    source = data.get('source', '')
    if not source and data.get('tags'):
        source = data['tags']
    return await save_file(rel_path, tags_str, source)


# Массовое сохранение тегов для списка файлов (ручной режим Tagfetch).
@tagfetch_router.post('/api/save_all_fetched')
async def api_save_all_fetched(request: Request):
    """Save all fetched tags (Tagfetch auto view). Returns per-file results."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    paths = data.get('paths', []) if data else []
    dry_run = data.get('dry_run', False)
    return await save_all_fetched(paths, dry_run)


# SSE-поток: получает пути, ищет теги на Rule34+Danbooru, отдаёт прогресс.
@tagfetch_router.post('/api/auto_scan')
async def api_auto_scan(request: Request):
    """Receive a list of paths, scan each — mark seen + save all results.

    JSON params:
      - paths: optional list of specific paths to scan
      - scan_type: 'gallery' (default, skips Comics/nHentai) or 'comics' (only Comics/nHentai)
    """
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    media_dir = str(settings.get('media_dir', ''))
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})

    if not await _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'})

    scan_type = (data.get('scan_type') or 'gallery').strip()
    paths = data.get('paths', [])
    total_all = len(paths)
    log_debug('[Tagfetch] auto_scan: start with scan_type=%s paths_count=%d total_all=%d', scan_type, len(paths), total_all)
    if not paths:
        log_debug('auto_scan: no paths provided, walking media_dir')
        all_files = []
        for root, dirs, files in await asyncio.to_thread(_walk_tree, media_dir):
            for f in files:
                if f.startswith('.'):
                    continue
                rel = os.path.relpath(os.path.join(root, f), media_dir)
                all_files.append(rel)
        total_all = len(all_files)
        selected_folders = [f for f in (data.get('folders') or []) if isinstance(f, str)]
        if selected_folders and all(selected_folders):
            scoped = _filter_paths_by_folders(all_files, selected_folders)
            log_info('auto_scan: folder scope active (%d folders) → %d of %d files',
                     len(selected_folders), len(scoped), len(all_files))
            all_files = scoped
        if scan_type == 'comics':
            paths = [p for p in all_files if p.startswith('Comics/') or p.startswith('Downloads/nHentai/')]
            log_debug('auto_scan[comics]: found %d files out of %d total', len(paths), total_all)
        else:
            paths = [p for p in all_files if not p.startswith('Comics/') and not p.startswith('Downloads/nHentai/')]
            log_debug('auto_scan[gallery]: found %d files (total %d with Comics/nHentai)', len(paths), total_all)
    await ensure_auto_scan_table()
    await ensure_scan_results_table()
    log_info('auto_scan starting with %d paths', len(paths))

    creds = cast(dict, settings.get('credentials', {}))
    log_debug('auto_scan API keys: rule34:uid=%s rule34:key=%s danbooru:login=%s danbooru:key=%s',
              'SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
              'SET' if creds.get('rule34', {}).get('key') else 'MISSING',
              'SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
              'SET' if creds.get('danbooru', {}).get('key') else 'MISSING')

    return StreamingResponse(
        auto_scan_generator(paths, scan_type, total_all, _db_lock),
        media_type='text/event-stream',
    )

