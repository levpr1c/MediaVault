"""Tagfetch auto-scan SSE generator — extracted from routes/tagfetch.py.

The async generator that drives the /api/auto_scan SSE stream: pre-filters
paths, runs concurrent HTTP lookups, and yields progress events. No route
handlers here.

Owns `source_reachable` / `_tcp_probe`: `ApiRawBackend` swallows every network
exception and returns the same empty payload for "this MD5 has no post" and for
"this host does not resolve", so a dead source is indistinguishable from a miss
at the lookup layer. The probe restores that distinction one layer up.
"""

import asyncio
import contextlib
import itertools
import json
import os
import time
from collections import deque

from ..config import (
    _safe_media_path,
)
from ..database import (
    _ensure_categories,
    _ensure_r34_categories,
    _get_tag_categories,
    _has_non_meta_tags,
    find_file_in_db,
)
from ..logging_setup import get_logger
from ..services.media_helpers import (
    _md5_from_filename,
    compute_md5,
    get_image_dimensions as _get_image_dimensions,
)
from ..services.tagfetch_save import persist_found_tags as _persist_found_tags
from ..state import md5_cache, settings
from ..tasks.scan import (
    is_auto_scanned,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
    was_tags_not_found,
)
from ..tasks.tagfetch_gallery import _do_lookup

log = get_logger(__name__)


# Lookups buffered ahead of the consumer: caps peak memory without
# delaying the first result frame.
_LOOKUP_WINDOW = 64

_R34_WIRE_TO_BUCKET = {
    'artist': 'artist',
    'character': 'character',
    'copyright': 'copyright',
    'metadata': 'meta',
    'tag': 'general',
}

# ── Reachability ───────────────────────────────────────────────────────────
# `ApiRawBackend._fetch_rule34` повторяет запрос три раза, глотает ЛЮБОЕ
# исключение (api_raw.py:91-94) и отдаёт `{'tags': []}` — то же, что «по этому
# MD5 нет поста». Различить их на уровне лукапа нечем, поэтому unreachable
# измеряется здесь: TCP-коннект, кэш 60s на сайт. Проба вызывается ТОЛЬКО когда
# лукап пуст — источник, который ответил, достижим по определению.
_SOURCE_HOSTS = {
    'rule34': 'api.rule34.xxx',
    'danbooru': 'danbooru.donmai.us',
}
_SOURCE_PROBE_TTL = 60.0
_SOURCE_PROBE_TIMEOUT = 3.0
_SOURCE_PROBE_CACHE: dict[str, tuple[float, bool]] = {}


async def _tcp_probe(host: str, timeout: float = _SOURCE_PROBE_TIMEOUT) -> bool:
    """Is `host` reachable along the route `fetch_tags` actually takes?

    A bare TCP connect is that route ONLY when no proxy is configured. With
    `proxy_url='socks5h://…'` every lookup goes through the proxy, so a direct
    socket answers for a route nothing uses — which is how a proxy outage was
    reported as "reachable" and then turned into a durable negative verdict. A
    proxied config therefore gets a real HTTPS request through
    `proxy_client_kwargs()`; only a direct config keeps the cheap connect, where
    the two are the same route.

    Both imports are LAZY: this module imports `_do_lookup` from
    `tagfetch_gallery` at module scope, so the reverse module-level edge would
    close an import cycle — the same reason `tagfetch_gallery.py:144` imports
    `source_reachable` from inside a body.
    """
    from ..config import proxy_client_kwargs

    proxy_kwargs = proxy_client_kwargs()
    if proxy_kwargs.get('proxy'):
        import httpx

        try:
            async with httpx.AsyncClient(**proxy_kwargs) as client:
                await asyncio.wait_for(client.get(f'https://{host}/'), timeout)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.debug('source probe: unreachable via configured proxy', host=host, error=repr(e))
            return False
        return True

    try:
        _reader, writer = await asyncio.wait_for(asyncio.open_connection(host, 443), timeout)
    except asyncio.CancelledError:
        raise
    except Exception as e:
        log.debug('source probe: unreachable', host=host, error=repr(e))
        return False
    writer.close()
    with contextlib.suppress(Exception):
        await writer.wait_closed()
    return True


async def source_reachable(site: str) -> bool:
    """Is `site` reachable right now? Cached `_SOURCE_PROBE_TTL` per site.

    A site with no known host is assumed reachable: inventing an outage for a
    source we cannot probe would silently stop every verdict being recorded.
    """
    host = _SOURCE_HOSTS.get(site)
    if host is None:
        return True
    now = time.monotonic()
    cached = _SOURCE_PROBE_CACHE.get(site)
    if cached is not None and (now - cached[0]) < _SOURCE_PROBE_TTL:
        return cached[1]
    reachable = await _tcp_probe(host)
    _SOURCE_PROBE_CACHE[site] = (now, reachable)
    if not reachable:
        log.error('source probe: unreachable — verdicts withheld, not recorded as misses', site=site, host=host)
    return reachable


