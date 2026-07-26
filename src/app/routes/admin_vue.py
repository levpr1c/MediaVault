"""Admin Vue SPA routes: /admin-vue page + Ping Test SSE + Sources API.

Экспорт: admin_vue_router
"""

import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from .. import render_template
from ..auth import require_admin
from ..config import load_settings
from ..helpers import log_error

admin_vue_router = APIRouter()


# Fallback теги если БД пустая
_FALLBACK_TAGS = {
    'rule34': 'cat',
    'danbooru': 'cat',
    'nhentai': 'cat',
    'ehentai': 'cat',
    'joyreactor': 'cat',
    'realbooru': 'cat',
    'gelbooru': 'cat',
    'e621': 'cat',
}


# Дополнительные built-in источники (помимо _DEFAULT_BACKEND)
_EXTRA_SOURCES = ['realbooru', 'gelbooru', 'e621', 'joyreactor']

# Источники без реализации search в api_raw.py — пропускаются при пинге
_SKIP_SOURCES = {'ehentai', 'realbooru', 'gelbooru', 'e621'}

_SOURCE_CAPABILITIES = {
    'rule34': ['ping', 'search', 'preview'],
    'danbooru': ['ping', 'search', 'preview'],
    'nhentai': ['ping', 'search', 'preview', 'details'],
    'ehentai': ['ping', 'details'],
    'joyreactor': ['ping', 'search', 'preview', 'details'],
    'realbooru': ['ping'],
    'gelbooru': ['ping'],
    'e621': ['ping'],
}

# Enforce dependency order: preview/details require search results
_TEST_ORDER = {'ping': 0, 'search': 1, 'preview': 2, 'details': 3}

_SOURCE_BASE_URLS = {
    'rule34': 'https://api.rule34.xxx',
    'danbooru': 'https://danbooru.donmai.us',
    'nhentai': 'https://nhentai.net',
    'ehentai': 'https://e-hentai.org',
    'joyreactor': 'https://joyreactor.cc',
    'realbooru': 'https://realbooru.com',
    'gelbooru': 'https://gelbooru.com',
    'e621': 'https://e621.net',
}

_SOURCE_PING_URLS = {
    'danbooru': 'https://danbooru.donmai.us/posts.json?limit=1',
    'e621': 'https://e621.net/posts.json?limit=1',
}


@admin_vue_router.get('/admin-vue')
async def admin_vue_page(request: Request, user: dict = Depends(require_admin)):
    s = load_settings()
    return render_template(request, 'admin-vue.html', page='admin-vue', s=s)


@admin_vue_router.get('/admin-vue/{path:path}')
async def admin_vue_catch_all(request: Request, path: str, user: dict = Depends(require_admin)):
    """Catch-all для Vue Router HTML5 history mode."""
    s = load_settings()
    return render_template(request, 'admin-vue.html', page='admin-vue', s=s)


@admin_vue_router.get('/api/admin-vue/sources')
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
                    sources.append(
                        {
                            'id': name,
                            'name': info.get('display_name', name),
                            'type': 'plugin',
                            'capabilities': ['ping', 'search', 'preview', 'details'],
                            'mirror_url': mirror,
                        }
                    )

    return {'sources': sources}


