"""Sample-preview routes: list local previews, look up the original, replace it.

Four endpoints, deliberately split because they have wildly different costs:

  * `GET /api/samples` — LOCAL only. A filesystem walk plus one DB read; no remote
    call. N source-API calls behind one GET is a timeout generator, so the remote
    half lives in its own endpoint and is fetched per row by the modal. Every sample
    the walk can see is reported with its real state (`ready`, `unindexed`,
    `unresolvable`) — 27 rows, not the 3 the md5-only filter used to admit.
  * `GET /api/samples/{sample_id}/original` — ONE remote call, for the right-hand
    side of the modal. 404 `original_not_found` when the source has no post for that
    md5; every other failure carries a `reason` (`no_credentials`, `network_error`,
    `bad_payload`) so the modal can stop calling a proxy hiccup "nothing found".
  * `POST /api/samples/{sample_id}/manual` — the fallback when the md5 is unknown:
    a rule34 post id or an http(s) URL, both resolved through a gate and answered in
    the same shape as `/original`.
  * `POST /api/samples/{sample_id}/replace` — the only writer. The preview goes to
    trash, the verified original takes its place, the row is re-scanned.

`{sample_id}` is opaque (`services.replace_original.sample_id_for`), never a path:
a path in a URL invites traversal, and the path is resolved from the DB here anyway.
It is a digest of the PATH, so an on-disk preview with no `files` row is addressable
too — the lookup only needs the md5 in the filename.

Экспорт: samples_router
"""

import asyncio
import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import _safe_media_path
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services.media_helpers import get_image_dimensions
from ..services.replace_original import (
    REASON_BAD_PAYLOAD,
    REASON_INVALID_VALUE,
    REASON_NOT_ON_SITE,
    SampleCandidate,
    find_samples,
    lookup_original,
    parse_sample_name,
    replace_with_original,
    resolve_manual,
    sample_id_for,
    sample_name_hash,
)
from ..state import settings as _settings
from .admin import require_permission

log = get_logger(__name__)

samples_router = APIRouter()

_DEFAULT_PER_PAGE = 50
_MAX_PER_PAGE = 200

#: States the modal renders. `ready` can be looked up and replaced; `unindexed` is a
#: 32-hex preview with no `files` row (no id to act on); `unresolvable` carries a
#: SHA-1 token in its name, so there is no md5 to query and no site recorded.
_STATE_RANK = {'ready': 0, 'unindexed': 1, 'unresolvable': 2}

#: Refusal → HTTP status. Anything unmapped is a 409 (the request was well-formed,
#: the file simply did not pass a rule).
_STATUS = {
    'path_not_allowed': 404,
    'name_mismatch': 404,
    'sample_not_found': 404,
    'sample_file_missing': 404,
    'original_not_found': 404,
    'no_credentials': 409,
    'network_error': 502,
    'bad_payload': 502,
    'not_on_site': 404,
    'invalid_value': 400,
    'blocked_url': 502,
    'download_failed': 502,
    'too_large': 502,
    'trash_failed': 500,
    'replace_failed': 500,
}


# ── DB rows ──


async def _sample_rows() -> dict[str, dict[str, object]]:
    """EVERY indexed row whose name starts with `sample`, keyed by `files.path`.

    No `parse_sample_name` filter on purpose. The 40-hex rows are named samples too;
    dropping them here is what made the modal claim 3 rows when the table holds 27.
    They are classified as `unresolvable` below instead.

    `LIKE 'sample%'` is a superstring filter — the strict shape is decided by
    `sample_name_hash`, so the SQL never has to spell an escape for `_`.
    """
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text('SELECT path, name, tags, size FROM files WHERE lower(name) LIKE :pattern'),
                {'pattern': 'sample%'},
            )
        ).fetchall()
    return {
        row[0]: {'name': row[1] or '', 'tags': row[2] or '', 'db_size': row[3]}
        for row in rows
    }


def _addressable(rows: dict[str, dict[str, object]]) -> dict[str, dict[str, object]]:
    """Only the rows an opaque id can address: a 32-hex name is the replacable shape."""
    return {
        path: row
        for path, row in rows.items()
        if parse_sample_name(str(row['name'] or '')) is not None
    }


async def _resolve_row(sample_id: str) -> dict[str, object] | None:
    """Row for one opaque id, or None. The token is matched, never trusted as a path."""
    for path, row in _addressable(await _sample_rows()).items():
        if sample_id_for(path) == sample_id:
            return {'path': path, **row}
    return None


