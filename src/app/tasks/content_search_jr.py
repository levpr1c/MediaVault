"""JoyReactor gallery prefetch background task — extracted from content_search.

Prefetches JoyReactor gallery pages into the shared prefetch cache so the
gallery endpoint can return data instantly.
"""

import time

from ..logging_setup import get_logger
from ..services.content_search_gallery import (
    _build_jr_gallery_result,
    _jr_prefetch_cache,
    _jr_prefetch_cache_ts,
    _JR_PREFETCH_TTL,
)
from backends.joyreactor.factory import get_joyreactor_client

log = get_logger(__name__)


async def _prefetch_jr_pages(post_ids: list[str], settings: dict) -> None:
    """Background task: prefetch JoyReactor gallery pages for all posts.

    Caches gallery data in _jr_prefetch_cache with TTL so that
    fetch_joyreactor_gallery can return data instantly.
    """
    log.debug('[JR Prefetch] starting prefetch for posts', count=len(post_ids))
    client = await get_joyreactor_client(settings)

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
            log.debug('[JR Prefetch] cached', post_id=post_id, pages=len(contents))
        except Exception as e:
            log.debug('[JR Prefetch] failed', post_id=post_id, error=e)

    log.debug('[JR Prefetch] done prefetch for posts', count=len(post_ids))