@admin_vue_router.get('/api/admin-vue/ping-test')
async def api_admin_vue_ping_test(request: Request, user: dict = Depends(require_admin)):
    """SSE stream: ping each source with a random tag, measure latency + download speed."""

    async def _ping_stream():
        import time as _time

        import httpx

        from backends import _DEFAULT_BACKEND
        from backends import search_tags as backend_search_tags

        from ..config import load_settings

        settings = load_settings()

        # Build source list
        sources = []
        seen = set()
        for src_id in _DEFAULT_BACKEND:
            if src_id not in seen:
                seen.add(src_id)
                sources.append(src_id)
        for src_id in _EXTRA_SOURCES:
            if src_id not in seen:
                seen.add(src_id)
                sources.append(src_id)

        pm = getattr(request.app.state, 'plugin_manager', None)
        plugin_sources = []
        if pm:
            for info in pm.list_loaded():
                name = info.get('name', '')
                if name and name not in seen and 'search' in info.get('methods', []):
                    plugin_sources.append(name)

        all_sources = sources + plugin_sources
        sources_count = len(all_sources)

        def _sse(data: dict) -> str:
            return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'

        # Send started event
        yield _sse({'status': 'started', 'sources_count': sources_count})

        for src in all_sources:
            # Check client disconnect
            if await request.is_disconnected():
                break

            # Skip sources without search API
            if src in _SKIP_SOURCES:
                yield _sse(
                    {
                        'source': src,
                        'status': 'skipped',
                        'tag_used': '',
                        'api_latency_ms': None,
                        'download_time_ms': None,
                        'speed_kbps': None,
                        'error': None,
                    }
                )
                continue

            tag = _FALLBACK_TAGS.get(src, 'cat')

            # Send testing event
            yield _sse({'status': 'testing', 'source': src, 'tag': tag})

            # Try to get a random tag from DB
            try:
                from ..database import get_db

                db = get_db()
                row = db.execute(
                    'SELECT name FROM tag_category_members WHERE source = ? ORDER BY RANDOM() LIMIT 1', [src]
                ).fetchone()
                if row:
                    tag = row[0]
                db.close()
            except Exception:
                pass

            result = {
                'source': src,
                'tag_used': tag,
                'status': 'ok',
                'api_latency_ms': None,
                'download_time_ms': None,
                'speed_kbps': None,
                'error': None,
            }

            try:
                # 1. Search API request
                t0 = _time.monotonic()
                search_result = await backend_search_tags(src, tag, page=1, settings=settings)
                api_latency = (_time.monotonic() - t0) * 1000
                result['api_latency_ms'] = round(api_latency, 1)

                results_list = search_result.get('results', [])
                if results_list:
                    first = results_list[0]
                    preview_url = first.get('preview_url') or first.get('file_url') or first.get('thumbnail', '')

                    if preview_url:
                        # 2. Download preview
                        t1 = _time.monotonic()
                        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                            resp = await client.get(preview_url)
                            content = resp.content
                        download_time = (_time.monotonic() - t1) * 1000
                        result['download_time_ms'] = round(download_time, 1)
                        result['speed_kbps'] = round(len(content) / max(download_time, 1) * 1000, 1)
                else:
                    result['error'] = 'no results'
                    result['status'] = 'error'

            except Exception as e:
                result['status'] = 'error'
                result['error'] = str(e)[:200]
                log_error('ping-test: error pinging %s: %s', src, e)

            yield _sse(result)

        # Send complete event
        yield _sse({'status': 'complete', 'sources_count': sources_count})

    return StreamingResponse(
        _ping_stream(),
        media_type='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
        },
    )


_VALID_TESTS = {'ping', 'search', 'preview', 'details'}


@admin_vue_router.get('/api/admin-vue/source-test')
async def api_admin_vue_source_test(request: Request, user: dict = Depends(require_admin)):
    """Multi-step SSE: run selected tests against selected sources sequentially."""
    sources_param = (request.query_params.get('sources') or '').strip()
    tests_param = (request.query_params.get('tests') or '').strip()
    tag_param = (request.query_params.get('tag') or '').strip()

    if not sources_param or not tests_param:

        async def _error_stream():
            def _sse(data: dict) -> str:
                return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'

            yield _sse({'status': 'error', 'message': 'Missing required params: sources, tests'})
            yield _sse({'status': 'complete'})

        return StreamingResponse(
            _error_stream(),
            media_type='text/event-stream',
            headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
        )

    source_ids = [s.strip() for s in sources_param.split(',') if s.strip()]
    test_names = [t.strip() for t in tests_param.split(',') if t.strip() and t.strip() in _VALID_TESTS]

    if not test_names:

        async def _error_stream():
            def _sse(data: dict) -> str:
                return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'

            yield _sse({'status': 'error', 'message': 'No valid test names provided'})
            yield _sse({'status': 'complete'})

        return StreamingResponse(
            _error_stream(),
            media_type='text/event-stream',
            headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
        )

    return StreamingResponse(
        _source_test_stream(request, source_ids, test_names, tag_param),
        media_type='text/event-stream',
        headers={'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no'},
    )