async def _candidate_for(row: dict[str, object]) -> SampleCandidate | None:
    """Rebuild the on-disk candidate from a DB row (path containment included)."""
    rel_path = str(row['path'])
    sample_hash = parse_sample_name(str(row.get('name') or ''))
    if sample_hash is None:
        return None
    abs_path = _safe_media_path(rel_path, _settings, allow_restricted=True)
    if not abs_path or not os.path.isfile(abs_path):
        log.warning('samples: is indexed but not on disk', rel_path=rel_path)
        return None
    width, height = await asyncio.to_thread(get_image_dimensions, abs_path)
    try:
        stat = os.stat(abs_path)
    except OSError:
        return None
    return SampleCandidate(
        rel_path=rel_path,
        abs_path=abs_path,
        hash=sample_hash,
        size=stat.st_size,
        width=width,
        height=height,
        mtime=int(stat.st_mtime),
    )


async def _resolve(sample_id: str) -> tuple[dict[str, object] | None, SampleCandidate | None]:
    """`(row, candidate)` for an opaque id — the row may be None, the candidate may not.

    The id is a digest of the PATH, so an UNINDEXED preview is addressable too: the
    lookup needs the md5 from the filename, not a `files` row. That is why a preview
    that exists on disk but was never indexed can still be looked up and replaced —
    the row only contributes tags. The disk walk runs only after the DB lookup misses
    (an unindexed preview, or a bogus id), and both paths are admin-gated.
    """
    row = await _resolve_row(sample_id)
    if row is not None:
        return row, await _candidate_for(row)
    for candidate in await find_samples(_settings):
        if sample_id_for(candidate.rel_path) == sample_id:
            return None, candidate
    return None, None


# ── Inventory: everything on disk, with the truth about what it is ──


def _item(candidate: SampleCandidate, state: str, tags: object) -> dict[str, object]:
    return {
        'id': sample_id_for(candidate.rel_path),
        'path': candidate.rel_path,
        'name': os.path.basename(candidate.rel_path),
        'hash': candidate.hash,
        'state': state,
        'size': candidate.size,
        'width': candidate.width,
        'height': candidate.height,
        'mtime': candidate.mtime,
        'tags': tags,
    }


async def _inventory() -> dict[str, object]:
    """Every sample-shaped file the walk can see, sorted ready-first.

    The walk is the authority (a preview that exists on disk is shown even when it was
    never indexed); the DB supplies only the tags and the index state. The 40-hex
    previews are listed as `unresolvable` rather than hidden, because the modal's job
    is to explain them, not to pretend the library holds three files.

    `missing` is defensive only: an indexed row whose file the walk did not reach and
    that does not exist (zero such rows on 2026-11-06) is counted, never deleted.
    """
    candidates = await find_samples(_settings)
    rows = await _sample_rows()

    items: list[dict[str, object]] = []
    unindexed = 0
    for candidate in candidates:
        row = rows.get(candidate.rel_path)
        if len(candidate.hash) != 32:
            items.append(_item(candidate, 'unresolvable', row['tags'] if row else ''))
            continue
        if row is None:
            unindexed += 1
            items.append(_item(candidate, 'unindexed', ''))
            continue
        items.append(_item(candidate, 'ready', row['tags']))

    walked = {candidate.rel_path for candidate in candidates}
    missing: list[str] = []
    for path, row in rows.items():
        if path in walked:
            continue
        parsed = sample_name_hash(str(row['name'] or ''))
        if parsed is None:
            continue
        abs_path = _safe_media_path(path, _settings, allow_restricted=True)
        if not abs_path or not os.path.isfile(abs_path):
            missing.append(path)
            continue
        # Indexed, on disk, but outside the walk (a dot-directory, a moved root):
        # still addressable, so measure it here instead of dropping it.
        width, height = await asyncio.to_thread(get_image_dimensions, abs_path)
        try:
            stat = os.stat(abs_path)
        except OSError:
            missing.append(path)
            continue
        state = 'ready' if parsed[1] else 'unresolvable'
        items.append({
            'id': sample_id_for(path),
            'path': path,
            'name': os.path.basename(path),
            'hash': parsed[0],
            'state': state,
            'size': stat.st_size,
            'width': width,
            'height': height,
            'mtime': int(stat.st_mtime),
            'tags': row['tags'],
        })

    items.sort(key=lambda item: (_STATE_RANK.get(str(item['state']), 9), str(item['path'])))
    return {
        'items': items,
        'unindexed': unindexed,
        'unresolvable': sum(1 for item in items if item['state'] == 'unresolvable'),
        'missing': missing,
    }


def _original_payload(original) -> dict[str, object]:
    return {
        'url': original.url,
        'site': original.site,
        'post_id': original.post_id,
        'preview_url': original.preview_url,
        'tags': list(original.tags),
        'tag_info': original.tag_info,
        'file_size': original.file_size,
        'width': original.width,
        'height': original.height,
    }


async def _manual_value(request: Request) -> str | None:
    """The `manual` field of a JSON body, stripped, or None.

    Tolerates an absent/empty body: `POST /replace` without one keeps the automatic
    md5 path, which is what every client did before the manual field existed.
    """
    try:
        data = await request.json()
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    value = data.get('manual')
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value or None


