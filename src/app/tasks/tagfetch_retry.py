"""Retry tagfetch for files that still carry no real tag («Без тегов»).

One background coroutine plus a job registry. The router dispatches through
`state.spawn_task` and answers with a task id; the client polls
`GET /api/tagfetch/retry/status`, the same shape `download_tasks`
(`content_search_manager`) already has.

What this module deliberately does NOT do:

  · It does not reimplement the lookup. `_do_lookup` (tagfetch_gallery) owns the
    MD5 dance — primary MD5, content-MD5 fallback, filename-MD5 fallback — and
    the reachability probe that decides whether an empty answer is a MISS or a
    FAILURE.
  · It does not reimplement the write. `save_file` is the single tag writer
    (merge + aspect ratio + width/height + cache invalidation).
  · It does not CLEAR a verdict before asking. `should_skip_scan(force=True)`
    would delete the `scan_results` row up front, so a crash mid-job would
    demote a `no_match` row to `never_fetched`. Instead the old verdict simply
    stays until the new one overwrites it, and a row is never re-classified by
    an interrupted run.
"""

import asyncio
import os
import time
from typing import cast

from ..config import (
    _safe_media_path,
)
from ..database import (
    _ensure_categories,
    _ensure_r34_categories,
    _has_non_meta_tags,
    find_file_in_db,
)
from ..logging_setup import get_logger
from ..services.media_helpers import (
    _md5_from_filename,
    compute_md5,
)
from ..services.tagfetch_save import save_file
from ..state import md5_cache, settings
from ..tasks.scan import (
    ensure_auto_scan_table,
    ensure_scan_results_table,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
)
from .tagfetch_gallery import _do_lookup

log = get_logger(__name__)

# Job records, newest last. Read by the router; never mutated outside this file.
retry_jobs: dict[str, dict] = {}

# Only finished jobs are pruned — a running one is the guard below.
_RETRY_JOBS_KEPT = 20

# Outcome key → the counter it increments. `'error'` and a failed iteration are
# counted separately: `error` is the string field, `errors` the counter.
_COUNTED_OUTCOMES = ('matched', 'still_untagged', 'withheld', 'skipped', 'missing')


def _new_job(task_id: str, total: int, scope: str) -> dict:
    job = {
        'task_id': task_id,
        'scope': scope,
        'status': 'queued',
        'total': total,
        'done': 0,
        'matched': 0,
        'still_untagged': 0,
        'withheld': 0,
        'skipped': 0,
        'missing': 0,
        'errors': 0,
        'current': '',
        'error': '',
        'started_at': 0,
        'updated_at': int(time.time()),
        'ended_at': 0,
    }
    retry_jobs[task_id] = job
    _prune_jobs()
    return job


def _prune_jobs() -> None:
    finished = [
        tid for tid, job in retry_jobs.items()
        if job['status'] in ('done', 'failed')
    ]
    for tid in finished[:max(0, len(retry_jobs) - _RETRY_JOBS_KEPT)]:
        retry_jobs.pop(tid, None)


def active_retry_job() -> dict | None:
    """The job currently queued or running, or None.

    Retry drives the same Rule34/Danbooru rate limits as `auto_scan`, so two
    concurrent retries would only slow each other down and interleave writes to
    the same rows. The router refuses a second dispatch with 409.
    """
    for job in retry_jobs.values():
        if job['status'] in ('queued', 'running'):
            return job
    return None


def register_retry_job(task_id: str, total: int, scope: str) -> dict:
    return _new_job(task_id, total, scope)


