"""Public API of the HentaiChan source — the async successor of the scraper.

One method per capability the site genuinely exposes, and no method for the ones
it does not:

* ``search`` / ``search_all`` — tag/text search over the search listing.
* ``get_details`` — metadata, resolved through a search card because the site's
  ``/manga/`` pages answer with a MySQL fatal error; the page is still tried for
  the cover image and its absence is not an error.
* ``get_pages`` — the online reader's page list (``/manga/`` → ``/online/``).
* ``get_download_links`` — the archive table the site publishes. Parsed and
  returned, but MediaVault does NOT download archives: the app's download
  surface is per-page (see the registry capabilities).
* ``download_page`` — one page image as bytes, with the ``Referer`` the CDN
  requires.

Deliberately absent: whole-manga download (the archive links are the only
support, and they are left to the caller), rate/popularity filtering, and any
notion of a tag vocabulary — the site prints free-text tags, not booru tags.
"""

from __future__ import annotations

from .errors import HentaiChanError, HentaiChanNotFound
from .models import MangaDetails, MangaPage, SearchResultPage
from .parsers.scraper import (
    RESULTS_PER_PAGE,
    extract_manga_id,
    guess_search_key,
    parse_cover_url,
    parse_download_links,
    parse_pages,
    parse_search,
)
from .transport import HentaiChanTransport


class HentaiChanClient(HentaiChanTransport):
    """Site client: transport + parsing, nothing app-specific."""

    # ── search ─────────────────────────────────────────────────────────────

    async def search(self, query: str, page: int = 1) -> SearchResultPage:
        """Search the site; ``page`` is 1-based and paginates by a raw offset."""
        params: dict[str, str] = {
            'do': 'search',
            'subaction': 'search',
            'story': query,
        }
        if page > 1:
            params['search_start'] = str((page - 1) * RESULTS_PER_PAGE)

        html = await self.get_html('/', params=params)
        return parse_search(html, base_url=self.base_url, page=page, query=query)

    async def search_all(self, query: str) -> SearchResultPage:
        """Walk every result page, stopping at the first failing page."""
        first = await self.search(query, page=1)
        results = list(first.results)

        for page in range(2, first.total_pages + 1):
            try:
                page_result = await self.search(query, page=page)
            except HentaiChanNotFound:
                break
            results.extend(page_result.results)

        return SearchResultPage(
            results=results,
            total=first.total,
            current_page=1,
            total_pages=1,
            query=query,
        )

    # ── details ────────────────────────────────────────────────────────────

    async def get_details(self, url_or_id: str) -> MangaDetails | None:
        """Metadata for one manga, or None when the search cannot find it.

        The search card is authoritative here: it carries title, author, tags,
        translator and page count, while ``/manga/`` may be broken. The manga
        page is fetched only for ``img#cover`` and a failure there is swallowed
        by design (see the class docstring) — but a cancelled request is not,
        since ``CancelledError`` is a ``BaseException``.
        """
        manga_id = extract_manga_id(url_or_id) or (url_or_id or '').strip()
        search_result = await self.search(guess_search_key(url_or_id), page=1)

        match = next((card for card in search_result.results if card.id == manga_id), None)
        if match is None and search_result.results:
            match = search_result.results[0]
            manga_id = match.id
        if match is None:
            return None

        cover_url = None
        try:
            cover_url = parse_cover_url(await self.get_html(match.url))
        except HentaiChanError:
            # The manga page is a bonus: search cards are the reliable source.
            cover_url = None

        return MangaDetails(
            id=match.id,
            title=match.title,
            url=match.url,
            cover_url=cover_url,
            description=match.description,
            author=match.author,
            series=match.series,
            translator=match.translator,
            tags=list(match.tags),
            pages_count=match.chapters_count,
            language=match.language,
        )

    # ── page list ──────────────────────────────────────────────────────────

    async def get_pages(self, manga_url: str) -> list[MangaPage] | None:
        """Page list from the online reader; None when the manga has no reader.

        ``/manga/55554-slug.html`` → ``/online/55554-slug.html``. ``cacheId`` is
        never appended: ``?cacheId=0`` makes DLE serve a different manga.
        """
        if not manga_url:
            return None
        online_url = self.absolute(manga_url).replace('/manga/', '/online/')
        try:
            html = await self.get_html(online_url)
        except HentaiChanNotFound:
            return None
        return parse_pages(html)

    # ── archive links (reported, not downloaded) ───────────────────────────

    async def get_download_links(self, manga_url: str) -> list[dict] | None:
        """The site's archive table, parsed as ``{type, url, filename}`` rows."""
        if not manga_url:
            return None
        download_url = self.absolute(manga_url).replace('/manga/', '/download/')
        try:
            html = await self.get_html(download_url)
        except HentaiChanNotFound:
            return None
        links = parse_download_links(html)
        if links:
            # The table's hrefs are site-relative; callers need a usable URL.
            for link in links:
                link['url'] = self.absolute(link['url'])
        return links

    # ── per-page download ──────────────────────────────────────────────────

    async def download_page(self, image_url: str) -> bytes:
        """One reader page image as bytes, with the CDN's required ``Referer``."""
        return await self.get_bytes(image_url, headers={'Referer': f'{self.base_url}/'})


__all__ = ['HentaiChanClient', 'extract_manga_id', 'guess_search_key']