def _lookup_failure(result) -> JSONResponse:
    """Refusal body for a lookup that produced no original.

    `not_on_site` keeps the historical `{'error': 'original_not_found'}` — that is what
    the modal has always read as "the site has no post" — and adds the finer `reason`.
    The rest are OUR side of the wire and travel as `error` verbatim, so a proxy
    timeout stops looking like an honest miss.
    """
    reason = result.reason or REASON_BAD_PAYLOAD
    if reason == REASON_NOT_ON_SITE:
        return JSONResponse(status_code=404, content={'error': 'original_not_found', 'reason': reason})
    status = _STATUS.get(reason, 502)
    return JSONResponse(status_code=status, content={'error': reason, 'reason': reason})


# ── Endpoints ──


@samples_router.get('/api/samples', response_model=dict)
async def api_list_samples(
    page: int = 1,
    per_page: int = _DEFAULT_PER_PAGE,
    user: dict = Depends(require_permission('admin')),
):
    """Paginated local previews with their real state. No remote lookups."""
    inventory = await _inventory()
    items = inventory['items']

    try:
        page_num = max(1, int(page))
    except (TypeError, ValueError):
        page_num = 1
    try:
        size_num = max(1, min(int(per_page), _MAX_PER_PAGE))
    except (TypeError, ValueError):
        size_num = _DEFAULT_PER_PAGE
    start = (page_num - 1) * size_num
    return {
        'ok': True,
        'samples': items[start:start + size_num],
        'total': len(items),
        'unindexed': inventory['unindexed'],
        'unresolvable': inventory['unresolvable'],
        'missing': len(inventory['missing']),
        'page': page_num,
        'per_page': size_num,
    }


@samples_router.get('/api/samples/{sample_id}/original', response_model=dict)
async def api_sample_original(
    sample_id: str,
    user: dict = Depends(require_permission('admin')),
):
    """The source-side half of the modal: remote URL, dimensions, tags."""
    row, candidate = await _resolve(sample_id)
    if row is None and candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_not_found'})
    if candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_file_missing'})

    result = await lookup_original(candidate, _settings)
    if not result.ok:
        return _lookup_failure(result)
    return {'ok': True, 'sample_id': sample_id, 'original': _original_payload(result.original)}


@samples_router.post('/api/samples/{sample_id}/manual', response_model=dict)
async def api_sample_manual(
    sample_id: str,
    request: Request,
    user: dict = Depends(require_permission('admin')),
):
    """Resolve an original from a user-supplied post id or URL.

    Nothing is downloaded here, and the value is not echoed back blindly either: a post
    id becomes an authenticated `tags=id:<n>` query, and a URL must pass the same SSRF
    gate the downloader uses. The answer has the same shape as `/original`, so the
    modal treats a manual hit exactly like an automatic one.
    """
    row, candidate = await _resolve(sample_id)
    if row is None and candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_not_found'})
    value = await _manual_value(request)
    if value is None:
        return JSONResponse(status_code=400, content={'error': REASON_INVALID_VALUE})

    result = await resolve_manual(value, _settings)
    if not result.ok:
        return _lookup_failure(result)
    return {
        'ok': True,
        'sample_id': sample_id,
        'manual': True,
        'original': _original_payload(result.original),
    }


@samples_router.post('/api/samples/{sample_id}/replace', response_model=dict)
async def api_replace_sample(
    sample_id: str,
    request: Request,
    user: dict = Depends(require_permission('admin')),
):
    """Download the original over the preview. Nothing moves without this call.

    Without a body the URL is re-fetched from the source by md5 — the previous GET may
    be minutes old, and a client-supplied URL would be an SSRF primitive. WITH a
    `manual` body the admin is deliberately supplying one; it is resolved through the
    same gate (`resolve_manual`) and re-validated again inside `replace_with_original`,
    so it still never reaches the filesystem unchecked.
    """
    row, candidate = await _resolve(sample_id)
    if row is None and candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_not_found'})
    if candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_file_missing'})

    manual = await _manual_value(request)
    if manual is not None:
        result = await resolve_manual(manual, _settings)
    else:
        result = await lookup_original(candidate, _settings)
    if not result.ok:
        return _lookup_failure(result)
    original = result.original
    if original is None:  # defensive: `ok` is exactly `original is not None`
        return _lookup_failure(result)

    outcome = await replace_with_original(candidate, original, _settings)
    if not outcome.ok:
        reason = outcome.error or 'replace_failed'
        # `http_<code>` is a source-side failure, not a local refusal → 502.
        status = _STATUS.get(reason, 502 if reason.startswith('http_') else 409)
        return JSONResponse(status_code=status, content={'error': reason})
    return {
        'ok': True,
        'sample_id': sample_id,
        'path': outcome.path,
        'size': outcome.size,
        'width': outcome.width,
        'height': outcome.height,
        'tags': outcome.tags,
        'trash_id': outcome.trash_id,
        'warning': outcome.error,
    }
