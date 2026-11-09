"""Media tag fetching: MD5 lookup against Rule34/Danbooru (api_fetch_file helper).

Экспорт: _lock, fetch_file_tags
"""

import asyncio
import contextlib
import os
from typing import cast

from .. import state as _state
from ..config import API_DELAY, _DB_PATH
from ..database import _ensure_categories, _ensure_r34_categories, _normalize_r34_tag_info
from ..logging_setup import get_logger
from .media_helpers import (
    _ensure_scan_results_table,
    _get_tag_categories,
    _mark_tags_found,
    _mark_tags_not_found,
    _md5_from_filename,
    compute_md5,
    find_file_in_db,
)
from .content_search_download import resolve_r34_post_stamp
from .db_index import coerce_post_date, coerce_post_id

log = get_logger(__name__)

_lock = asyncio.Lock()


async def _unreachable_sources(r34_result, dan_result) -> list[str]:
    """Sites we could not ASK, as opposed to sites that answered "no such post".

    `api_raw` reports its own failures on an additive `'error'` key, so a dead
    source is already known without a probe. Only the sites that gave no
    verdict of their own fall through to `source_reachable`, whose probe is
    owned by `services/tagfetch_scan.py` — hence the lazy import.
    """
    from .tagfetch_scan import source_reachable

    unreachable: list[str] = []
    for site, result in (('rule34', r34_result), ('danbooru', dan_result)):
        if not isinstance(result, dict):
            unreachable.append(site)
            continue
        if result.get('error') or not await source_reachable(site):
            unreachable.append(site)
    return unreachable


