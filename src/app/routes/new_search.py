"""Search v2 routes — the "new posts by tag" reading page.

Four endpoints, all behind ``require_auth`` because they read the owner's own
library or spend the owner's source traffic:

* ``GET  /api/new/top-tags``  — category-spread local tag strip
* ``GET  /api/new/tags``      — local tag search with local counts
* ``GET  /api/new/posts``     — new posts from the external sources
* ``POST /api/new/advance``   — move the per-tag/per-source watermark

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
    MAX_TAG_LENGTH,
    MAX_TAG_SEARCH,
    MAX_TOP_TAGS,
    SUPPORTED_SOURCES,
    advance_watermark,
    fetch_new_posts,
    normalize_source_ids,
    search_local_tags,
    top_tags,
)

log = get_logger(__name__)

new_search_router = APIRouter()

_PERIODS = {'day', 'week', 'month', 'all'}
_AI_MODES = {'exclude', 'include', 'only'}
_MODES = {'period', 'since'}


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
    """Search the selected sources for new posts of one tag.

    ``sources`` defaults to rule34,danbooru; unknown sources are reported in
    ``errors`` rather than failing the whole request.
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
    mode = (request.query_params.get('mode') or 'period').strip().lower()
    if mode not in _MODES:
        return JSONResponse(status_code=400, content={'error': 'invalid_mode'})

    source_ids = normalize_source_ids(request.query_params.get('sources') or 'rule34,danbooru')
    log.debug(
        '[SearchV2] posts',
        tag=tag[:80],
        sources=source_ids,
        period=period,
        ai=ai_mode,
        mode=mode,
        user=user.get('username', ''),
    )
    return await fetch_new_posts(tag, source_ids, period=period, ai_mode=ai_mode, mode=mode)


@new_search_router.post('/api/new/advance', response_model=dict)
async def api_new_advance(request: Request, user: dict = Depends(require_auth)):
    """Upsert the watermark for (tag, source). It only moves forward."""
    data = await request.json()
    if not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'no_data'})
    tag = str(data.get('tag') or '').strip()
    source = str(data.get('source') or '').strip().lower()
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'tag_required'})
    if len(tag) > MAX_TAG_LENGTH:
        return JSONResponse(status_code=400, content={'error': 'tag_too_long'})
    if source not in SUPPORTED_SOURCES:
        return JSONResponse(status_code=400, content={'error': 'unsupported_source'})
    try:
        last_id = int(data.get('last_id'))
    except (TypeError, ValueError):
        return JSONResponse(status_code=400, content={'error': 'invalid_last_id'})
    if last_id < 0:
        return JSONResponse(status_code=400, content={'error': 'invalid_last_id'})

    await advance_watermark(tag, source, last_id)
    log.debug(
        '[SearchV2] advance',
        tag=tag[:80],
        source=source,
        last_id=last_id,
        user=user.get('username', ''),
    )
    return {'ok': True}
