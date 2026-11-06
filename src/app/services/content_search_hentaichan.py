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
