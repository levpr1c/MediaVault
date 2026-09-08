"""Admin Vue SPA routes: /admin page + Ping Test SSE + Sources API.

Экспорт: admin_vue_router

Business logic lives in services/source_testing.py (step runners + strategy
table) and services/source_testing_streams.py (SSE generators). This module
re-exports _SOURCE_BASE_URLS/_SOURCE_PING_URLS for tasks/metrics_snapshot.py.
"""

import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import text

from .. import render_template
from ..auth import require_admin
from ..config import load_settings
from ..database import get_async_session
from ..schemas import SourcesResponse
from ..services.source_testing import (
    _EXTRA_SOURCES,
    _SOURCE_BASE_URLS,
    _SOURCE_CAPABILITIES,
    _SOURCE_PING_URLS,
    _VALID_TESTS,
)
from ..services.source_testing_streams import ping_stream, source_test_stream

__all__ = ['admin_vue_router', '_SOURCE_BASE_URLS', '_SOURCE_PING_URLS']

admin_vue_router = APIRouter()


def _sse(data: dict) -> str:
    return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'


async def _error_stream(message: str):
    yield _sse({'status': 'error', 'message': message})
    yield _sse({'status': 'complete'})


@admin_vue_router.get('/admin')
async def admin_vue_page(request: Request, user: dict = Depends(require_admin)):
    s = load_settings()
    return render_template(request, 'admin.html', page='admin', s=s,
                           self_id=await _current_user_id(request))


@admin_vue_router.get('/admin/{path:path}')
async def admin_vue_catch_all(request: Request, path: str, user: dict = Depends(require_admin)):
    """Catch-all для Vue Router HTML5 history mode."""
    s = load_settings()
    return render_template(request, 'admin.html', page='admin', s=s,
                           self_id=await _current_user_id(request))


async def _current_user_id(request: Request) -> int:
    """Id текущего админа для self-badge «(вы)» в UsersView (как в legacy admin.py)."""
    async with get_async_session() as session:
        row = (await session.execute(
            text('SELECT id FROM users WHERE id = :uid'),
            {'uid': request.session.get('user_id', 0)})).fetchone()
    return row[0] if row else 0


@admin_vue_router.get('/api/admin-vue/sources', response_model=SourcesResponse)
async def api_admin_vue_sources(request: Request, user: dict = Depends(require_admin)):
    """Return list of available sources (built-in + plugins)."""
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

    # Plugins with search method
    pm = getattr(request.app.state, 'plugin_manager', None)
    if pm:
        for info in pm.list_loaded():
            name = info.get('name', '')
            if name and name not in seen:
                methods = info.get('methods', [])
                if 'search' in methods:
                    seen.add(name)
                    mirror = (info.get('metadata', {}) or {}).get('mirror', '') or ''
                    caps = ['ping', 'search', 'preview', 'details']
                    if mirror:
                        caps.append('ping_mirror')
                    sources.append(
                        {
                            'id': name,
                            'name': info.get('display_name', name),
                            'type': 'plugin',
                            'capabilities': caps,
                            'mirror_url': mirror,
                        }
                    )

    return {'sources': sources}


@admin_vue_router.get('/api/admin-vue/ping-test')
async def api_admin_vue_ping_test(request: Request, user: dict = Depends(require_admin)):
    """SSE stream: ping each source with a random tag, measure latency + download speed."""
    return StreamingResponse(
        ping_stream(request),
        media_type='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
        },
    )


@admin_vue_router.get('/api/admin-vue/source-test')
async def api_admin_vue_source_test(request: Request, user: dict = Depends(require_admin)):
    """Multi-step SSE: run selected tests against selected sources sequentially."""
    sources_param = (request.query_params.get('sources') or '').strip()
    tests_param = (request.query_params.get('tests') or '').strip()
    tag_param = (request.query_params.get('tag') or '').strip()

    if not sources_param or not tests_param:
        return StreamingResponse(
            _error_stream('Missing required params: sources, tests'),
            media_type='text/event-stream',
            headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
        )

    source_ids = [s.strip() for s in sources_param.split(',') if s.strip()]
    test_names = [t.strip() for t in tests_param.split(',') if t.strip() and t.strip() in _VALID_TESTS]

    if not test_names:
        return StreamingResponse(
            _error_stream('No valid test names provided'),
            media_type='text/event-stream',
            headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
        )

    return StreamingResponse(
        source_test_stream(request, source_ids, test_names, tag_param),
        media_type='text/event-stream',
        headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
    )