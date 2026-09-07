"""Tagfetch auto-scan SSE generator — extracted from routes/tagfetch.py.

The async generator that drives the /api/auto_scan SSE stream: pre-filters
paths, runs concurrent HTTP lookups, and yields progress events. No route
handlers here.
"""

import asyncio
import contextlib
import json
import os

from ..config import (
    API_DELAY,
    _safe_media_path,
)
from ..database import (
    _ensure_categories,
    _ensure_r34_categories,
    _get_tag_categories,
    _has_non_meta_tags,
    find_file_in_db,
)
from ..helpers import (
    log_debug,
    log_debug_green,
    log_debug_red,
    log_error,
    log_info,
)
from ..services.media_helpers import (
    _md5_from_filename,
    compute_md5,
    get_image_dimensions as _get_image_dimensions,
)
from ..state import md5_cache, settings
from ..tasks.scan import (
    is_auto_scanned,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
    was_tags_not_found,
)
from ..tasks.tagfetch_gallery import _do_lookup


async def auto_scan_generator(paths: list[str], scan_type: str, total_all: int, db_lock: asyncio.Lock):
    """SSE generator for auto_scan: lookup tags and yield progress events."""
    pending = {}
    try:
        filtered_out = total_all - len(paths)
        yield f'data: {json.dumps({"type": "info", "total_filtered": len(paths), "total_all": total_all, "filtered_out": filtered_out, "scan_type": scan_type})}\n\n'
        saved = 0
        errors = 0
        skipped = 0
        total = len(paths)

        items_to_lookup = []
        for idx, rel_path in enumerate(paths, 1):
            log_debug('[Tagfetch] auto_scan: file=%s progress=%d/%d', os.path.basename(rel_path), idx, total)
            try:
                filepath = _safe_media_path(rel_path, settings)
                if not filepath or not os.path.exists(filepath):
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "not_found"})}\n\n'
                    skipped += 1
                    continue

                existing = await find_file_in_db(rel_path)
                if existing and _has_non_meta_tags(existing['tags']):
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "has_tags"})}\n\n'
                    skipped += 1
                    continue

                if await was_tags_not_found(rel_path):
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "no_tags_found"})}\n\n'
                    skipped += 1
                    continue

                if await is_auto_scanned(rel_path):
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "already_scanned"})}\n\n'
                    skipped += 1
                    continue

                fname_md5 = _md5_from_filename(os.path.basename(rel_path))
                md5 = md5_cache.get(rel_path)
                if not md5:
                    md5 = fname_md5 or await asyncio.to_thread(compute_md5, filepath)
                    md5_cache[rel_path] = md5

                items_to_lookup.append({
                    'rel_path': rel_path,
                    'filepath': filepath,
                    'md5': md5,
                    'fname_md5': fname_md5,
                    'idx': idx,
                    'settings': settings,
                })

            except Exception as e:
                log_error('auto_scan[%d/%d] ERROR (pre-filter) %s: %s', idx, total, rel_path, e)
                errors += 1

        # HTTP-lookup'и: максимум 4 одновременных (как было в ThreadPoolExecutor).
        semaphore = asyncio.Semaphore(4)

        async def _lookup_limited(item):
            async with semaphore:
                return await _do_lookup(item)

        for item in items_to_lookup:
            task = asyncio.create_task(_lookup_limited(item))
            pending[task] = item
            await asyncio.sleep(API_DELAY)

        for task in asyncio.as_completed(pending):
            item = pending[task]
            idx = item['idx']
            rel_path = item['rel_path']
            filepath = item['filepath']
            try:
                result = await task

                async with db_lock:
                    await _ensure_categories(result['dan_result'])
                    if result['r34_tags']:
                        await _ensure_r34_categories(result['r34_tags'])
                    await mark_auto_scanned(rel_path)
                    if result['has_tags']:
                        await mark_tags_found(rel_path)
                    else:
                        await mark_tags_not_found(rel_path)

                found_count = len(result['all_tags'])

                w, h = await asyncio.to_thread(_get_image_dimensions, filepath) if os.path.isfile(filepath) else (0, 0)

                tag_colors = {}
                with contextlib.suppress(Exception):
                    tag_colors, _ = await _get_tag_categories()

                r34_result = result['r34_result']
                dan_result = result['dan_result']

                result_data = {
                    "type": "progress", "index": idx, "total": total,
                    "status": "ok" if result['has_tags'] else "no_tags",
                    "path": rel_path, "name": os.path.basename(rel_path),
                    "found": found_count,
                    "width": w, "height": h,
                    "tag_colors": tag_colors,
                    "dan_artist": dan_result.get('tag_artist', []) if isinstance(dan_result, dict) else [],
                    "dan_character": dan_result.get('tag_character', []) if isinstance(dan_result, dict) else [],
                    "dan_copyright": dan_result.get('tag_copyright', []) if isinstance(dan_result, dict) else [],
                    "dan_meta": dan_result.get('tag_meta', []) if isinstance(dan_result, dict) else [],
                    "dan_general": dan_result.get('tag_general', []) if isinstance(dan_result, dict) else [],
                    "r34_tags": r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                }
                yield f'data: {json.dumps(result_data)}\n\n'
                if found_count > 0:
                    log_debug_green('auto_scan[%d/%d] RESULT found=%d tags: %s', idx, total, found_count, rel_path)
                else:
                    log_debug_red('auto_scan[%d/%d] RESULT found=%d tags: %s', idx, total, found_count, rel_path)
                saved += 1

            except Exception as e:
                log_error('auto_scan[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
                errors += 1

        yield f'data: {json.dumps({"type": "done", "saved": saved, "errors": errors, "skipped": skipped, "total": total})}\n\n'
        log_info('auto_scan done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)
        log_debug('[Tagfetch] auto_scan: complete, total=%d success=%d failed=%d skipped=%d', total, saved, errors, skipped)
    except GeneratorExit:
        # Отключение клиента — отменяем незавершённые lookup-задачи,
        # чтобы не оставлять «Task was destroyed» в логе.
        for task in pending:
            task.cancel()
        pass
