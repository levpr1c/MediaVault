"""Data models for the yande.re source.

Field names follow the site's ``post.json`` payload so the parser has nothing
to rename and the service adapter can map them onto the shared content-search
result contract in one place.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class YanderePost:
    """One post (a single image or video) as the API describes it.

    ``rating`` is already normalised to the project's vocabulary
    (``safe`` / ``questionable`` / ``explicit``); the wire value is ``s``/``q``/``e``
    and ``content_classifier`` only understands the long spellings.
    """

    id: int
    tags: tuple[str, ...]
    file_url: str
    sample_url: str
    preview_url: str
    jpeg_url: str
    md5: str
    width: int
    height: int
    rating: str
    score: int
    source: str
    created_at: int
    file_ext: str = ''
    author: str = ''


@dataclass(frozen=True, slots=True)
class YandereSearchPage:
    """One page of search results.

    ``has_more`` is DERIVED, not read: moebooru publishes no result count and no
    facet endpoint, so the only signal is "this page came back full". A full page
    therefore means "maybe more", which is all the SPA needs — it asks for the
    next page by number and stops on an empty one.
    """

    results: list[YanderePost]
    page: int
    per_page: int
    has_more: bool
    query: str
