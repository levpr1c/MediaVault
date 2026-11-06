"""Pure HTML parsers for the HentaiChan source: markup in, models out."""

from .scraper import (
    RESULTS_PER_PAGE,
    extract_manga_id,
    guess_search_key,
    parse_cover_url,
    parse_download_links,
    parse_pages,
    parse_search,
)

__all__ = [
    'RESULTS_PER_PAGE',
    'extract_manga_id',
    'guess_search_key',
    'parse_cover_url',
    'parse_download_links',
    'parse_pages',
    'parse_search',
]
