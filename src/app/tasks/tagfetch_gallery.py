"""Gallery tagfetch background tasks — extracted from routes/tagfetch.py.

Background coroutine for gallery auto-tagfetch and the HTTP lookup worker used
by the SSE auto_scan stream. No route handlers here.
"""

import asyncio
import os
import time

from sqlalchemy import text

from backends import fetch_tags

from ..config import (
    API_DELAY,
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
from ..services.media_helpers import (
    _md5_from_filename,
    compute_md5,
    get_file_type as _get_file_type,
    get_image_dimensions as _get_image_dimensions,
)
from ..services.tagfetch_helpers import (
    _content_md5_sync,
    _walk_tree,
    merge_tags,
)
from ..state import api_cache, md5_cache, scan_progress, scan_progress_lock, settings
from ..tasks.scan import (
    ensure_auto_scan_table,
    ensure_scan_results_table,
    get_auto_tags,
    is_auto_scanned,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
    was_tags_not_found,
)

log = get_logger(__name__)


async def _gallery_auto_tagfetch_bg(media_dir):
    """Walk gallery files (non-Comics/nHentai), fetch tags via R34+Dan, save to DB."""
    async with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'gallery_tagfetch'
        scan_progress['current_folder'] = 'tagfetch'
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log.info('gallery_auto_tagfetch: starting background task')

    all_files = []
    for root, dirs, files in await asyncio.to_thread(_walk_tree, media_dir):
        for f in files:
            if f.startswith('.'):
                continue
            rel = os.path.relpath(os.path.join(root, f), media_dir)
            if rel.startswith('Comics/') or rel.startswith('Downloads/nHentai/'):
                continue
            all_files.append(rel)

    total = len(all_files)
    log.info('gallery_auto_tagfetch: found files', total=total)

    await ensure_auto_scan_table()
    await ensure_scan_results_table()

    saved = errors = skipped = 0
    for idx, rel_path in enumerate(all_files, 1):
        try:
            # `allow_restricted=True`: `nhentai/` and `comics/` are a
            # SERVING gate (who may look at the file), not a ban on reading
            # it inside the process. Without the flag every such file fell
            # through as `not_found` while sitting on disk — measured
            # 2026-11-10: 488 live rows, the whole `nhentai` source.
            filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
            if not filepath or not os.path.exists(filepath):
                skipped += 1
                continue

            existing = await find_file_in_db(rel_path)
            if existing and _has_non_meta_tags(existing['tags']):
                skipped += 1
                continue
            # Ленивый импорт: обратное ребро scan_markers → этот модуль на
            # уровне модуля образовал бы цикл (см. `source_reachable` ниже).
            from ..tasks.scan_markers import should_skip_scan

            skip, _reason = await should_skip_scan(rel_path)
            if skip:
                skipped += 1
                continue

            fname_md5 = _md5_from_filename(os.path.basename(rel_path))
            md5 = md5_cache.get(rel_path)
            if not md5:
                md5 = fname_md5 or await asyncio.to_thread(compute_md5, filepath)
                md5_cache[rel_path] = md5

            r34_result = await fetch_tags('rule34', md5, settings)
            await asyncio.sleep(API_DELAY)
            api_cache[f'{md5}_r34'] = r34_result
            dan_result = await fetch_tags('danbooru', md5, settings)
            await asyncio.sleep(API_DELAY)
            api_cache[f'{md5}_dan'] = dan_result

            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                content_md5 = await asyncio.to_thread(compute_md5, filepath)
                if content_md5 != fname_md5:
                    if not r34_tags:
                        r34_result = await fetch_tags('rule34', content_md5, settings)
                        await asyncio.sleep(API_DELAY)
                        api_cache[f'{content_md5}_r34'] = r34_result
                    if not dan_tags:
                        dan_result = await fetch_tags('danbooru', content_md5, settings)
                        await asyncio.sleep(API_DELAY)
                        api_cache[f'{content_md5}_dan'] = dan_result
                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                r34_result = await fetch_tags('rule34', fname_md5, settings)
                await asyncio.sleep(API_DELAY)
                api_cache[f'{fname_md5}_r34'] = r34_result
                dan_result = await fetch_tags('danbooru', fname_md5, settings)
                await asyncio.sleep(API_DELAY)
                api_cache[f'{fname_md5}_dan'] = dan_result
                r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            all_tags = list(set(r34_tags + dan_tags))
            has_tags = bool(all_tags)

            # Контракт общий с SSE-сканом: пустой ответ может означать
            # недоступность. Импорт ленивый — прямой образовал бы цикл.
            unreachable: list[str] = []
            if not has_tags:
                from ..services.tagfetch_scan import source_reachable

                # Проба доказывает лишь живой TCP/TLS. HTTP 429 — это «спросили,
                # отказали», и хост при этом жив: без payload-'error' троттлинг
                # писался в tags_found=0 навсегда (39 md5 -> 40 вердиктов вживую).
                if _fetch_failed(r34_result) or not await source_reachable('rule34'):
                    unreachable.append('rule34')
                if _fetch_failed(dan_result) or not await source_reachable('danbooru'):
                    unreachable.append('danbooru')

            if has_tags:
                await mark_auto_scanned(rel_path)
                await mark_tags_found(rel_path)
            elif not unreachable:
                await mark_auto_scanned(rel_path)
                await mark_tags_not_found(rel_path)
            else:
                log.error('gallery_auto_tagfetch: source unreachable — verdict withheld',
                          index=idx, total=total, path=rel_path, sites='+'.join(unreachable))

            if has_tags:
                async with get_async_session() as session:
                    existing_tags = existing['tags'] if existing else ''
                    auto_tags_str = await get_auto_tags(filepath)
                    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
                    merged = merge_tags(existing_tags, all_tags + auto_tags_list)

                    if existing:
                        await session.execute(text('UPDATE files SET tags = :tags WHERE path = :path'), {'tags': merged, 'path': rel_path})
                    else:
                        fname = os.path.basename(rel_path)
                        ext = os.path.splitext(fname)[1].lower()
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(filepath)
                        mtime = int(os.path.getmtime(filepath))
                        w, h = await asyncio.to_thread(_get_image_dimensions, filepath) if ftype in ('image', 'video') else (0, 0)
                        await session.execute(
                            # TODO(db_index): unify with services/db_index.index_downloaded_file (different column schema — out of P2 scope)
                            text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                                 'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at)'),
                            {'path': rel_path, 'name': fname, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': w, 'height': h, 'created_at': int(time.time())}
                        )
                    await session.commit()

                if dan_tags:
                    await _ensure_categories(dan_result)
                if r34_tags:
                    r34_info = r34_result.get('tag_info') if isinstance(r34_result, dict) else None
                    await _ensure_r34_categories(r34_tags, r34_info)

            if total > 0 and idx % 10 == 0:
                async with scan_progress_lock:
                    scan_progress['folders_done'] = idx
                    scan_progress['total_folders'] = total
                    scan_progress['current_folder'] = rel_path

            saved += 1
            log.debug('gallery_auto_tagfetch: tags', index=idx, total=total, path=rel_path, tags=len(all_tags))
        except Exception as e:
            log.error('gallery_auto_tagfetch: ERROR', index=idx, total=total, path=rel_path, error=e)
            errors += 1

    async with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log.info('gallery_auto_tagfetch: done', saved=saved, errors=errors, skipped=skipped, total=total)


def _fetch_failed(payload: object) -> bool:
    """True when a booru lookup ran but could not be answered.

    The clients stamp `'error'` on every failure return -- a short string such
    as `'http_429'` or `'exception'` -- and leave it falsy (`None`) on a genuine
    HTTP-200-with-empty-data miss. A success return carries no key at all, which
    is not a failure either: the source did answer.
    """
    return isinstance(payload, dict) and bool(payload.get('error'))


async def _do_lookup(item):
    """Lookup worker: does ONLY HTTP lookups, returns result dict. NO DB access.

    Async-версия (Todo 14): раньше была thread-worker'ом, теперь выполняется
    как asyncio-задача (конкурентность — Semaphore(4) в api_auto_scan).
    """
    from backends import fetch_tags as _fetch_tags

    rel_path = item['rel_path']
    filepath = item['filepath']
    md5 = item['md5']
    fname_md5 = item.get('fname_md5')
    settings = item['settings']

    # Same keys the batch writer uses, but written BEFORE the pacing sleep (it
    # writes after) so a cancel mid-sleep still leaves the entry for the
    # cancel-save path; save_all_fetched reads nothing else.
    r34_result = await _fetch_tags('rule34', md5, settings)
    api_cache[f'{md5}_r34'] = r34_result
    await asyncio.sleep(API_DELAY)
    dan_result = await _fetch_tags('danbooru', md5, settings)
    api_cache[f'{md5}_dan'] = dan_result
    await asyncio.sleep(API_DELAY)

    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

    # Content MD5 fallback if filename-MD5 only hit one site
    if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
        content_md5 = await asyncio.to_thread(_content_md5_sync, filepath)
        if content_md5 and content_md5 != fname_md5:
            log.debug('auto_scan: filename MD5 only found, trying content MD5',
                      source='dan' if dan_tags else 'r34', content_md5=content_md5, path=rel_path)
            if not r34_tags:
                r34_result = await _fetch_tags('rule34', content_md5, settings)
                api_cache[f'{content_md5}_r34'] = r34_result
                await asyncio.sleep(API_DELAY)
            if not dan_tags:
                dan_result = await _fetch_tags('danbooru', content_md5, settings)
                api_cache[f'{content_md5}_dan'] = dan_result
                await asyncio.sleep(API_DELAY)
            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

    # Filename MD5 fallback
    if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
        log.debug('auto_scan: trying filename MD5', fname_md5=fname_md5, path=rel_path)
        r34_result = await _fetch_tags('rule34', fname_md5, settings)
        api_cache[f'{fname_md5}_r34'] = r34_result
        await asyncio.sleep(API_DELAY)
        dan_result = await _fetch_tags('danbooru', fname_md5, settings)
        api_cache[f'{fname_md5}_dan'] = dan_result
        await asyncio.sleep(API_DELAY)
        r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

    all_tags = list(set(r34_tags + dan_tags))

    # Пустой результат НЕ равен «поста нет»: источник мог не ответить. Проба
    # живёт в services/tagfetch_scan.py (владеет кэшем и логикой), импорт
    # ленивый — прямой образовал бы цикл.
    unreachable: list[str] = []
    if not r34_tags or not dan_tags:
        from ..services.tagfetch_scan import source_reachable

        if not r34_tags and (_fetch_failed(r34_result) or not await source_reachable('rule34')):
            unreachable.append('rule34')
        if not dan_tags and (_fetch_failed(dan_result) or not await source_reachable('danbooru')):
            unreachable.append('danbooru')

    return {
        'rel_path': rel_path,
        'r34_result': r34_result,
        'dan_result': dan_result,
        'r34_tags': r34_tags,
        'dan_tags': dan_tags,
        'all_tags': all_tags,
        'has_tags': bool(all_tags),
        'unreachable': unreachable,
    }
