"""Data models for the HentaiChan source.

Carried over from the owner's ``h-chan-module`` (``h_chan/models.py``) with the
``Optional[X]`` spellings folded into ``X | None``; field names and meanings are
unchanged because the site card is the only thing that can populate them.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class MangaSearchResult:
    """One search card (the site's search listing row)."""

    id: str
    title: str
    url: str
    thumbnail: str | None = None  # first image from the card
    chapters_count: int | None = None  # page count, as printed on the card
    author: str | None = None
    series: str | None = None
    translator: str | None = None
    tags: list[str] = field(default_factory=list)
    description: str | None = None
    language: str | None = None
    stats_text: str | None = None  # "X загрузок, Y плюсиков, Z страниц"


@dataclass
class MangaPage:
    """One reader page (an image on the site's CDN)."""

    page_number: int
    image_url: str
    width: int | None = None
    height: int | None = None


@dataclass
class MangaDetails:
    """Metadata for one manga, assembled from a search card (+ cover if up)."""

    id: str
    title: str
    url: str
    cover_url: str | None = None
    description: str | None = None
    author: str | None = None
    series: str | None = None
    translator: str | None = None
    tags: list[str] = field(default_factory=list)
    pages: list[MangaPage] = field(default_factory=list)
    pages_count: int | None = None
    language: str | None = None


@dataclass
class SearchResultPage:
    """One page of search results plus the site's own totals."""

    results: list[MangaSearchResult]
    total: int
    current_page: int
    total_pages: int
    query: str
