"""Search v2 routes — the "new posts by tag" reading page.

Three endpoints, all behind ``require_auth`` because they read the owner's own
library or spend the owner's source traffic:

* ``GET  /api/new/top-tags``  — category-spread local tag strip
* ``GET  /api/new/tags``      — local tag search with local counts
* ``GET  /api/new/posts``     — everything published for a tag after the newest
  post the owner already owns

There is deliberately NO "mark as seen" endpoint: the cut-off is derived from
``files.post_date`` (written by the download paths), not from a button. The
``search_watermarks`` table keeps its rows — schema rule — but nothing reads or
writes it any more.

Business logic lives in ``services/search_v2.py``. Nothing here touches the
existing content-search endpoints.
"""

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..auth import require_auth
from ..logging_setup import get_logger
from ..services.search_v2 import (
    DEFAULT_TAG_SEARCH,
    DEFAULT_TOP_TAGS,
    MAX_PAGE_SIZE,
    MAX_TAG_LENGTH,
    MAX_TAG_SEARCH,
    MAX_TOP_TAGS,
    NEW_PAGE_SIZE,
    fetch_new_posts,
    normalize_source_ids,
    search_local_tags,
    top_tags,
)

log = get_logger(__name__)

new_search_router = APIRouter()

_PERIODS = {'day', 'week', 'month', 'all'}
_AI_MODES = {'exclude', 'include', 'only'}


def _int_param(request: Request, name: str, default: int, low: int, high: int) -> int:
    try:
        value = int(request.query_params.get(name, '') or default)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, value))


@new_search_router.get('/api/new/top-tags', response_model=dict)
async def api_new_top_tags(request: Request, user: dict = Depends(require_auth)):
    """Most frequent local tags, spaced across categories; ``photo`` excluded."""
    limit = _int_param(request, 'limit', DEFAULT_TOP_TAGS, 1, MAX_TOP_TAGS)
    log.debug('[SearchV2] top_tags', limit=limit, user=user.get('username', ''))
    return {'tags': await top_tags(limit)}


@new_search_router.get('/api/new/tags', response_model=dict)
async def api_new_tags(request: Request, user: dict = Depends(require_auth)):
    """Case-insensitive tag search over the local index, with local counts."""
    query = (request.query_params.get('q') or '').strip()
    limit = _int_param(request, 'limit', DEFAULT_TAG_SEARCH, 1, MAX_TAG_SEARCH)
    log.debug('[SearchV2] tags', q=query[:80], limit=limit, user=user.get('username', ''))
    return {'tags': await search_local_tags(query, limit)}


@new_search_router.get('/api/new/posts', response_model=dict)
async def api_new_posts(request: Request, user: dict = Depends(require_auth)):
    """Everything published for one tag after the newest post the owner owns.

    ``sources`` defaults to rule34,danbooru; unknown sources are reported in
    ``errors`` rather than failing the whole request. ``period`` is the FALLBACK
    window used only when the library has no dated file for this tag — the
    response says which of the two applied in ``watermark.source``.
    """
    tag = (request.query_params.get('tag') or '').strip()
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'tag_required'})
    if len(tag) > MAX_TAG_LENGTH:
        return JSONResponse(status_code=400, content={'error': 'tag_too_long'})
    period = (request.query_params.get('period') or 'week').strip().lower()
    if period not in _PERIODS:
        return JSONResponse(status_code=400, content={'error': 'invalid_period'})
    ai_mode = (request.query_params.get('ai') or 'exclude').strip().lower()
    if ai_mode not in _AI_MODES:
        return JSONResponse(status_code=400, content={'error': 'invalid_ai_mode'})
    page = _int_param(request, 'page', 1, 1, 10_000)
    per_page = _int_param(request, 'per_page', NEW_PAGE_SIZE, 1, MAX_PAGE_SIZE)

    source_ids = normalize_source_ids(request.query_params.get('sources') or 'rule34,danbooru')
    log.debug(
        '[SearchV2] posts',
        tag=tag[:80],
        sources=source_ids,
        period=period,
        ai=ai_mode,
        page=page,
        per_page=per_page,
        user=user.get('username', ''),
    )
    return await fetch_new_posts(
        tag, source_ids, period=period, ai_mode=ai_mode, page=page, per_page=per_page,
    )
