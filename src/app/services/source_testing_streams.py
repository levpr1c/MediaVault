"""SSE stream generators for the Admin Panel source ping-test.

Экспорт: ping_stream, source_test_stream

Generators run at request time (not import time), so backends/config imports
stay lazy inside them — same as the original route-local coroutines.
"""

import asyncio
import json

from sqlalchemy import text

from ..config import proxy_client_kwargs
from ..database import get_async_session
from ..helpers import log_error
from .source_testing import (
    _EXTRA_SOURCES,
    _FALLBACK_TAGS,
    _SKIP_SOURCES,
    _SOURCE_CAPABILITIES,
    _SOURCE_PING_URLS,
    _TEST_ORDER,
    _step_details,
    _step_ping,
    _step_preview,
    _step_search,
)


def _sse(data: dict) -> str:
    return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'


async def ping_stream(request):
    """SSE stream: ping each source with a random tag, measure latency + download speed."""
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
            async with get_async_session() as session:
                row = (await session.execute(
                    text('SELECT name FROM tag_category_members WHERE source = :src ORDER BY RANDOM() LIMIT 1'),
                    {'src': src},
                )).fetchone()
                if row:
                    tag = row[0]
        except asyncio.CancelledError:
            raise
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
                    async with httpx.AsyncClient(timeout=10.0, follow_redirects=True, **proxy_client_kwargs(settings)) as client:
                        resp = await client.get(preview_url)
                        content = resp.content
                    download_time = (_time.monotonic() - t1) * 1000
                    result['download_time_ms'] = round(download_time, 1)
                    result['speed_kbps'] = round(len(content) / max(download_time, 1) * 1000, 1)
            else:
                result['error'] = 'no results'
                result['status'] = 'error'

        except asyncio.CancelledError:
            raise
        except Exception as e:
            result['status'] = 'error'
            result['error'] = str(e)[:200]
            log_error('ping-test: error pinging %s: %s', src, e)

        yield _sse(result)

    # Send complete event
    yield _sse({'status': 'complete', 'sources_count': sources_count})


async def source_test_stream(request, source_ids: list[str], test_names: list[str], custom_tag: str = ''):
    from backends import _DEFAULT_BACKEND

    from ..config import load_settings

    settings = load_settings()
    total_steps = len(test_names)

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
    plugin_mirror_urls: dict[str, str] = {}
    if pm:
        for info in pm.list_loaded():
            name = info.get('name', '')
            if name and name not in seen and 'search' in info.get('methods', []):
                plugin_names.append(name)
                meta = info.get('metadata', {}) or {}
                mirror = (meta.get('mirror') or '').strip()
                if mirror:
                    plugin_mirror_urls[name] = mirror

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
            if src_id in plugin_mirror_urls:
                src_caps.append('ping_mirror')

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
                if test_name == 'ping':
                    result = await _step_ping(src_id, custom_url='')
                elif test_name == 'ping_mirror':
                    mirror_url = plugin_mirror_urls.get(src_id, '')
                    result = await _step_ping(src_id, custom_url=mirror_url)
                elif test_name == 'search':
                    result, search_results_cache = await _step_search(src_id, settings, plugin_names=plugin_names, plugin_manager=pm, custom_tag=custom_tag)
                elif test_name == 'preview':
                    result = await _step_preview(src_id, settings, search_results_cache)
                elif test_name == 'details':
                    result = await _step_details(src_id, settings, search_results_cache,
                                                 plugin_names=plugin_names, plugin_manager=pm)
                else:
                    result = {'ok': False, 'error': f'Unknown test: {test_name}'}
            except asyncio.CancelledError:
                raise
            except Exception as e:
                result = {'ok': False, 'error': str(e)[:200]}
                log_error('source-test: %s/%s error: %s', src_id, test_name, e)

            if not result.get('ok', False):
                source_ok = False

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