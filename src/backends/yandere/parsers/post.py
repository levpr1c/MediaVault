"""Pure parsers for yande.re's ``post.json`` payload.

No HTTP, no I/O: the wire shape in, the models in ``..models`` out. This is the
whole of the site knowledge, so it is the one thing a test pins by hand.

Wire shape, verified live 2026-11-08 against
``GET https://yande.re/post.json?limit=2`` (HTTP 200, ``application/json``)::

    [{"id": 1272246,
      "tags": "animal_ears azalea_(hiyono) breasts ...",   # one SPACE-separated string
      "created_at": 1794084603, "updated_at": 1794084603,
      "source": "https://i.pximg.net/img-original/...",
      "score": 0, "md5": "f0ae4d3d1a917bd0b8128fde3381505e",
      "file_url": "https://files.yande.re/image/<md5>/...png",
      "file_ext": "png", "file_size": 6087182,
      "preview_url": "https://assets.yande.re/data/preview/f0/ae/<md5>.jpg",
      "sample_url": "https://files.yande.re/sample/<md5>/...jpg",
      "jpeg_url": "https://files.yande.re/jpeg/<md5>/...jpg",
      "width": 1200, "height": 2225, "rating": "q", ...}]

There are no tag categories in it — unlike Danbooru, moebooru does not return
``tag_string_artist``/``tag_string_character`` or a ``tag_info`` array, so every
tag arrives in one flat list and the content-search categoriser files them all
as ``uncategorized``. Fetching types would cost one extra request per tag
(``/tag.json?name=``) and is deliberately not done here.
"""

from __future__ import annotations

from typing import Any

from ..models import YanderePost

#: Wire rating → the project's spelling. ``content_classifier`` reads
#: ``safe``/``questionable``/``explicit``; the site writes one letter.
RATING_MAP: dict[str, str] = {'s': 'safe', 'q': 'questionable', 'e': 'explicit'}

#: Fallback when the site adds a rating letter this map does not know.
RATING_UNKNOWN = 'unknown'

POST_PATH = '/post/show/{post_id}'


def split_tags(raw: Any) -> tuple[str, ...]:
    """``"a b c"`` → ``('a', 'b', 'c')``; a list passes through; junk → ``()``."""
    if isinstance(raw, str):
        return tuple(tag for tag in raw.split() if tag)
    if isinstance(raw, (list, tuple)):
        return tuple(str(tag) for tag in raw if tag)
    return ()


def normalize_rating(raw: Any) -> str:
    """``'q'`` → ``'questionable'``; already-long values pass through."""
    value = str(raw or '').strip().lower()
    if not value:
        return RATING_UNKNOWN
    return RATING_MAP.get(value, value)


def _int(raw: Any) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 0


def post_page_url(post_id: int | str) -> str:
    """The human page for a post, used as ``_sourceUrl``."""
    return POST_PATH.format(post_id=post_id)


def parse_post(raw: Any) -> YanderePost | None:
    """One wire dict → ``YanderePost``; ``None`` when it carries no usable id."""
    if not isinstance(raw, dict):
        return None
    post_id = _int(raw.get('id'))
    if post_id <= 0:
        return None
    return YanderePost(
        id=post_id,
        tags=split_tags(raw.get('tags')),
        file_url=str(raw.get('file_url') or ''),
        sample_url=str(raw.get('sample_url') or ''),
        preview_url=str(raw.get('preview_url') or ''),
        jpeg_url=str(raw.get('jpeg_url') or ''),
        md5=str(raw.get('md5') or ''),
        # 0/0 is the payload's normal "dimensions unknown" value, same rule the
        # gallery carries (media_helpers.get_image_dimensions → (0, 0)).
        width=_int(raw.get('width')),
        height=_int(raw.get('height')),
        rating=normalize_rating(raw.get('rating')),
        score=_int(raw.get('score')),
        source=str(raw.get('source') or ''),
        created_at=_int(raw.get('created_at')),
        file_ext=str(raw.get('file_ext') or ''),
        # `author` on moebooru is the UPLOADER, not the artist. Kept separate
        # from the artist vocabulary on purpose: nothing should present it as one.
        author=str(raw.get('author') or ''),
    )


def parse_posts(raw: Any) -> list[YanderePost]:
    """A wire list → models, dropping entries without an id (never raising)."""
    if not isinstance(raw, list):
        return []
    posts: list[YanderePost] = []
    for item in raw:
        post = parse_post(item)
        if post is not None:
            posts.append(post)
    return posts
