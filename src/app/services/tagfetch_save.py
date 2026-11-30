"""Tagfetch save operations — extracted from routes/tagfetch.py.

Saving tags for a single file (save_file) and bulk-saving fetched tags
(save_all_fetched). No route handlers here — only callable operations.
"""

import asyncio
import os
import time
from typing import cast

from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import (
    _safe_media_path,
)
from ..database import (
    _ensure_categories,
    _ensure_r34_categories,
    _has_non_meta_tags,
    find_file_in_db,
    get_async_session,
)
from ..logging_setup import get_logger
from ..services.cache import invalidate_tag_read_caches, tagfetch_status_cache
from ..services.content_classifier import infer_site_from_path
from ..services.media_helpers import (
    compute_md5,
    get_file_type as _get_file_type,
    get_image_dimensions as _get_image_dimensions,
)
from ..services.tagfetch_helpers import merge_tags
from ..state import api_cache, md5_cache, settings
from ..tasks.scan import (
    ensure_scan_results_table,
    get_aspect_ratio_tag,
    get_auto_tags,
    mark_tags_found,
    mark_tags_not_found,
)

log = get_logger(__name__)


async def save_file(rel_path: str, tags_str: str, source: str) -> dict | JSONResponse:
    """Save tags for a single file (r34/dan/both/tag_editor)."""
    media_dir = settings.get('media_dir', '')
    if not rel_path or not source or not media_dir:
        return JSONResponse(status_code=400, content={'error': 'bad params'})

    filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return JSONResponse(status_code=404, content={'error': 'file not found'})

    # ── Resolve tags to save ──
    api_tags = []

    if source in ('r34', 'dan', 'both'):
        # Tagfetch Manual: look up API cache for previously fetched tags
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = compute_md5(filepath)
            md5_cache[rel_path] = md5
        if source in ('r34', 'both'):
            r34_res = api_cache.get(f'{md5}_r34', {})
            if isinstance(r34_res, dict):
                api_tags.extend(r34_res.get('tags', []))
        if source in ('dan', 'both'):
            dan_res = api_cache.get(f'{md5}_dan', {})
            if isinstance(dan_res, dict):
                api_tags.extend(dan_res.get('tags', []))
        save_tags_str = ','.join(api_tags)
    elif source == 'tag_editor':
        save_tags_str = tags_str
    else:
        # MediaVault lightbox/bulk: source IS the tag string
        save_tags_str = source

    try:
        existing = await find_file_in_db(rel_path)
        if existing:
            existing_tags = existing['tags'] or ''
            merged_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            for t in save_tags_str.split(','):
                t = t.strip()
                if t:
                    merged_set.add(t)
            # Add aspect ratio if dimensions available (try to detect if DB has 0/None)
            w = existing.get('width') or 0
            h = existing.get('height') or 0
            if (not w or not h) and os.path.exists(filepath):
                w, h = await asyncio.to_thread(_get_image_dimensions, filepath)
            if w and h:
                ar_tag = await get_aspect_ratio_tag(w, h)
                if ar_tag:
                    merged_set.add(ar_tag)
                if not existing.get('width') or not existing.get('height'):
                    async with get_async_session() as session:
                        await session.execute(text('UPDATE files SET width=:width, height=:height WHERE path=:path'), {'width': w, 'height': h, 'path': rel_path})
                        await session.commit()
            new_tags = ','.join(sorted(merged_set))
            async with get_async_session() as session:
                await session.execute(text('UPDATE files SET tags=:tags WHERE path=:path'), {'tags': new_tags, 'path': rel_path})
                await session.commit()
        else:
            ext = os.path.splitext(filepath)[1].lower()
            ftype = _get_file_type(ext)
            auto_tags = await get_auto_tags(filepath)
            auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
            for t in save_tags_str.split(','):
                t = t.strip()
                if t:
                    auto_set.add(t)
            stat = os.stat(filepath)
            name = os.path.basename(rel_path)
            width = height = 0
            if ftype in ('image', 'video'):
                width, height = await asyncio.to_thread(_get_image_dimensions, filepath)
            ar_tag = await get_aspect_ratio_tag(width, height) if width and height else ''
            if ar_tag:
                auto_set.add(ar_tag)
            merged = ','.join(sorted(auto_set))
            async with get_async_session() as session:
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, source_site) VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :source_site)'),
                    {'path': rel_path, 'name': name, 'type': ftype, 'size': stat.st_size, 'mtime': int(stat.st_mtime), 'tags': merged, 'width': width, 'height': height, 'created_at': int(time.time()), 'source_site': infer_site_from_path(rel_path)}
                )
                await session.commit()
            new_tags = merged

        # Вердикт пишут ТОЛЬКО источники, которые реально ходили в сеть: пустой
        # `api_tags` — не доказательство промаха, а просто «сети не было».
        # Иначе ручная правка тегов помечала файл tags_found = 0, и
        # /api/auto_scan навсегда исключал его с причиной no_tags_found.
        if source in ('r34', 'dan', 'both'):
            if api_tags:
                await ensure_scan_results_table()
                await mark_tags_found(rel_path)
            else:
                # `source in (...)` доказывает лишь, что лукап состоялся; ответ
                # он принёс или нет — решает payload. `api_cache` пуст ⇒ не
                # спрашивали вовсе, непустой 'error' ⇒ спросить не вышло.
                # Оба случая оставляют файл без вердикта, чтобы следующий
                # автоскан его повторил.
                md5 = md5_cache.get(rel_path, '')
                keys = {'r34': [(f'{md5}_r34', 'rule34')],
                        'dan': [(f'{md5}_dan', 'danbooru')],
                        'both': [(f'{md5}_r34', 'rule34'), (f'{md5}_dan', 'danbooru')]}[source]
                silent = []
                for key, site in keys:
                    payload = api_cache.get(key)
                    if not isinstance(payload, dict) or payload.get('error'):
                        silent.append(site)
                if silent:
                    log.info('save_file: source unreachable — verdict withheld',
                             path=rel_path, sites='+'.join(silent))
                else:
                    await ensure_scan_results_table()
                    await mark_tags_not_found(rel_path)

        # Categorise tags from APIs if available
        if source in ('dan', 'both'):
            md5 = md5_cache.get(rel_path)
            if md5:
                dan_result = api_cache.get(f'{md5}_dan', {})
                if dan_result:
                    await _ensure_categories(dan_result)
        if source in ('r34', 'both'):
            md5 = md5_cache.get(rel_path)
            if md5:
                r34_result = cast(dict, api_cache.get(f'{md5}_r34', {}))
                if r34_result:
                    await _ensure_r34_categories(r34_result.get('tags', []), r34_result.get('tag_info'))

        tagfetch_status_cache.clear()
        # `tag_read_cache` держит popular_tags/categories на 60s. Запись в
        # files.tags без сброса оставляла страницы тегов и категорий на старых
        # цифрах, пока БД уже верная — «UI сломан, база в порядке».
        invalidate_tag_read_caches(reason='save_file')
        return {'ok': True, 'tags': new_tags}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