def _auto_scan_counts(result):
    '''Category counts + tried-sites from an _do_lookup result dict. Pure, no I/O.'''
    dan = result.get('dan_result')
    dan = dan if isinstance(dan, dict) else {}
    r34 = result.get('r34_result')
    r34 = r34 if isinstance(r34, dict) else {}
    tried = '+'.join(
        s for s, r in (('rule34', result.get('r34_result')), ('danbooru', result.get('dan_result')))
        if isinstance(r, dict)
    ) or 'none'
    counts = {'artist': 0, 'character': 0, 'copyright': 0, 'general': 0, 'meta': 0}
    for key, bucket in (('tag_artist', 'artist'), ('tag_character', 'character'), ('tag_copyright', 'copyright'),
                        ('tag_general', 'general'), ('tag_meta', 'meta')):
        tags = dan.get(key)
        if isinstance(tags, list):
            counts[bucket] += len(tags)
    info = r34.get('tag_info')
    known = set(info) if isinstance(info, dict) else set()
    if isinstance(info, dict):
        for typ in info.values():
            if isinstance(typ, str):
                counts[_R34_WIRE_TO_BUCKET.get(typ, 'general')] += 1
    rtags = r34.get('tags')
    if isinstance(rtags, list):
        counts['general'] += sum(1 for t in rtags if t not in known)
    return tried, counts


