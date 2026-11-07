"""HentaiChan adapter for content search.

Mirror of ``content_search_joyreactor.py``: the site knowledge lives in
``backends/hentaichan/``, the frontend contract lives here. Search results carry
the same keys as every other source (``id``/``title``/``tags``/``_source``/
``_sourceUrl``) so the search pool needs no special case beyond the call itself.

A site failure is reported, never raised: ``search_content`` fans out with
``return_exceptions=True`` and every source degrades to an empty page, but the
typed reason is more useful than a traceback and it survives into the response.
"""

from __future__ import annotations

from backends.hentaichan import HentaiChanError, get_hentaichan_client
from backends.hentaichan.models import MangaSearchResult

from ..logging_setup import get_logger

log = get_logger(__name__)

SOURCE_ID = 'hentaichan'

#: Search-only HTTP ceiling, in seconds.
#:
#: A content search answers only after EVERY selected source has settled, so one
#: dead site used to hold the whole result page for the transport default
#: (`HTTP_TIMEOUT_MEDIUM`, 30 s) — measured live: `sites=hentaichan` returned
#: `{'error': 'unreachable'}` after 30.3 s, which the SPA rendered as an empty
#: wall with no explanation.
#:
#: 12 s, not `HTTP_TIMEOUT_SHORT` (10): the site is a scraper target, and a
#: HEALTHY answer measured 8.4 / 8.0 / 5.9 / 4.3 s live. A 10 s ceiling would
#: leave 1.6 s of headroom on a cold healthy response and start reporting
#: working searches as failures. 12 s still fails a dead site in about a third
#: of the old wait. The gallery/reader path keeps the 30 s default — a slow cover
#: image is not the same thing as a site that is down.
SEARCH_TIMEOUT = 12.0


def search_result_to_dict(result: MangaSearchResult) -> dict:
    """One search card as the content-search result dict."""
    return {
        'id': result.id,
        'title': result.title,
        'url': result.url,
        'thumbnail': result.thumbnail or '',
        'chapters_count': result.chapters_count,
        'author': result.author or '',
        'series': result.series or '',
        'translator': result.translator or '',
        'tags': list(result.tags),
        'description': result.description or '',
        'language': result.language or '',
        # The gallery viewer keys off these two; the old plugin omitted them and
        # the frontend could never activate the manga viewer (defect 3 in the
        # module's own INTEGRATION.md).
        '_source': SOURCE_ID,
        '_sourceUrl': result.url,
    }


async def search_hentaichan(query: str, page: int = 1, settings: dict | None = None) -> dict:
    """Search the site; a site failure yields an ``error`` field, not an exception."""
    client = get_hentaichan_client(settings)
    # Search-only ceiling: a SEARCH answers only after every selected source has
    # settled, so one dead site holds the entire result page. Measured before
    # this change: `sites=hentaichan` took 30.3 s to answer
    # `{'error': 'unreachable'}`; ~12 s now. See `SEARCH_TIMEOUT` for why 12 and
    # not `HTTP_TIMEOUT_SHORT`, and why the gallery path keeps 30.
    client.set_timeout(SEARCH_TIMEOUT)
    try:
        result = await client.search(query, page=page)
    except HentaiChanError as exc:
        log.warning(
            '[ContentSearch] hentaichan search failed',
            error_type=type(exc).__name__,
            reason=exc.reason,
            page=page,
        )
        return {'results': [], 'total': 0, 'error': exc.reason}
    finally:
        await client.aclose()

    log.debug('[ContentSearch] hentaichan: results', count=len(result.results), total=result.total)
    return {
        'results': [search_result_to_dict(item) for item in result.results],
        'total': result.total,
    }


__all__ = ['SOURCE_ID', 'search_hentaichan', 'search_result_to_dict']
