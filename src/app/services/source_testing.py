"""Source ping-test business logic: step runners + per-source strategy table.

Экспорт: _FALLBACK_TAGS, _EXTRA_SOURCES, _SKIP_SOURCES, _SOURCE_CAPABILITIES,
_TEST_ORDER, _SOURCE_BASE_URLS, _SOURCE_PING_URLS, _VALID_TESTS,
_step_ping, _step_search, _step_search_joyreactor, _step_preview, _step_details,
_step_details_nhentai, _step_details_ehentai, _step_details_joyreactor,
_DETAILS_STRATEGIES

F-30: the `_step_details_{nhentai,ehentai,joyreactor}` if/elif chain is replaced
by the `_DETAILS_STRATEGIES` table — same fetchers, same result dicts.
"""

from sqlalchemy import text

from ..database import get_async_session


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
_TEST_ORDER = {'ping': 0, 'ping_mirror': 0, 'search': 1, 'preview': 2, 'details': 3}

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

_VALID_TESTS = {'ping', 'ping_mirror', 'search', 'preview', 'details'}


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
        async with get_async_session() as session:
            row = (await session.execute(
                text('SELECT name FROM tag_category_members WHERE source = :src ORDER BY RANDOM() LIMIT 1'),
                {'src': src_id},
            )).fetchone()
            if row:
                tag = row[0]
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
        await client.login()
    else:
        client = JoyReactorGraphQLNoLogin()

    result = await client.search(query=tag, page=1)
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
    strategy = _DETAILS_STRATEGIES.get(src_id)
    if strategy:
        return await strategy['fetch'](settings, search_cache)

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


async def _step_details_nhentai(settings: dict, search_cache: dict | None = None) -> dict:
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


async def _step_details_ehentai(settings: dict, search_cache: dict | None = None) -> dict:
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
        await client.login()
    else:
        client = JoyReactorGraphQLNoLogin()

    post_id = '7325783'  # fallback
    if search_cache and search_cache.get('results'):
        first = search_cache['results'][0]
        post_id = first.get('id', post_id)
    post = await client.get_post(post_id)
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


# F-30: strategy table replaces the `_step_details_{nhentai,ehentai,joyreactor}`
# if/elif chain. `count_field` documents which result key carries the count.
_DETAILS_STRATEGIES = {
    'nhentai': {'fetch': _step_details_nhentai, 'count_field': 'tags_count'},
    'ehentai': {'fetch': _step_details_ehentai, 'count_field': 'tags_count'},
    'joyreactor': {'fetch': _step_details_joyreactor, 'count_field': 'contents_count'},
}