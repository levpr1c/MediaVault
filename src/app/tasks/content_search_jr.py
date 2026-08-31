"""JoyReactor gallery prefetch background task — extracted from content_search.

Prefetches JoyReactor gallery pages into the shared prefetch cache so the
gallery endpoint can return data instantly.
"""

import time

from ..helpers import log_debug_red
from ..services.content_search_gallery import (
    _build_jr_gallery_result,
    _jr_prefetch_cache,
    _jr_prefetch_cache_ts,
    _JR_PREFETCH_TTL,
)


async def _prefetch_jr_pages(post_ids: list[str], settings: dict) -> None:
    """Background task: prefetch JoyReactor gallery pages for all posts.

    Caches gallery data in _jr_prefetch_cache with TTL so that
    fetch_joyreactor_gallery can return data instantly.
    """
    log_debug_red('[JR Prefetch] starting prefetch for %d posts', len(post_ids))
    credentials = settings.get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')

    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()

    now = time.time()
    for post_id in post_ids:
        # Skip if already cached and fresh
        if post_id in _jr_prefetch_cache:
            if now - _jr_prefetch_cache_ts.get(post_id, 0) < _JR_PREFETCH_TTL:
                continue

        try:
            details = await client.get_post(post_id)
            if not details or not details.post:
                continue

            contents = details.contents or []
            _jr_prefetch_cache[post_id] = _build_jr_gallery_result(details.post, contents, post_id)
            _jr_prefetch_cache_ts[post_id] = time.time()
            log_debug_red('[JR Prefetch] cached post_id=%s pages=%d', post_id, len(contents))
        except Exception as e:
            log_debug_red('[JR Prefetch] failed post_id=%s error=%s', post_id, e)

    log_debug_red('[JR Prefetch] done prefetch for %d posts', len(post_ids))
