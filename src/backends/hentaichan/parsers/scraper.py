"""HTML parsers for hentaichan.live / x9.h-chan.me (a DLE skeleton).

Pure by construction: every function takes markup and returns models, so this
module never touches the network. The selectors and the two page-list regexes
are carried over VERBATIM from the owner's ``h-chan-module`` scraper
(``h_chan/parsers/scraper.py``) — they encode the site's DOM, which no test can
invent. The one structural change is that the synchronous ``httpx`` client and
the "download the HTML" concern now live in ``transport.py``.

Two site facts the code depends on and must not "fix":

* ``/manga/<id>-<slug>.html`` pages can answer with a MySQL fatal error, so
  metadata is resolved through the search cards with the manga page only used
  for the cover image (``parse_cover_url``).
* ``?cacheId=0`` on ``/online/`` or ``/download/`` makes DLE serve ANOTHER
  manga's data. The regexes below never add it.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from ..models import MangaPage, MangaSearchResult, SearchResultPage

#: The site prints 40 cards per search page and paginates by a raw offset.
RESULTS_PER_PAGE = 40

RE_MANGA_ID = re.compile(r'/manga/(\d+)')


def extract_manga_id(url: str) -> str | None:
    """Return the numeric manga id from ``/manga/12345-slug.html``, else None."""
    match = RE_MANGA_ID.search(url or '')
    return match.group(1) if match else None


def guess_search_key(url_or_id: str) -> str:
    """Derive a search query from a manga URL or id.

    ``/manga/55554-devochka-prodayuschaya.html`` → ``devochka``. A bare id is
    returned unchanged. This is the fallback path that makes details work while
    ``/manga/`` pages are broken: the search card is the reliable source.
    """
    if (url_or_id or '').isdigit():
        return url_or_id
    match = re.search(r'/\d+-([a-zа-я]+)', (url_or_id or '').lower())
    if match:
        return match.group(1)
    return url_or_id or ''


def _soup(html: str) -> BeautifulSoup:
    return BeautifulSoup(html, 'lxml')


def parse_search(html: str, *, base_url: str, page: int, query: str) -> SearchResultPage:
    """Parse one search listing page into models.

    ``total`` comes from the site's pagination readout (``<b>N Результатов</b>``)
    with a ``span.sresult`` fallback; ``total_pages`` is derived from it with the
    same 40-per-page constant the request used. A page past the end returns an
    empty result list rather than an error — that is the site's own behaviour.
    """
    soup = _soup(html)

    total = 0
    pagination_bold = soup.select_one('#pagination b')
    if pagination_bold:
        match = re.search(r'(\d+)\s*Результат', pagination_bold.get_text(strip=True), re.IGNORECASE)
        if match:
            total = int(match.group(1))

    if not total:
        sresult = soup.select_one('span.sresult')
        if sresult:
            numbers = re.findall(r'\d+', sresult.get_text(strip=True))
            if numbers:
                total = int(numbers[-1])

    results: list[MangaSearchResult] = []
    for card in soup.select('div.content_row'):
        title_el = card.select_one('.manga_row1 h2 a')
        if not title_el:
            continue
        title = title_el.get_text(strip=True)
        href = title_el.get('href', '')

        manga_id = extract_manga_id(href)
        if not manga_id:
            continue

        thumbnail = None
        img_el = card.select_one('.manga_images img')
        if img_el:
            thumbnail = img_el.get('src') or None

        chapters = None
        stats_el = card.select_one('.manga_row4 .row4_left')
        if stats_el:
            page_numbers = re.findall(r'\d+', stats_el.get_text(strip=True))
            if len(page_numbers) >= 3:
                chapters = int(page_numbers[2])

        author = None
        series = None
        translator = None
        tags: list[str] = []
        language = None

        for row in card.select('.manga_row2, .manga_row3'):
            label_el = row.select_one('.item')
            if not label_el:
                continue
            label = label_el.get_text(strip=True)

            if 'Автор' in label:
                author_el = row.select_one('.item2 a')
                if author_el:
                    author = author_el.get_text(strip=True)
            elif 'Серия' in label:
                series_el = row.select_one('.item2 a')
                if series_el:
                    series = series_el.get_text(strip=True)
            elif 'Тэги' in label or 'Теги' in label:
                tags = [
                    a.get_text(strip=True)
                    for a in row.select('.genre a')
                    if a.get_text(strip=True)
                ]
            elif 'Язык' in label:
                lang_el = row.select_one('.russian a')
                if lang_el:
                    language = lang_el.get_text(strip=True)

        # Translator lives in the right column of manga_row2.
        for row in card.select('.manga_row2'):
            trans_el = row.select_one('.row3_right span.english a')
            if trans_el:
                translator = trans_el.get_text(strip=True)
                break

        description = None
        desc_div = card.select_one(".tags div[id^='news-id-']")
        if desc_div:
            description = desc_div.get_text(strip=True)

        results.append(
            MangaSearchResult(
                id=manga_id,
                title=title,
                url=urljoin(base_url, href),
                thumbnail=thumbnail,
                chapters_count=chapters,
                author=author,
                series=series,
                translator=translator,
                tags=tags,
                description=description,
                language=language,
                stats_text=stats_el.get_text(strip=True) if stats_el else None,
            )
        )

    total_pages = max(1, (total + RESULTS_PER_PAGE - 1) // RESULTS_PER_PAGE)
    if page > total_pages:
        results = []

    return SearchResultPage(
        results=results,
        total=total,
        current_page=page,
        total_pages=total_pages,
        query=query,
    )


def parse_cover_url(html: str) -> str | None:
    """Return ``img#cover``'s src from a manga page, or None when absent."""
    cover_el = _soup(html).select_one('img#cover')
    return (cover_el.get('src') or None) if cover_el else None