async def auto_scan_generator(paths: list[str], scan_type: str, total_all: int, db_lock: asyncio.Lock):
    """SSE generator for auto_scan: lookup tags and yield progress events."""
    pending = deque()
    current = None  # generator-local: the already-popped task under await (escapes `pending`)
    try:
        filtered_out = total_all - len(paths)
        yield f'data: {json.dumps({"type": "info", "total_filtered": len(paths), "total_all": total_all, "filtered_out": filtered_out, "scan_type": scan_type})}\n\n'
        saved = 0
        errors = 0
        skipped = 0
        unreachable_count = 0
        total = len(paths)

        items_to_lookup = []
        for idx, rel_path in enumerate(paths, 1):
            log.debug('[Tagfetch] auto_scan: file progress', file=os.path.basename(rel_path), index=idx, total=total)
            try:
                # `allow_restricted=True` — see tagfetch_gallery.py: the
                # restriction is a SERVING gate, not a read ban.
                filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
                if not filepath or not os.path.exists(filepath):
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "not_found"})}\n\n'
                    log.info('auto_scan: skipped not_found', index=idx, total=total, file=os.path.basename(rel_path))
                    skipped += 1
                    continue

                existing = await find_file_in_db(rel_path)
                if existing and _has_non_meta_tags(existing['tags']):
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "has_tags"})}\n\n'
                    log.info('auto_scan: skipped has_tags', index=idx, total=total, file=os.path.basename(rel_path))
                    skipped += 1
                    continue

                # Ленивый импорт — по той же причине, что и `source_reachable`
                # в `_do_lookup`: обратное ребро на уровне модуля закрывает цикл.
                from ..tasks.scan_markers import should_skip_scan

                skip, reason = await should_skip_scan(rel_path)
                if skip:
                    yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": reason})}\n\n'
                    log.info('auto_scan: skipped', index=idx, total=total, file=os.path.basename(rel_path), reason=reason)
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

            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.error('auto_scan: ERROR (pre-filter)', index=idx, total=total, path=rel_path, error=e)
                errors += 1

        # HTTP-lookup'и: максимум 4 одновременных (как было в ThreadPoolExecutor).
        semaphore = asyncio.Semaphore(4)

        async def _lookup_limited(item):
            async with semaphore:
                return await _do_lookup(item)

        for item in items_to_lookup:
            task = asyncio.create_task(_lookup_limited(item))
            pending.append((task, item))

        # Consume in creation order so per-file lines stay in [i/n] sequence.
        # (asyncio.as_completed yields wrapper coroutines, NOT the tasks — it
        # loses the task→item mapping and kills the stream. Never use it here.)
        while pending:
            task, item = pending.popleft()
            idx = item['idx']
            rel_path = item['rel_path']
            filepath = item['filepath']
            current = task
            try:
                result = await task
                current = None

                async with db_lock:
                    await _ensure_categories(result['dan_result'])
                    if result['r34_tags']:
                        r34_res = result.get('r34_result')
                        r34_info = r34_res.get('tag_info') if isinstance(r34_res, dict) else None
                        await _ensure_r34_categories(result['r34_tags'], r34_info)
                    unreachable = list(result.get('unreachable') or ())
                    if result['has_tags']:
                        await mark_auto_scanned(rel_path)
                        await mark_tags_found(rel_path)
                        # Persist here: findings otherwise reach the DB only via
                        # api_cache, which the scan outgrows (cap + TTL).
                        await _persist_found_tags(rel_path, filepath, result['all_tags'])
                    elif not unreachable:
                        await mark_auto_scanned(rel_path)
                        await mark_tags_not_found(rel_path)
                    # unreachable без тегов: НИ mark_tags_not_found, НИ
                    # mark_auto_scanned. Отрицательная запись в scan_results
                    # переживает аварию, рестарт и все будущие сканы, поэтому
                    # недоступный источник не имеет права её создавать.

                found_count = len(result['all_tags'])

                w, h = await asyncio.to_thread(_get_image_dimensions, filepath) if os.path.isfile(filepath) else (0, 0)

                tag_colors = {}
                with contextlib.suppress(Exception):
                    tag_colors, _ = await _get_tag_categories()

                r34_result = result['r34_result']
                dan_result = result['dan_result']

                result_data = {
                    "type": "progress", "index": idx, "total": total,
                    "status": (
                        "ok" if result['has_tags']
                        else "source_unreachable" if unreachable
                        else "no_tags"
                    ),
                    "unreachable": unreachable,
                    "path": rel_path, "name": os.path.basename(rel_path),
                    "found": found_count,
                    "width": w, "height": h,
                    "tag_colors": tag_colors,
                    "dan_artist": dan_result.get('tag_artist', []) if isinstance(dan_result, dict) else [],
                    "dan_character": dan_result.get('tag_character', []) if isinstance(dan_result, dict) else [],
                    "dan_copyright": dan_result.get('tag_copyright', []) if isinstance(dan_result, dict) else [],
                    "dan_meta": dan_result.get('tag_meta', []) if isinstance(dan_result, dict) else [],
                    "dan_general": dan_result.get('tag_general', []) if isinstance(dan_result, dict) else [],
                    "r34_tags": r34_result.get('tags', []) if isinstance(r34_result, dict) else [],
                    "r34_tag_info": r34_result.get('tag_info', {}) if isinstance(r34_result, dict) else {},
                }
                yield f'data: {json.dumps(result_data)}\n\n'
                tried, counts = _auto_scan_counts(result)
                log.info(
                    'auto_scan: lookup result',
                    index=idx, total=total, file=os.path.basename(rel_path), tried=tried, tags=found_count,
                    artist=counts['artist'], character=counts['character'], copyright=counts['copyright'],
                    general=counts['general'], meta=counts['meta'],
                )
                if found_count > 0:
                    log.debug('auto_scan: RESULT found tags', index=idx, total=total, found=found_count, path=rel_path)
                elif unreachable:
                    log.error('auto_scan: UNREACHABLE — verdict withheld, will retry', index=idx, total=total,
                              file=os.path.basename(rel_path), sites='+'.join(unreachable))
                else:
                    log.debug('auto_scan: RESULT found tags', index=idx, total=total, found=found_count, path=rel_path)
                if result['has_tags']:
                    saved += 1
                elif unreachable:
                    unreachable_count += 1
                else:
                    saved += 1

            except asyncio.CancelledError:
                for t, _ in pending:
                    t.cancel()
                if current is not None:
                    current.cancel()
                raise
            except Exception as e:
                current = None
                log.error('auto_scan: ERROR', index=idx, total=total, path=rel_path, error=e)
                yield f'data: {json.dumps({"type": "file_error", "index": idx, "total": total, "path": rel_path, "name": os.path.basename(rel_path), "error": type(e).__name__})}\n\n'
                errors += 1

        yield f'data: {json.dumps({"type": "done", "saved": saved, "errors": errors, "skipped": skipped, "unreachable": unreachable_count, "total": total})}\n\n'
        log.info('auto_scan: done', saved=saved, errors=errors, skipped=skipped,
                 unreachable=unreachable_count, total=total)
        log.debug('[Tagfetch] auto_scan: complete', total=total, success=saved, failed=errors,
                  skipped=skipped, unreachable=unreachable_count)
    except GeneratorExit:
        # Отключение клиента — отменяем незавершённые lookup-задачи,
        # чтобы не оставлять «Task was destroyed» в логе.
        # `current` — уже вынутая из `pending` задача под await: без неё
        # отмена била бы только по словарю, а in-flight работа утекала.
        for task, _ in pending:
            task.cancel()
        if current is not None:
            current.cancel()
        pass