async def fetch_file_tags(rel_path: str, filepath: str, settings: dict) -> dict:
    """Fetch tags by MD5 from Rule34 and Danbooru (api_fetch_file helper)."""
    # Единый кеш API/MD5 живёт в state (state.api_cache/md5_cache) — тот же,
    # что используют tagfetch и кнопки очистки. Рост dict не ограничен (L4, вне scope).
    api_cache, md5_cache = _state.api_cache, _state.md5_cache
    async with _lock:
        fname_md5 = _md5_from_filename(os.path.basename(rel_path))
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = fname_md5 or await asyncio.to_thread(compute_md5, filepath)
            md5_cache[rel_path] = md5
        log.debug('[FetchFile]', md5=md5, fname_md5=fname_md5)
        creds = settings.get('credentials', {})
        log.debug(
            '[FetchFile] api_fetch_file API keys',
            r34_uid_state='SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
            r34_key_state='SET' if creds.get('rule34', {}).get('key') else 'MISSING',
            dan_login_state='SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
            dan_key_state='SET' if creds.get('danbooru', {}).get('key') else 'MISSING',
        )
        r34_result = api_cache.get(f'{md5}_r34')
        if r34_result is None:
            from backends import fetch_tags
            r34_result = await fetch_tags('rule34', md5, settings)
            if not (isinstance(r34_result, dict) and r34_result.get('error')):
                api_cache[f'{md5}_r34'] = r34_result
            else:
                log.debug('[FetchFile] r34 unreachable — not cached', get=r34_result.get('error'))
            await asyncio.sleep(API_DELAY)
        else:
            log.debug('[FetchFile] r34 cache HIT')
        dan_result = api_cache.get(f'{md5}_dan')
        if dan_result is None:
            from backends import fetch_tags
            dan_result = await fetch_tags('danbooru', md5, settings)
            if not (isinstance(dan_result, dict) and dan_result.get('error')):
                api_cache[f'{md5}_dan'] = dan_result
            else:
                log.debug('[FetchFile] dan unreachable — not cached', get=dan_result.get('error'))
            await asyncio.sleep(API_DELAY)
        else:
            log.debug('[FetchFile] dan cache HIT')
        # If MD5 came from filename and only one site found tags → try content MD5 for the other
        r34_tags0 = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags0 = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        if fname_md5 and md5 == fname_md5 and (bool(r34_tags0) != bool(dan_tags0)):
            content_md5 = await asyncio.to_thread(compute_md5, filepath)
            if content_md5 != fname_md5:
                missing_r34 = not r34_tags0
                log.debug(
                    'api_fetch_file filename MD5 only found, trying content MD5 for',
                    missing='dan' if dan_tags0 else 'r34',
                    content_md5=content_md5,
                    rel_path=rel_path,
                )
                if missing_r34:
                    r34_result = api_cache.get(f'{content_md5}_r34')
                    if r34_result is None:
                        from backends import fetch_tags
                        r34_result = await fetch_tags('rule34', content_md5, settings)
                        if not (isinstance(r34_result, dict) and r34_result.get('error')):
                            api_cache[f'{content_md5}_r34'] = r34_result
                        else:
                            log.debug(
                                '[FetchFile] r34 unreachable — not cached',
                                get=r34_result.get('error'),
                            )
                        await asyncio.sleep(API_DELAY)
                else:
                    dan_result = api_cache.get(f'{content_md5}_dan')
                    if dan_result is None:
                        from backends import fetch_tags
                        dan_result = await fetch_tags('danbooru', content_md5, settings)
                        if not (isinstance(dan_result, dict) and dan_result.get('error')):
                            api_cache[f'{content_md5}_dan'] = dan_result
                        else:
                            log.debug(
                                '[FetchFile] dan unreachable — not cached',
                                get=dan_result.get('error'),
                            )
                        await asyncio.sleep(API_DELAY)
    # Save Danbooru categories to DB on fetch
    if isinstance(dan_result, dict) and dan_result.get('tags'):
        with contextlib.suppress(Exception):
            await _ensure_categories(dan_result)
    if isinstance(r34_result, dict) and r34_result.get('tags'):
        with contextlib.suppress(Exception):
            await _ensure_r34_categories(r34_result.get('tags', []), r34_result.get('tag_info'))
    tag_categories = {}
    db_tags = ''
    if os.path.exists(_DB_PATH):
        row = await find_file_in_db(rel_path, settings)
        if row:
            db_tags = row['tags']
        try:
            tag_colors, _ = await _get_tag_categories()
            tag_categories = tag_colors
        except Exception:
            pass
    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
    log.debug('[FetchFile] tags per site', r34_tags=len(r34_tags), dan_tags=len(dan_tags))
    if r34_tags or dan_tags:
        await _ensure_scan_results_table()
        await _mark_tags_found(rel_path)
    else:
        unreachable = await _unreachable_sources(r34_result, dan_result)
        if unreachable:
            log.info(
                'fetch: source unreachable — verdict withheld',
                path=rel_path,
                md5=md5,
                join='+'.join(unreachable),
            )
        else:
            await _ensure_scan_results_table()
            await _mark_tags_not_found(rel_path)
    if r34_tags or dan_tags:
        log.info('fetch', path=rel_path, md5=md5, r34=len(r34_tags), dan=len(dan_tags))
    else:
        log.info('fetch', path=rel_path, md5=md5, r34=len(r34_tags), dan=len(dan_tags))
    r34_map = cast(dict, r34_result)
    dan_map = cast(dict, dan_result)
    # Post identity, derived from the payloads above — no extra request. rule34
    # answers with `change` (it has no `created_at`), danbooru with `created_at`;
    # `resolve_r34_post_stamp` owns that asymmetry. Consumers write these into
    # `files.post_id` / `files.post_date`; a miss stays None so the row keeps
    # NULL instead of borrowing the download time.
    r34_stamp = resolve_r34_post_stamp(r34_result) if isinstance(r34_result, dict) else {}
    return {
        'r34': r34_map.get('tags', []),
        'r34_image': r34_map.get('file_url', ''),
        'r34_preview': r34_map.get('preview_url', ''),
        'r34_tag_info': _normalize_r34_tag_info(r34_map.get('tag_info')) if isinstance(r34_map, dict) else {},
        'dan': dan_map.get('tags', []),
        'dan_general': dan_map.get('tag_general', []),
        'dan_artist': dan_map.get('tag_artist', []),
        'dan_character': dan_map.get('tag_character', []),
        'dan_copyright': dan_map.get('tag_copyright', []),
        'dan_meta': dan_map.get('tag_meta', []),
        'dan_image': dan_map.get('large_file_url', '') or dan_map.get('file_url', ''),
        'dan_preview': dan_map.get('large_file_url', '') or dan_map.get('preview_url', ''),
        'db_tags': db_tags,
        'tag_categories': tag_categories,
        'md5': md5,
        'post_id': r34_stamp.get('post_id') or coerce_post_id(dan_map.get('post_id')),
        'post_date': r34_stamp.get('post_date') or coerce_post_date(dan_map.get('created_at')),
    }