async def persist_found_tags(rel_path: str, filepath: str, tags: list[str]) -> str:
    """Merge `tags` into `files.tags` for `rel_path`, inserting the row if absent.

    The single writer behind both the auto scan (services/tagfetch_scan.py) and
    `save_all_fetched`. The auto scan calls it as each file is looked up: its
    findings used to travel to the DB only through `api_cache`, which is capped
    at `DEFAULT_MAX_ENTRIES` and expires after `DEFAULT_TTL_SECONDS`, so a scan
    larger than the cap silently dropped the earlier files' tags.
    """
    row = await find_file_in_db(rel_path)
    existing = row['tags'] if row else ''
    auto_tags_str = await get_auto_tags(filepath)
    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
    merged = merge_tags(existing, list(tags) + auto_tags_list)
    async with get_async_session() as session:
        if row:
            await session.execute(text('UPDATE files SET tags = :tags WHERE path = :path'), {'tags': merged, 'path': row['path']})
        else:
            fname = os.path.basename(rel_path)
            ext = os.path.splitext(fname)[1].lower()
            ftype = _get_file_type(ext)
            exists = bool(filepath) and os.path.exists(filepath)
            size = os.path.getsize(filepath) if exists else 0
            mtime = int(os.path.getmtime(filepath)) if exists else 0
            width = height = 0
            if ftype in ('image', 'video') and exists:
                width, height = await asyncio.to_thread(_get_image_dimensions, filepath)
            await session.execute(
                text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, source_site) VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :source_site)'),
                {'path': rel_path, 'name': fname, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': width, 'height': height, 'created_at': int(time.time()), 'source_site': infer_site_from_path(rel_path)}
            )
        await session.commit()
    invalidate_tag_read_caches(reason='persist_found_tags')
    return merged


async def save_all_fetched(paths: list[str], dry_run: bool) -> dict | JSONResponse:
    """Save all fetched tags (Tagfetch auto view). Returns per-file results."""
    media_dir = settings.get('media_dir', '')
    if not paths or not media_dir:
        return JSONResponse(status_code=400, content={'error': 'bad params'})

    log.info('save_all_fetched: starting', paths=len(paths), dry_run=dry_run)

    tagfetch_status_cache.clear()
    results = []
    saved_count = 0

    for rel_path in paths:
        result = {'path': rel_path, 'name': os.path.basename(rel_path), 'saved': False, 'tags_count': 0}
        filepath = _safe_media_path(rel_path, settings, allow_restricted=True) or ''
        md5 = md5_cache.get(rel_path, '')
        if not md5 and filepath and os.path.exists(filepath):
            md5 = await asyncio.to_thread(compute_md5, filepath)
            md5_cache[rel_path] = md5
        if not md5:
            results.append(result)
            continue

        r34_result = api_cache.get(f'{md5}_r34', {})
        dan_result = api_cache.get(f'{md5}_dan', {})
        r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        chosen = list(set(r34_tags) | set(dan_tags))

        if not chosen:
            # A cache miss is not a loss: the auto scan persists as it finds,
            # and this cache is capped and expires. Re-read what is on record.
            row = await find_file_in_db(rel_path)
            if row and _has_non_meta_tags(row['tags']):
                result['tags_count'] = len([t for t in row['tags'].split(',') if t.strip()])
                result['db_tags'] = row['tags']
                if dry_run:
                    results.append(result)
                    continue
                result['saved'] = True
                saved_count += 1
            results.append(result)
            continue

        result['tags_count'] = len(chosen)

        if dry_run:
            row = await find_file_in_db(rel_path)
            if row and _has_non_meta_tags(row['tags']):
                result['db_tags'] = row['tags']
            results.append(result)
            continue

        try:
            await persist_found_tags(rel_path, filepath, chosen)
            if dan_tags:
                await _ensure_categories(dan_result)
            if r34_tags:
                r34_info = r34_result.get('tag_info') if isinstance(r34_result, dict) else None
                await _ensure_r34_categories(r34_tags, r34_info)
            result['saved'] = True
            saved_count += 1
        except Exception as e:
            log.error('save_all: error', path=rel_path, error=e)
        results.append(result)

    return {'results': results, 'saved': saved_count, 'total': len(paths)}
