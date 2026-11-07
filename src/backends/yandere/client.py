"""Public API of the yande.re source.

One method per capability the site genuinely exposes:

* ``search`` — tag search over ``GET /post.json`` (documented, paginated).
* ``get_by_md5`` — the same endpoint with ``tags=md5:<hex>``; verified live, and
  the way a downloaded file can be identified again (the project's ``details``
  capability for a gallery source).
* ``download_url`` — which URL to hand the downloader for a post, given the
  viewer's preference.

Deliberately absent: ``get_by_id`` (a post is addressed by md5 in this app's
flows, and ``tags=id:<n>`` was not verified live, so it is not offered),
whole-gallery download, and anything tag-vocabulary related — moebooru posts
carry no tag categories (see ``parsers/post.py``).
"""

from __future__ import annotations

from .models import YanderePost, YandereSearchPage
from .parsers.post import parse_posts
from .transport import MAX_LIMIT, YandereTransport

#: One API page. yande.re's documented hard cap is 100, and the content-search
#: front end measures its own page yield from what actually arrives.
DEFAULT_LIMIT = MAX_LIMIT


class YandereClient(YandereTransport):
    """Site client: transport + parsing, nothing app-specific."""

    # ── search ─────────────────────────────────────────────────────────────

    async def search(
        self,
        query: str,
        page: int = 1,
        limit: int = DEFAULT_LIMIT,
    ) -> YandereSearchPage:
        """Search the site; ``page`` is 1-based and the limit is clamped to 100."""
        per_page = max(1, min(int(limit or DEFAULT_LIMIT), MAX_LIMIT))
        current = max(1, int(page or 1))
        tags = (query or '').strip()

        raw = await self.get_json(
            '/post.json',
            params={'tags': tags, 'limit': per_page, 'page': current},
        )
        posts = parse_posts(raw)
        return YandereSearchPage(
            results=posts,
            page=current,
            per_page=per_page,
            # No count exists in this API: a full page is the only "there may be
            # more" signal, and an empty page is the only definite end.
            has_more=len(posts) >= per_page,
            query=tags,
        )

    # ── details ────────────────────────────────────────────────────────────

    async def get_by_md5(self, md5: str) -> YanderePost | None:
        """The post whose file has this md5, or None when the site has none."""
        digest = (md5 or '').strip().lower()
        if len(digest) != 32 or any(ch not in '0123456789abcdef' for ch in digest):
            return None
        raw = await self.get_json('/post.json', params={'tags': f'md5:{digest}'})
        posts = parse_posts(raw)
        return posts[0] if posts else None

    # ── download ───────────────────────────────────────────────────────────

    @staticmethod
    def download_url(post: YanderePost, *, prefer_original: bool = True) -> str:
        """The file URL the downloader should fetch.

        ``file_url`` is the original (6 MB PNG in the sampled post), ``jpeg_url``
        is the site's re-encode; the app downloads originals everywhere else, so
        original is the default and the fallback is only used when the payload
        carried no ``file_url``.
        """
        if prefer_original and post.file_url:
            return post.file_url
        return post.jpeg_url or post.sample_url or post.file_url


__all__ = ['DEFAULT_LIMIT', 'YandereClient']