async def _source_test_stream(request: Request, source_ids: list[str], test_names: list[str], custom_tag: str = ''):
    from backends import _DEFAULT_BACKEND

    from ..config import load_settings

    settings = load_settings()
    total_steps = len(test_names)

    def _sse(data: dict) -> str:
        return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'

    all_source_ids: list[str] = []
    seen: set[str] = set()
    for src_id in _DEFAULT_BACKEND:
        if src_id not in seen:
            seen.add(src_id)
            all_source_ids.append(src_id)
    for src_id in _EXTRA_SOURCES:
        if src_id not in seen:
            seen.add(src_id)
            all_source_ids.append(src_id)

    pm = getattr(request.app.state, 'plugin_manager', None)
    plugin_names: list[str] = []
    if pm:
        for info in pm.list_loaded():
            name = info.get('name', '')
            if name and name not in seen and 'search' in info.get('methods', []):
                plugin_names.append(name)

    # Collect ALL pingable URLs per plugin (base_url + mirror as separate entries)
    plugin_ping_entries: dict[str, list[tuple[str, str]]] = {}
    if pm:
        for info in pm.list_loaded():
            meta = info.get('metadata', {}) or {}
            pname = info.get('name', '')
            if pname and pname in plugin_names:
                entries: list[tuple[str, str]] = []
                base_url = (meta.get('base_url') or '').strip()
                mirror = (meta.get('mirror') or '').strip()
                if base_url:
                    entries.append((pname, base_url))
                if mirror:
                    entries.append((f'{pname}_mirror', mirror))
                if entries:
                    plugin_ping_entries[pname] = entries

    all_known = set(all_source_ids) | set(plugin_names)
    valid_sources = [s for s in source_ids if s in all_known]

    yield _sse({'status': 'started', 'sources_count': len(valid_sources), 'tests': test_names})

    _sse_sources_ok: dict[str, bool] = {}
    for src_id in valid_sources:
        if await request.is_disconnected():
            break

        src_caps = _SOURCE_CAPABILITIES.get(src_id, ['ping'])
        if src_id in plugin_names:
            src_caps = ['ping', 'search', 'preview', 'details']

        applicable_tests = sorted(
            (t for t in test_names if t in src_caps),
            key=lambda t: _TEST_ORDER.get(t, 99),
        )
        if not applicable_tests:
            yield _sse(
                {
                    'status': 'source_complete',
                    'source': src_id,
                    'ok': False,
                    'skipped': True,
                    'reason': 'No requested tests available',
                }
            )
            continue

        source_ok = True
        search_results_cache: dict = {}

        for step_idx, test_name in enumerate(applicable_tests):
            if await request.is_disconnected():
                break

            # Plugin ping emits per-URL events; skip generic testing event for it
            if not (test_name == 'ping' and src_id in plugin_ping_entries):
                yield _sse(
                    {
                        'status': 'testing',
                        'source': src_id,
                        'step': test_name,
                        'step_index': step_idx,
                        'total_steps': total_steps,
                    }
                )

            try:
                if test_name == 'ping' and src_id in plugin_ping_entries:
                    for entry_name, entry_url in plugin_ping_entries[src_id]:
                        yield _sse({
                            'status': 'testing',
                            'source': entry_name,
                            'name': entry_name,
                            'url': entry_url,
                            'step': 'ping',
                        })
                        entry_result = await _step_ping(src_id, custom_url=entry_url)
                        if not entry_result.get('ok', False):
                            source_ok = False
                        yield _sse({
                            'status': 'step_result',
                            'source': entry_name,
                            'name': entry_name,
                            'url': entry_url,
                            'step': 'ping',
                            'ok': entry_result.get('ok', False),
                            **{k: v for k, v in entry_result.items() if k != 'ok'},
                        })
                    result = {'ok': source_ok}
                elif test_name == 'ping':
                    result = await _step_ping(src_id, custom_url='')
                elif test_name == 'search':
                    result, search_results_cache = await _step_search(src_id, settings, plugin_names=plugin_names, plugin_manager=pm, custom_tag=custom_tag)
                elif test_name == 'preview':
                    result = await _step_preview(src_id, settings, search_results_cache)
                elif test_name == 'details':
                    result = await _step_details(src_id, settings, search_results_cache,
                                                 plugin_names=plugin_names, plugin_manager=pm)
                else:
                    result = {'ok': False, 'error': f'Unknown test: {test_name}'}
            except Exception as e:
                result = {'ok': False, 'error': str(e)[:200]}
                log_error('source-test: %s/%s error: %s', src_id, test_name, e)

            if not result.get('ok', False):
                source_ok = False

            # Plugin ping events already emitted per-URL above; skip generic step_result
            if not (test_name == 'ping' and src_id in plugin_ping_entries):
                yield _sse(
                    {
                        'status': 'step_result',
                        'source': src_id,
                        'step': test_name,
                        'ok': result.get('ok', False),
                        **{k: v for k, v in result.items() if k != 'ok'},
                    }
                )

        _sse_sources_ok[src_id] = source_ok
        yield _sse({'status': 'source_complete', 'source': src_id, 'ok': source_ok})

    reachable = sum(1 for s in valid_sources if _sse_sources_ok.get(s, False))
    yield _sse({'status': 'complete', 'total': len(valid_sources), 'reachable': reachable})


