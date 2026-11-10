"""Artist feeds «Что нового» — список лент, по одной на артиста.

Три эндпоинта: список лент, его мутация и СЕТЕВАЯ страница одной ленты.

* ``GET  /api/new/feeds`` — список лент: ручные первыми, затем артисты по
  количеству локальных файлов, с границей новизны у каждой.
* ``POST /api/new/feeds`` — ``{tag, action: add|remove|up|down}``.
* ``GET  /api/new/feed/{tag}`` — посты одного артиста, слитые по источникам и
  отсортированные по дате публикации. Граница берётся из того же расчёта, что
  и в списке (``services/artist_feeds.py``), а сеть живёт в
  ``services/artist_feed_posts.py``.

Гейты намеренно разные. Чтение — ``require_permission('search')``: это та же
страница «Что нового», что и у ``/mediavault/new`` (``routes/pages.py:222``), и
открывать её ролью ниже было бы рассогласованием с самой страницей. Мутация —
``require_admin``: список лент — общая настройка инсталляции, её правит админка,
а не читатель.
"""

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..auth import require_admin
from ..logging_setup import get_logger
from ..services import artist_feed_posts as feed_net
from ..services.artist_feeds import (
    FEED_ACTIONS,
    MAX_TAG_LENGTH,
    list_feeds,
    mutate_feed,
    normalize_tag,
)
from ..services.search_v2 import normalize_source_ids
from .admin import require_permission

log = get_logger(__name__)

new_feeds_router = APIRouter()


@new_feeds_router.get('/api/new/feeds', response_model=dict)
async def api_new_feeds(user: dict = Depends(require_permission('search'))):
    """The feed list: manual rows first, then artists by local file count."""
    log.debug('[ArtistFeeds] get', user=user.get('username', ''))
    return await list_feeds()


@new_feeds_router.get('/api/new/feed/{tag}', response_model=dict)
async def api_new_feed(tag: str, request: Request,
                       user: dict = Depends(require_permission('search'))):
    """One artist's newest posts, merged across sources, newest first.

    ``sources`` defaults to ``danbooru,rule34``; ``limit`` is clamped to
    ``[1, 100]`` (a page, not a wall). ``cursor`` is the opaque
    ``next_cursor`` of the previous page and is never interpreted here.

    A source that fails contributes ``{ok: false, reason}`` and an empty list
    while the others still render — the request itself does not fail.
    """
    tag = normalize_tag(tag)
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'tag_required'})
    if len(tag) > MAX_TAG_LENGTH:
        return JSONResponse(status_code=400, content={'error': 'tag_too_long'})

    default_sources = list(feed_net.DEFAULT_SOURCES)
    raw_sources = request.query_params.get('sources') or ','.join(default_sources)
    sources = normalize_source_ids(raw_sources) or default_sources
    try:
        limit = int(request.query_params.get('limit', '') or feed_net.DEFAULT_LIMIT)
    except (TypeError, ValueError):
        limit = feed_net.DEFAULT_LIMIT
    limit = max(1, min(limit, feed_net.MAX_LIMIT))
    cursor = (request.query_params.get('cursor') or '').strip() or None

    log.debug(
        '[ArtistFeed] request',
        tag=tag[:80], sources=sources, limit=limit, cursor=bool(cursor),
        user=user.get('username', ''),
    )
    try:
        return await feed_net.feed_posts(tag, sources, limit=limit, cursor=cursor)
    except ValueError:
        # Only decode_cursor raises here; tag validation happened above.
        return JSONResponse(status_code=400, content={'error': 'invalid_cursor'})


@new_feeds_router.post('/api/new/feeds', response_model=dict)
async def api_new_feeds_mutate(request: Request, admin_user: dict = Depends(require_admin)):
    """Add/remove/reorder one manual feed row, then return the fresh list.

    CSRF is handled by the signed double-submit middleware (``app/csrf.py``):
    a mutating ``/api/`` POST needs ``X-CSRF-Token`` mirroring the ``csrf``
    cookie, and this endpoint needs no extra hook for it.
    """
    try:
        data = await request.json()
    except Exception:
        # Битый JSON — 400, а не 500 через ServerErrorMiddleware (конвенция
        # `routes/admin._json_object`).
        return JSONResponse(status_code=400, content={'error': 'invalid_json'})
    if not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_data'})

    tag = normalize_tag(data.get('tag'))
    action = str(data.get('action') or 'add').strip().lower()
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'tag_required'})
    if len(tag) > MAX_TAG_LENGTH:
        return JSONResponse(status_code=400, content={'error': 'tag_too_long'})
    if action not in FEED_ACTIONS:
        return JSONResponse(status_code=400, content={'error': 'invalid_action'})

    if not await mutate_feed(tag, action):
        # remove/up/down по артисту, которого нет среди ручных строк: он либо
        # показан только вычислением, либо не артист вовсе.
        return JSONResponse(status_code=404, content={'error': 'not_pinned'})

    log.info('[ArtistFeeds] mutate', tag=tag[:80], action=action,
             user=admin_user.get('username', ''))
    return {'ok': True, 'action': action, 'tag': tag, **(await list_feeds())}