async def retry_untagged_job(task_id: str, paths: list[str]) -> None:
    """Re-run the tagfetch pipeline for `paths`, one file at a time.

    Outcome per file (counted in the job record, never inferred later):

      matched        tags were written        → the row leaves the untagged list
      no_match       both sources answered,  → stays in `no_match`, and
                     neither had the MD5         `mark_tags_not_found` refreshes
                                                `found_at` (INSERT OR REPLACE)
      withheld       a source did not answer → verdict untouched, so the row
                                                keeps the state it had
      skipped        the file gained tags    → it is no longer in the section
                     while the job ran
      missing        the file is gone         → nothing written, row untouched
      errors         the iteration raised     → counted and logged, run continues
    """
    job = retry_jobs.get(task_id)
    if job is None:  # dropped by pruning: nothing to report to
        return
    job['status'] = 'running'
    job['started_at'] = int(time.time())
    job['updated_at'] = job['started_at']

    media_dir = str(settings.get('media_dir', ''))
    if not media_dir:
        job['status'] = 'failed'
        job['error'] = 'no media dir'
        job['ended_at'] = int(time.time())
        log.error('tagfetch_retry: no media_dir in settings — nothing retried', task_id=task_id)
        return

    await ensure_auto_scan_table()
    await ensure_scan_results_table()
    log.info('tagfetch_retry: starting', task_id=task_id, paths=len(paths))

    try:
        for idx, rel_path in enumerate(paths, 1):
            job['current'] = rel_path
            try:
                outcome = await _retry_one(rel_path)
            except asyncio.CancelledError:
                # Re-raise first: the teardown contract must survive shutdown.
                job['ended_at'] = int(time.time())
                raise
            except Exception as exc:
                log.error('tagfetch_retry: ERROR', task_id=task_id, index=idx, total=len(paths),
                          path=rel_path, error=exc)
                job['errors'] += 1
                outcome = 'error'

            if outcome in _COUNTED_OUTCOMES:
                job[outcome] += 1
            job['done'] = idx
            job['updated_at'] = int(time.time())

        job['status'] = 'done'
    finally:
        job['current'] = ''
        job['ended_at'] = int(time.time())
        job['updated_at'] = job['ended_at']
        log.info('tagfetch_retry: done',
                 task_id=task_id, matched=job['matched'], still_untagged=job['still_untagged'],
                 withheld=job['withheld'], skipped=job['skipped'], missing=job['missing'],
                 errors=job['errors'], total=job['total'])


async def _retry_one(rel_path: str) -> str:
    """Retry a single file; returns one of the outcome keys on the job record."""
    # `allow_restricted=True` — see tagfetch_gallery.py: the restriction is a
    # SERVING gate, so a real file must not be reported as `missing`.
    filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return 'missing'

    existing = await find_file_in_db(rel_path)
    if existing and _has_non_meta_tags(existing['tags'] or ''):
        # Tagged by someone else since the section was rendered. Writing a
        # verdict here would answer a question nobody is asking any more.
        return 'skipped'

    fname_md5 = _md5_from_filename(os.path.basename(rel_path)) or ''
    md5 = md5_cache.get(rel_path) or fname_md5
    if not md5:
        md5 = await asyncio.to_thread(compute_md5, filepath)
    if not md5:
        return 'missing'
    md5_cache[rel_path] = md5

    result = cast(dict, await _do_lookup({
        'rel_path': rel_path,
        'filepath': filepath,
        'md5': md5,
        'fname_md5': fname_md5,
        'settings': settings,
    }))

    all_tags = result.get('all_tags') or []
    unreachable = result.get('unreachable') or []

    if all_tags:
        # `save_file`'s third argument is the TAG STRING when it is not one of
        # r34/dan/both — that path merges into the existing CSV and adds the
        # aspect-ratio tag, without touching scan_results. The verdict is
        # written here instead, because `_do_lookup` may have found the tags
        # under a DIFFERENT md5 than the one in `md5_cache`, which the r34/dan
        # paths inside `save_file` would look up and miss.
        saved = await save_file(rel_path, '', ','.join(str(t) for t in all_tags))
        if not isinstance(saved, dict) or not saved.get('ok'):
            return 'error'
        await mark_tags_found(rel_path)
        await mark_auto_scanned(rel_path)
        dan_result = result.get('dan_result')
        if isinstance(dan_result, dict) and dan_result.get('tags'):
            await _ensure_categories(dan_result)
        r34_tags = result.get('r34_tags') or []
        if r34_tags:
            r34_result = result.get('r34_result')
            r34_info = r34_result.get('tag_info') if isinstance(r34_result, dict) else None
            await _ensure_r34_categories(r34_tags, r34_info)
        log.debug('tagfetch_retry: matched', path=rel_path, tags=len(all_tags))
        return 'matched'

    if unreachable:
        # An empty answer from a host that never answered is not a miss. Leave
        # the row exactly as it is: a fresh tags_found=0 would freeze a guess
        # into the database for the whole negative-verdict TTL.
        log.debug('tagfetch_retry: unreachable, verdict withheld',
                  path=rel_path, sites='+'.join(str(u) for u in unreachable))
        return 'withheld'

    await mark_tags_not_found(rel_path)
    await mark_auto_scanned(rel_path)
    log.debug('tagfetch_retry: no match, verdict refreshed', path=rel_path)
    return 'still_untagged'