async def _step_ping(src_id: str, custom_url: str = '') -> dict:
    import time as _time

    import httpx

    base_url = custom_url or _SOURCE_PING_URLS.get(src_id) or _SOURCE_BASE_URLS.get(src_id)
    if not base_url:
        return {'ok': False, 'error': f'No base URL for {src_id}'}

    t0 = _time.monotonic()
    async with httpx.AsyncClient(
        timeout=10.0,
        follow_redirects=True,
        headers={'User-Agent': 'MediaVault/1.0 (by levpr1c)'},
    ) as client:
        resp = await client.get(base_url)
    latency = (_time.monotonic() - t0) * 1000
    return {
        'ok': 200 <= resp.status_code < 400,
        'latency_ms': round(latency, 1),
        'status_code': resp.status_code,
    }


async def _step_search(src_id: str, settings: dict, plugin_names: list[str] | None = None, plugin_manager=None, custom_tag: str = '') -> tuple[dict, dict]:
    import time as _time

    if src_id == 'joyreactor':
        return await _step_search_joyreactor(settings, custom_tag)

    # Plugin search — call plugin.search() directly
    if plugin_names and src_id in plugin_names and plugin_manager:
        plugin = plugin_manager.get_plugin(src_id)
        if plugin and hasattr(plugin, 'search'):
            tag = custom_tag or _FALLBACK_TAGS.get(src_id, 'cat')
            t0 = _time.monotonic()
            try:
                result = plugin.search(tag, page=1)
                latency = (_time.monotonic() - t0) * 1000
                results_list = result.get('results', [])
                return (
                    {
                        'ok': True,
                        'latency_ms': round(latency, 1),
                        'result_count': len(results_list),
                        'total': result.get('total', 0),
                        'tag_used': tag,
                    },
                    {'tag': tag, 'results': results_list, 'total': result.get('total', 0)},
                )
            except Exception as e:
                latency = (_time.monotonic() - t0) * 1000
                return (
                    {'ok': False, 'error': str(e)[:200], 'latency_ms': round(latency, 1)},
                    {'tag': tag, 'results': [], 'total': 0},
                )

    from backends import search_tags as backend_search_tags

    tag = custom_tag or _FALLBACK_TAGS.get(src_id, 'cat')
    try:
        from ..database import get_db

        db = get_db()
        row = db.execute(
            'SELECT name FROM tag_category_members WHERE source = ? ORDER BY RANDOM() LIMIT 1',
            [src_id],
        ).fetchone()
        if row:
            tag = row[0]
        db.close()
    except Exception:
        pass

    t0 = _time.monotonic()
    search_result = await backend_search_tags(src_id, tag, page=1, settings=settings)
    latency = (_time.monotonic() - t0) * 1000
    results_list = search_result.get('results', [])
    return (
        {
            'ok': True,
            'latency_ms': round(latency, 1),
            'result_count': len(results_list),
            'total': search_result.get('total', 0),
            'tag_used': tag,
        },
        {'tag': tag, 'results': results_list, 'total': search_result.get('total', 0)},
    )


async def _step_search_joyreactor(settings: dict, custom_tag: str = '') -> tuple[dict, dict]:
    import time as _time

    from backends.joyreactor.client import GraphQLClient
    from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin

    tag = custom_tag or _FALLBACK_TAGS.get('joyreactor', 'cat')
    credentials = settings.get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')

    t0 = _time.monotonic()
    if username and password:
        client = GraphQLClient(username=username, password=password)
        client.login()
    else:
        client = JoyReactorGraphQLNoLogin()

    result = client.search(query=tag, page=1)
    posts = []
    for p in result.results:
        preview_url = p.preview_url or ''
        file_url = p.file_url or ''
        if (not preview_url or not file_url) and p.file_previews:
            first = p.file_previews[0]
            if not preview_url:
                preview_url = first.get('preview_url', '')
            if not file_url:
                file_url = first.get('url', '')
        posts.append(
            {
                'id': str(p.numeric_id),
                'preview_url': preview_url,
                'file_url': file_url,
                'source': 'joyreactor',
            }
        )

    latency = (_time.monotonic() - t0) * 1000
    return (
        {
            'ok': True,
            'latency_ms': round(latency, 1),
            'result_count': len(posts),
            'total': result.total,
            'tag_used': tag,
        },
        {'tag': tag, 'results': posts, 'total': result.total},
    )


