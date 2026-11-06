"""Background task: find original files for sample_XXX by MD5 lookup on booru APIs.

Moved from routes/misc.py as part of F-28 monolith split.
"""

import asyncio
import os

from sqlalchemy import text

from backends import fetch_tags

from .. import state as _state
from ..database import _ensure_r34_categories, _remove_stale_record, get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)


async def find_sample_originals_task(task_id: str) -> None:
    """Background task: query DB for sample_XXX files, look up on booru APIs, store progress."""
    try:
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id] = {'status': 'running', 'total': 0, 'found': 0, 'errors': 0, 'done': 0, 'results': {}}
        media_dir = _state.settings.get('media_dir', '')
        async with get_async_session() as session:
            result = await session.execute(
                text("SELECT path, name, COALESCE(tags,'') as tags FROM files WHERE name LIKE 'sample_%'")
            )
            rows = result.fetchall()

            # Stale check: skip + remove sample records whose files no longer exist
            valid_rows = []
            stale_count = 0
            for path, name, tags in rows:
                full = os.path.join(media_dir, path) if media_dir else path
                if os.path.exists(full):
                    valid_rows.append((path, name, tags))
                else:
                    await _remove_stale_record(session, path, 'find-originals: sample file not on disk')
                    stale_count += 1
            if stale_count:
                log.debug('find-originals: removed stale sample_ records', stale_count=stale_count)
                await session.commit()
            rows = valid_rows

        md5_map: dict[str, list[dict[str, str]]] = {}
        for path, name, tags in rows:
            basename = os.path.splitext(name)[0]
            if basename.startswith('sample_'):
                md5 = basename[7:]
                if md5 and len(md5) == 32 and all(c in '0123456789abcdef' for c in md5.lower()):
                    md5_map.setdefault(md5, []).append({'path': path, 'name': name, 'tags': tags})
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id]['total'] = len(md5_map)
        results: dict[str, dict[str, object]] = {}
        for i, md5 in enumerate(md5_map):
            if i > 0:
                await asyncio.sleep(1)
            async with _state.find_originals_lock:
                if _state.find_originals_progress[task_id]['status'] == 'cancelled':
                    return
            sample_names = ', '.join(s['name'] for s in md5_map[md5])
            originals: list[dict[str, object]] = []
            r34 = await fetch_tags('rule34', md5, _state.settings)
            if r34.get('tags'):
                log.debug(
                    'find-originals r34 FOUND for',
                    task_id=task_id,
                    sample_names=sample_names,
                    md5=md5,
                    count=len(r34['tags']),
                )
                r34_info = r34.get('tag_info') if isinstance(r34, dict) else None
                originals.append({'source': 'rule34', 'file_url': r34.get('file_url', ''), 'tags': r34['tags'], 'tag_info': r34_info or {}})
                await _ensure_r34_categories(r34['tags'], r34_info)
            else:
                log.debug(
                    'find-originals r34 NOT FOUND for',
                    task_id=task_id,
                    sample_names=sample_names,
                    md5=md5,
                )
            dan = await fetch_tags('danbooru', md5, _state.settings)
            if dan.get('tags'):
                log.debug(
                    'find-originals dan FOUND for',
                    task_id=task_id,
                    sample_names=sample_names,
                    md5=md5,
                    count=len(dan['tags']),
                )
                flat_tags = dan['tags']
                if dan.get('tag_general'):
                    flat_tags.extend(dan['tag_general'])
                originals.append({'source': 'danbooru', 'file_url': dan.get('large_file_url', '') or dan.get('file_url', ''), 'tags': flat_tags})
            else:
                log.debug(
                    'find-originals dan NOT FOUND for',
                    task_id=task_id,
                    sample_names=sample_names,
                    md5=md5,
                )
            if originals:
                results[md5] = {'sample_files': md5_map[md5], 'originals': originals}
            async with _state.find_originals_lock:
                p = _state.find_originals_progress[task_id]
                p['done'] += 1
                if originals:
                    p['found'] += 1
                p['results'] = results
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id]['status'] = 'done'
            _state.find_originals_progress[task_id]['results'] = results
    except Exception as e:
        log.error('find-originals task error', error=e)
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id]['status'] = 'error'
            _state.find_originals_progress[task_id]['error'] = str(e)
