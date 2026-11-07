"""yande.re adapter for content search.

Mirror of ``content_search_hentaichan.py``: site knowledge lives in
``backends/yandere/``, the frontend contract lives here. Results carry the same
keys as every other gallery source (``id``/``tags``/``preview_url``/
``sample_url``/``file_url``/``width``/``height``/``rating``/``_source``/
``_sourceUrl``) so the shared card, lightbox and download paths need no special
case beyond the dispatch call itself.

Two facts the payload forces, both documented where they bite:

* **No total.** moebooru publishes no result count and no facet endpoint, so
  ``total`` is what has been SEEN so far (``(page-1)*limit + len(results)``) and
  ``has_more`` is "this page came back full". Both are reported; neither is
  invented.
* **No tag categories.** Every tag arrives in one flat string, so
  ``tags_by_category`` is produced by the shared categoriser in
  ``content_search_search.py`` and files them all as ``uncategorized``.

A site failure is reported, never raised: ``search_content`` fans out with
``return_exceptions=True``, but a typed reason survives into the response as
``{'error': '<reason>'}`` and the SPA renders it per source.
"""

from __future__ import annotations

from datetime import UTC, datetime

from backends.yandere import YandereError, YanderePost, get_yandere_client
from backends.yandere.client import DEFAULT_LIMIT

from ..logging_setup import get_logger

log = get_logger(__name__)

SOURCE_ID = 'yandere'

#: Search-only HTTP ceiling, in seconds.
#:
#: Same reasoning as the hentaichan adapter's 12 s: a content search answers only
#: after EVERY selected source has settled, so one dead site would hold the whole
#: result page for the transport default (30 s). yande.re measured 0.7–1.0 s for
#: a healthy ``post.json`` call from this host on 2026-11-08, so 12 s is roughly
#: an order of magnitude of headroom while still failing a dead site early.
SEARCH_TIMEOUT = 12.0


def post_to_dict(post: YanderePost) -> dict:
    """One post as the shared content-search result dict."""
    return {
        # post ids are ints on the wire and the SPA keys cards by `_source:id`.
        'id': post.id,
        'tags': list(post.tags),
        'file_url': post.file_url,
        'sample_url': post.sample_url,
        'preview_url': post.preview_url,
        'jpeg_url': post.jpeg_url,
        'md5': post.md5,
        # 0/0 is the payload's normal "unknown" pair — the same rule the gallery
        # carries, so consumers branch on 0 instead of dividing.
        'width': post.width,
        'height': post.height,
        'rating': post.rating,
        'score': post.score,
        # The wire value is a unix timestamp; every other source in this fan-out
        # hands the SPA a date STRING, and `created_at` is typed that way in
        # `useSearch.ts`, so converting here keeps the contract uniform.
        'created_at': (
            datetime.fromtimestamp(post.created_at, tz=UTC).isoformat()
            if post.created_at > 0 else ''
        ),
        'url': f'https://yande.re/post/show/{post.id}',
        '_source': SOURCE_ID,
        '_sourceUrl': f'https://yande.re/post/show/{post.id}',
    }


async def search_yandere(query: str, page: int = 1, settings: dict | None = None) -> dict:
    """Search the site; a site failure yields an ``error`` field, not an exception."""
    client = get_yandere_client(settings)
    # Search-only ceiling — see SEARCH_TIMEOUT.
    client.set_timeout(SEARCH_TIMEOUT)
    try:
        result = await client.search(query, page=page, limit=DEFAULT_LIMIT)
    except YandereError as exc:
        log.warning(
            '[ContentSearch] yandere search failed',
            error_type=type(exc).__name__,
            reason=exc.reason,
            page=page,
        )
        return {'results': [], 'total': 0, 'has_more': False, 'error': exc.reason}
    finally:
        await client.aclose()

    items = [post_to_dict(post) for post in result.results]
    seen_so_far = (max(1, page) - 1) * result.per_page + len(items)
    log.debug('[ContentSearch] yandere: results', count=len(items), has_more=result.has_more)
    return {
        'results': items,
        # Not a site-reported count — moebooru has none. "Seen so far", so the
        # paginator can offer the next page without claiming a grand total.
        'total': seen_so_far,
        'per_page': result.per_page,
        'has_more': result.has_more,
    }


__all__ = ['SEARCH_TIMEOUT', 'SOURCE_ID', 'post_to_dict', 'search_yandere']
