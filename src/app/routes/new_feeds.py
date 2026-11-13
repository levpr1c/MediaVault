"""«Что нового» — список лент, стена смешанных тегов и мутация закладок.

Четыре эндпоинта:

* ``GET  /api/new/feeds`` — сохранённое: ручные первыми, затем артисты по
  количеству локальных файлов, с границей новизны у каждой записи.
* ``POST /api/new/feeds`` — ``{tag, kind, action: add|remove|up|down}``.
* ``GET  /api/new/feed/{tag}`` — посты одного тега, слитые по источникам и
  отсортированные по дате публикации. Граница берётся из того же расчёта, что
  и в списке (``services/artist_feeds.py``), а сеть живёт в
  ``services/artist_feed_posts.py``.
* ``GET  /api/new/wall`` — ОДНА стена смешанных тегов: выбранные теги
  (артист / копирайт / персонаж) смешиваются (OR), у каждого своя граница, и
  тег без датированного локального файла не запрашивается вовсе.

Гейты намеренно разные. Чтение — ``require_permission('search')``: это та же
страница «Что нового», что и у ``/mediavault/new`` (``routes/pages.py:222``), и
открывать её ролью ниже было бы рассогласованием с самой страницей. Мутация —
``require_admin``: сохранённые закладки — общая настройка инсталляции, её правит
админка, а не читатель.
"""

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..auth import require_admin
from ..logging_setup import get_logger
from ..services import artist_feed_posts as feed_net
from ..services.artist_feeds import (
    FEED_ACTIONS,
    FEED_KINDS,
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


@new_feeds_router.get('/api/new/wall', response_model=dict)
async def api_new_wall(request: Request,
                       user: dict = Depends(require_permission('search'))):
    """The mixed wall: several tags whose new posts MIX (OR), each with its own boundary.

    ``tags`` is a comma-separated list in the order the reader selected them
    (artist / copyright / character — the wall does not care which); at most
    ``MAX_WALL_TAGS`` of them. A tag with no dated local file is reported with
    ``boundary.source='none'`` and contributes nothing: the wall has no
    source-side fallback (owner's call).

    ``sources`` applies to every tag, ``limit`` is the page size and ``cursor``
    is the opaque ``next_cursor`` of the previous page. Every tag/source pair
    continues where it stopped, so the request count per page is
    ``active_tags × sources`` — see ``services/artist_feed_posts.wall_posts``.
    """
    raw_tags = (request.query_params.get('tags') or '').split(',')
    tags: list[str] = []
    for raw in raw_tags:
        tag = normalize_tag(raw)
        if tag and tag not in tags:
            tags.append(tag)
    if not tags:
        return JSONResponse(status_code=400, content={'error': 'tags_required'})
    if any(len(tag) > MAX_TAG_LENGTH for tag in tags):
        return JSONResponse(status_code=400, content={'error': 'tag_too_long'})
    if len(tags) > feed_net.MAX_WALL_TAGS:
        return JSONResponse(status_code=400, content={'error': 'too_many_tags'})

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
        '[ArtistWall] request',
        tags=len(tags), sources=sources, limit=limit, cursor=bool(cursor),
        user=user.get('username', ''),
    )
    try:
        return await feed_net.wall_posts(tags, sources, limit=limit, cursor=cursor)
    except ValueError as exc:
        # Only the cursor decoder and the tag validation raise ValueError here;
        # the slugs are already snake_case, so they travel unchanged.
        return JSONResponse(status_code=400, content={'error': str(exc) or 'invalid_cursor'})


@new_feeds_router.post('/api/new/feeds', response_model=dict)
async def api_new_feeds_mutate(request: Request, admin_user: dict = Depends(require_admin)):
    """Add/remove/reorder one manual feed row, then return the fresh list.

    ``kind`` (``artist`` / ``copyright`` / ``character``, default ``artist``) is
    stored on the row; a repeated ``add`` does not rewrite it.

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
    raw_kind = data.get('kind')
    if raw_kind in (None, ''):
        kind = 'artist'
    else:
        kind = str(raw_kind).strip().lower()
        if kind not in FEED_KINDS:
            # A NEW row must not silently become an artist because the client
            # sent `copyrightt`; only OLD rows are normalised on read.
            return JSONResponse(status_code=400, content={'error': 'invalid_kind'})
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'tag_required'})
    if len(tag) > MAX_TAG_LENGTH:
        return JSONResponse(status_code=400, content={'error': 'tag_too_long'})
    if action not in FEED_ACTIONS:
        return JSONResponse(status_code=400, content={'error': 'invalid_action'})

    if not await mutate_feed(tag, action, kind):
        # remove/up/down по артисту, которого нет среди ручных строк: он либо
        # показан только вычислением, либо не артист вовсе.
        return JSONResponse(status_code=404, content={'error': 'not_pinned'})

    log.info('[ArtistFeeds] mutate', tag=tag[:80], action=action, kind=kind,
             user=admin_user.get('username', ''))
    return {'ok': True, 'action': action, 'tag': tag, **(await list_feeds())}
