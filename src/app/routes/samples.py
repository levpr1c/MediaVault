"""Sample-preview routes: list local previews, look up the original, replace it.

Three endpoints, deliberately split because they have wildly different costs:

  * `GET /api/samples` — LOCAL only. A filesystem walk plus one DB read; no remote
    call. N source-API calls behind one GET is a timeout generator, so the remote
    half lives in its own endpoint and is fetched per row by the modal.
  * `GET /api/samples/{sample_id}/original` — ONE remote call, for the right-hand
    side of the modal. Returns 404 `original_not_found` when the source has no post
    for that md5 (a preview may be gone from the site).
  * `POST /api/samples/{sample_id}/replace` — the only writer. The preview goes to
    trash, the verified original takes its place, the row is re-scanned.

`{sample_id}` is opaque (`services.replace_original.sample_id_for`), never a path:
a path in a URL invites traversal, and the path is resolved from the DB here anyway.

Экспорт: samples_router
"""

import asyncio
import os

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import _safe_media_path
from ..database import get_async_session
from ..helpers import log_warning
from ..services.media_helpers import get_image_dimensions
from ..services.replace_original import (
    SampleCandidate,
    find_samples,
    lookup_original,
    parse_sample_name,
    replace_with_original,
    sample_id_for,
)
from ..state import settings as _settings
from .admin import require_permission

samples_router = APIRouter()

_DEFAULT_PER_PAGE = 50
_MAX_PER_PAGE = 200

#: Refusal → HTTP status. Anything unmapped is a 409 (the request was well-formed,
#: the file simply did not pass a rule).
_STATUS = {
    'path_not_allowed': 404,
    'name_mismatch': 404,
    'sample_not_found': 404,
    'sample_file_missing': 404,
    'original_not_found': 404,
    'blocked_url': 502,
    'download_failed': 502,
    'too_large': 502,
    'trash_failed': 500,
    'replace_failed': 500,
}


async def _sample_rows() -> dict[str, dict[str, object]]:
    """Indexed rows whose name looks like a sample, keyed by `files.path`.

    `LIKE 'sample%'` is a superstring filter on purpose — the strict
    `sample_<32-hex>` shape is decided by `parse_sample_name`, so the SQL never has
    to spell an escape sequence for `_`.
    """
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text('SELECT path, name, tags, size FROM files WHERE lower(name) LIKE :pattern'),
                {'pattern': 'sample%'},
            )
        ).fetchall()
    return {
        row[0]: {'name': row[1], 'tags': row[2] or '', 'db_size': row[3]}
        for row in rows
        if parse_sample_name(row[1] or '') is not None
    }


async def _resolve_row(sample_id: str) -> dict[str, object] | None:
    """Row for one opaque id, or None. The token is matched, never trusted as a path."""
    for path, row in (await _sample_rows()).items():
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
        log_warning('samples: %s is indexed but not on disk', rel_path)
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


@samples_router.get('/api/samples', response_model=dict)
async def api_list_samples(
    page: int = 1,
    per_page: int = _DEFAULT_PER_PAGE,
    user: dict = Depends(require_permission('admin')),
):
    """Paginated local previews with their DB metadata. No remote lookups."""
    candidates = await find_samples(_settings)
    rows = await _sample_rows()

    indexed: list[dict[str, object]] = []
    unindexed = 0
    for candidate in candidates:
        row = rows.get(candidate.rel_path)
        if row is None:
            # On disk but not in `files`: no stable id, so it cannot be acted on.
            unindexed += 1
            continue
        indexed.append({
            'id': sample_id_for(candidate.rel_path),
            'path': candidate.rel_path,
            'name': os.path.basename(candidate.rel_path),
            'hash': candidate.hash,
            'size': candidate.size,
            'width': candidate.width,
            'height': candidate.height,
            'mtime': candidate.mtime,
            'tags': row['tags'],
        })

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
        'samples': indexed[start:start + size_num],
        'total': len(indexed),
        'unindexed': unindexed,
        'page': page_num,
        'per_page': size_num,
    }


@samples_router.get('/api/samples/{sample_id}/original', response_model=dict)
async def api_sample_original(
    sample_id: str,
    user: dict = Depends(require_permission('admin')),
):
    """The source-side half of the modal: remote URL, dimensions, tags."""
    row = await _resolve_row(sample_id)
    if row is None:
        return JSONResponse(status_code=404, content={'error': 'sample_not_found'})
    candidate = await _candidate_for(row)
    if candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_file_missing'})

    original = await lookup_original(candidate, _settings)
    if original is None:
        return JSONResponse(status_code=404, content={'error': 'original_not_found'})
    return {'ok': True, 'sample_id': sample_id, 'original': _original_payload(original)}


@samples_router.post('/api/samples/{sample_id}/replace', response_model=dict)
async def api_replace_sample(
    sample_id: str,
    user: dict = Depends(require_permission('admin')),
):
    """Download the original over the preview. Nothing moves without this call."""
    row = await _resolve_row(sample_id)
    if row is None:
        return JSONResponse(status_code=404, content={'error': 'sample_not_found'})
    candidate = await _candidate_for(row)
    if candidate is None:
        return JSONResponse(status_code=404, content={'error': 'sample_file_missing'})

    # The URL is re-fetched here, not taken from the client: the previous GET may have
    # been minutes ago, and a client-supplied URL would be an SSRF primitive.
    original = await lookup_original(candidate, _settings)
    if original is None:
        return JSONResponse(status_code=404, content={'error': 'original_not_found'})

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