async def _step_preview(src_id: str, settings: dict, cache: dict) -> dict:
    import time as _time

    results_list = cache.get('results', [])
    if not results_list:
        return {'ok': False, 'error': 'No search results available'}

    first = results_list[0]
    preview_url = first.get('preview_url') or first.get('file_url', '')
    if not preview_url:
        return {'ok': False, 'error': 'No preview URL in results'}

    t0 = _time.monotonic()
    import httpx

    async with httpx.AsyncClient(
        timeout=10.0,
        follow_redirects=True,
        headers={'User-Agent': 'MediaVault/1.0 (by levpr1c)'},
    ) as client:
        resp = await client.get(preview_url)
        content = resp.content
    download_time = (_time.monotonic() - t0) * 1000
    return {
        'ok': resp.status_code == 200,
        'latency_ms': round(download_time, 1),
        'size_bytes': len(content),
        'speed_kbps': round(len(content) / max(download_time, 1) * 1000, 1),
        'status_code': resp.status_code,
    }


async def _step_details(src_id: str, settings: dict, search_cache: dict | None = None,
                        plugin_names: list[str] | None = None, plugin_manager=None) -> dict:
    if src_id == 'nhentai':
        return await _step_details_nhentai(settings)
    elif src_id == 'ehentai':
        return await _step_details_ehentai(settings)
    elif src_id == 'joyreactor':
        return await _step_details_joyreactor(settings, search_cache)

    # Plugin details — call plugin.get_details() directly
    if plugin_names and src_id in plugin_names and plugin_manager:
        plugin = plugin_manager.get_plugin(src_id)
        if plugin and hasattr(plugin, 'get_details'):
            url = ''
            if search_cache and search_cache.get('results'):
                first = search_cache['results'][0]
                url = first.get('url', '')
            if not url:
                return {'ok': False, 'error': 'No URL for details'}
            import time as _time
            t0 = _time.monotonic()
            try:
                result = plugin.get_details(url)
                latency = (_time.monotonic() - t0) * 1000
                details = result.get('details', {})
                has_tags = bool(details.get('tags'))
                return {
                    'ok': has_tags,
                    'latency_ms': round(latency, 1),
                    'tags_count': len(details.get('tags', [])),
                }
            except Exception as e:
                latency = (_time.monotonic() - t0) * 1000
                return {'ok': False, 'error': str(e)[:200], 'latency_ms': round(latency, 1)}

    return {'ok': False, 'error': f'Details not supported for {src_id}'}


async def _step_details_nhentai(settings: dict) -> dict:
    import time as _time

    from backends import _DEFAULT_BACKEND, get_backend

    backend = get_backend(_DEFAULT_BACKEND.get('nhentai', 'api_raw'))
    if not backend or not hasattr(backend, '_fetch_nhentai'):
        return {'ok': False, 'error': 'NHentai backend not available'}

    t0 = _time.monotonic()
    meta = await backend._fetch_nhentai('1', settings)
    latency = (_time.monotonic() - t0) * 1000

    has_tags = bool(meta.get('tags'))
    return {
        'ok': has_tags,
        'latency_ms': round(latency, 1),
        'tags_count': len(meta.get('tags', [])),
    }


async def _step_details_ehentai(settings: dict) -> dict:
    import time as _time

    from backends import _DEFAULT_BACKEND, get_backend

    backend = get_backend(_DEFAULT_BACKEND.get('ehentai', 'api_raw'))
    if not backend or not hasattr(backend, '_fetch_ehentai'):
        return {'ok': False, 'error': 'EHentai backend not available'}

    t0 = _time.monotonic()
    meta = await backend._fetch_ehentai('2979254:4591e79b2c', settings)
    latency = (_time.monotonic() - t0) * 1000

    has_tags = bool(meta.get('tags'))
    return {
        'ok': has_tags,
        'latency_ms': round(latency, 1),
        'tags_count': len(meta.get('tags', [])),
    }


async def _step_details_joyreactor(settings: dict, search_cache: dict | None = None) -> dict:
    import time as _time

    from backends.joyreactor.client import GraphQLClient
    from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin

    credentials = settings.get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')

    t0 = _time.monotonic()
    if username and password:
        client = GraphQLClient(username=username, password=password)
        client.login()
    else:
        client = JoyReactorGraphQLNoLogin()

    post_id = '7325783'  # fallback
    if search_cache and search_cache.get('results'):
        first = search_cache['results'][0]
        post_id = first.get('id', post_id)
    post = client.get_post(post_id)
    latency = (_time.monotonic() - t0) * 1000

    if post is None:
        return {'ok': False, 'latency_ms': round(latency, 1), 'error': 'Post not found'}

    has_contents = bool(post.contents)
    return {
        'ok': has_contents,
        'latency_ms': round(latency, 1),
        'contents_count': len(post.contents),
        'post_id': post.post.numeric_id,
    }
