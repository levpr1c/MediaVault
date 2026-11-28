"""Admin Vue SPA routes: /admin page + Sources API + Source Test SSE.

Экспорт: admin_vue_router

Business logic lives in services/source_testing.py (step runners + strategy
table) and services/source_testing_streams.py (SSE generators). This module
re-exports _SOURCE_BASE_URLS/_SOURCE_PING_URLS for tasks/metrics_snapshot.py.
"""

import secrets
import time

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import text

from .. import render_template
from ..auth import require_admin
from ..config import load_settings
from ..database import get_async_session
from ..static_cache import app_extra_css
from ..schemas import SourcesResponse
from ..services.source_testing import (
    _EXTRA_SOURCES,
    _SOURCE_BASE_URLS,
    _SOURCE_CAPABILITIES,
    _SOURCE_PING_URLS,
    _VALID_TESTS,
)
from ..services.source_testing_streams import source_test_stream

__all__ = ['admin_vue_router', '_SOURCE_BASE_URLS', '_SOURCE_PING_URLS']

admin_vue_router = APIRouter()


# ── POST-start + GET-observe split for the source-test SSE ────────────────
#
# The stream probes remote sites (ping / search / preview / details), so a bare
# GET that starts it is reachable by a cross-site top-level navigation — the
# session cookie rides it, and the global CSRF gate deliberately leaves safe
# methods alone. ``EventSource`` cannot POST, so the run is started by
# ``POST /api/admin-vue/source-test/start`` (under ``/api/``, hence covered by
# the signed double-submit CSRF check) which mints a one-time token bound to the
# requesting user and to the selected sources/tests. The GET refuses anything
# but that token, and the token is consumed on first connect. TTL is 60 s: the
# client opens the EventSource in the same tick the POST resolves.
SOURCE_TEST_TOKEN_TTL = 60
_source_test_tokens: dict[str, tuple[float, int | None, list[str], list[str], str]] = {}


def _mint_source_test_token(
    owner: int | None,
    source_ids: list[str],
    test_names: list[str],
    tag: str,
) -> str:
    now = time.time()
    for stale in [t for t, entry in _source_test_tokens.items() if entry[0] <= now]:
        _source_test_tokens.pop(stale, None)
    token = secrets.token_urlsafe(32)
    _source_test_tokens[token] = (
        now + SOURCE_TEST_TOKEN_TTL,
        owner,
        list(source_ids),
        list(test_names),
        tag,
    )
    return token


def _consume_source_test_token(token: str, owner: int | None) -> tuple[list[str], list[str], str] | None:
    """Pop the token and return its bound run, or None when invalid/expired/foreign."""
    entry = _source_test_tokens.get(token) if token else None
    if entry is None:
        return None
    expires, minted_for, source_ids, test_names, tag = entry
    if expires <= time.time():
        _source_test_tokens.pop(token, None)
        return None
    if minted_for != owner:
        return None
    _source_test_tokens.pop(token, None)
    return source_ids, test_names, tag


@admin_vue_router.get('/admin')
async def admin_vue_page(request: Request, user: dict = Depends(require_admin)):
    s = load_settings()
    return render_template(request, 'admin.html', page='admin', s=s,
                           self_id=await _current_user_id(request),
                           extra_css=app_extra_css('admin'))


@admin_vue_router.get('/admin/{path:path}')
async def admin_vue_catch_all(request: Request, path: str, user: dict = Depends(require_admin)):
    """Catch-all для Vue Router HTML5 history mode."""
    s = load_settings()
    return render_template(request, 'admin.html', page='admin', s=s,
                           self_id=await _current_user_id(request),
                           extra_css=app_extra_css('admin'))


async def _current_user_id(request: Request) -> int:
    """Id текущего админа для self-badge «(вы)» в UsersView (как в legacy admin.py)."""
    async with get_async_session() as session:
        row = (await session.execute(
            text('SELECT id FROM users WHERE id = :uid'),
            {'uid': request.session.get('user_id', 0)})).fetchone()
    return row[0] if row else 0


@admin_vue_router.get('/api/admin-vue/sources', response_model=SourcesResponse)
async def api_admin_vue_sources(request: Request, user: dict = Depends(require_admin)):
    """Return list of available built-in sources."""
    from backends import _DEFAULT_BACKEND

    sources = []
    seen = set()

    # Built-in from _DEFAULT_BACKEND
    for src_id in _DEFAULT_BACKEND:
        if src_id not in seen:
            seen.add(src_id)
            caps = _SOURCE_CAPABILITIES.get(src_id, ['ping'])
            sources.append({'id': src_id, 'name': src_id.capitalize(), 'type': 'builtin', 'capabilities': caps})

    # Extra sources
    for src_id in _EXTRA_SOURCES:
        if src_id not in seen:
            seen.add(src_id)
            caps = _SOURCE_CAPABILITIES.get(src_id, ['ping'])
            sources.append({'id': src_id, 'name': src_id.capitalize(), 'type': 'builtin', 'capabilities': caps})

    return {'sources': sources}


@admin_vue_router.post('/api/admin-vue/source-test/start')
async def api_admin_vue_source_test_start(request: Request, user: dict = Depends(require_admin)):
    """Validate the selection and mint the one-time token the SSE GET requires.

    No network work happens here: this request only records what the caller is
    allowed to stream, so it costs nothing to make it a CSRF-covered POST.
    """
    try:
        body = await request.json()
    except ValueError:
        return JSONResponse(status_code=400, content={'error': 'invalid_body'})
    if not isinstance(body, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_body'})

    raw_sources = body.get('sources')
    raw_tests = body.get('tests')
    if not isinstance(raw_sources, list) or not isinstance(raw_tests, list):
        return JSONResponse(status_code=400, content={'error': 'missing_params'})

    source_ids = [str(s).strip() for s in raw_sources if str(s).strip()]
    test_names = [str(t).strip() for t in raw_tests if str(t).strip() in _VALID_TESTS]
    if not source_ids or not test_names:
        return JSONResponse(status_code=400, content={'error': 'no_valid_selection'})

    tag_param = str(body.get('tag') or '').strip()
    token = _mint_source_test_token(request.session.get('user_id'), source_ids, test_names, tag_param)
    return {'ok': True, 'token': token, 'expires_in': SOURCE_TEST_TOKEN_TTL}


@admin_vue_router.get('/api/admin-vue/source-test')
async def api_admin_vue_source_test(
    request: Request,
    token: str = '',
    user: dict = Depends(require_admin),
):
    """Multi-step SSE: run the tests selected by ``.../start`` sequentially.

    The run is bound to the token minted by the POST, so a cross-site GET (the
    session cookie rides a top-level navigation, and ``EventSource`` can only
    GET) starts nothing: without a live, single-use, user-bound token this is a
    403 and no outbound probe is made.
    """
    bound = _consume_source_test_token(token, request.session.get('user_id'))
    if bound is None:
        return JSONResponse(status_code=403, content={'error': 'invalid_token'})
    source_ids, test_names, tag_param = bound

    return StreamingResponse(
        source_test_stream(request, source_ids, test_names, tag_param),
        media_type='text/event-stream',
        headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
    )