def _pages_from_fullimg(data: dict) -> list[MangaPage] | None:
    full_images = data.get('fullimg', [])
    if not full_images:
        return None
    return [MangaPage(page_number=i, image_url=url) for i, url in enumerate(full_images, start=1)]


def _parse_gallery_json(soup: BeautifulSoup) -> list[MangaPage] | None:
    """Parse ``var data = {...}; createGallery(data)`` out of a reader page.

    The site's real shape is a named variable followed by a call, NOT the
    ``createGallery({...})`` spelling the original module expected; both are
    accepted here for the same reason the original accepted both.
    """
    for script in soup.find_all('script'):
        text = script.string or ''
        if 'createGallery' not in text:
            continue

        match = re.search(r'var\s+data\s*=\s*(\{.+?\})\s*;?\s*createGallery\s*\(data\)', text, re.DOTALL)
        if match:
            try:
                data = json.loads(match.group(1))
            except json.JSONDecodeError:
                pass
            else:
                pages = _pages_from_fullimg(data)
                if pages:
                    return pages

        match = re.search(r'createGallery\s*\(\s*(\{.+?\})\s*\)\s*;', text, re.DOTALL)
        if match:
            try:
                data = json.loads(match.group(1))
            except json.JSONDecodeError:
                continue
            pages = _pages_from_fullimg(data)
            if pages:
                return pages

    return None


def _parse_gallery_from_script(text: str) -> list[MangaPage] | None:
    """Last-resort regex over a broken-JSON ``fullimg`` array."""
    match = re.search(r'["\']fullimg["\']\s*:\s*\[(.*?)\]', text, re.DOTALL)
    if not match:
        return None
    urls = re.findall(r'["\'](https?://[^"\']+)["\']', match.group(1))
    if not urls:
        return None
    return [MangaPage(page_number=i, image_url=url) for i, url in enumerate(urls, start=1)]


def parse_pages(html: str) -> list[MangaPage] | None:
    """Parse a reader page's page list; None when the manga has no reader."""
    soup = _soup(html)

    pages = _parse_gallery_json(soup)
    if pages:
        return pages

    for script in soup.find_all('script'):
        pages = _parse_gallery_from_script(script.string or '')
        if pages:
            return pages

    return None


def parse_download_links(html: str) -> list[dict] | None:
    """Parse the archive table (``#download_table``); None when empty."""
    soup = _soup(html)
    links: list[dict] = []
    for row in soup.select('#download_table tr'):
        file_type_el = row.select_one('td:first-child')
        link_el = row.select_one('span.attachment a')
        if not (file_type_el and link_el):
            continue
        links.append(
            {
                'type': file_type_el.get_text(strip=True),
                'url': link_el.get('href', ''),
                'filename': link_el.get_text(strip=True),
            }
        )
    return links or None
