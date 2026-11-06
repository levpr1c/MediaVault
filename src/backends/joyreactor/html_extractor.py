"""HTML extraction of video/image URLs from JoyReactor post pages.

Both JoyReactor clients fetch the post HTML page (joyreactor.cc/post/{id})
to obtain authoritative media URLs: the GraphQL API does not expose video
URLs, and image URLs extracted from HTML carry the CDN slug. The
extraction logic is shared via the JoyReactorHtmlExtractor mixin; the
per-client behavioral differences are preserved via class-level knobs.
"""

import re
import time

import httpx

from app.logging_setup import get_logger

log = get_logger(__name__)

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/125.0.0.0 Safari/537.36"
)

_CDN = "https://img10.joyreactor.cc"

# Image full-URL extraction regexes. The no-login client matches
# <a href>, <img src> AND <img data-src> (broad); the auth client
# matches only <a href> (narrow) — preserved via _IMAGE_FULL_URL_RE.
_IMG_FULL_URL_RE_BROAD = (
    r'(?:<a[^>]*href|<img[^>]*(?:data-src|src))="'
    r'([^"]*pics/post/full/[^"]+\.(?:jpe?g|png|gif|webp))"'
)
_IMG_FULL_URL_RE_AUTH = r'<a[^>]*href="([^"]*pics/post/full/[^"]+\.(?:jpe?g|png|gif|webp))"'


class JoyReactorHtmlExtractor:
    """Fetch webm/mp4 video URLs and image URLs from post HTML pages.

    Caches results per post_id (24h TTL). Class-level knobs preserve the
    exact per-client behavior:
      _VIDEO_SOURCE_FALLBACK    — fall back to <source src> for videos
      _MP4_POSTER_STATIC        — mp4 poster: /mp4/ → /static/ + .jpeg
      _IMAGE_FULL_URL_RE        — image full-URL extraction regex
      _HANDLE_PROTOCOL_RELATIVE — prepend https: to // URLs
    """

    _VIDEO_SOURCE_FALLBACK = False
    _MP4_POSTER_STATIC = True
    _IMAGE_FULL_URL_RE = _IMG_FULL_URL_RE_BROAD
    _HANDLE_PROTOCOL_RELATIVE = True

    session: httpx.AsyncClient  # set by JoyReactorTransport.__init__

    def __init__(self):
        self._webm_url_cache: dict[int, list[dict]] = {}
        self._image_url_cache: dict[int, dict[int, dict]] = {}
        self._cache_ttl = 86400  # 24 hours in seconds
        self._cache_ts: dict[int, float] = {}  # post_id -> timestamp when cached

    def _log_html_extract_error(self, post_id: int, exc: Exception) -> None:
        """Log a webm-extraction failure (no-login flavor)."""
        log.debug(
            '[JoyReactor] webm-экстракция поста упала',
            post_id=post_id,
            error_type=type(exc).__name__,
            error=exc,
        )

    async def _get_webm_content_urls(self, post_id: int) -> list[dict]:
        """Fetch webm/mp4 video URLs and poster URLs from post HTML page.

        Caches results per post_id (key = numeric post_id).
        Handles multi-video posts by finding ALL <video> tags.

        Returns:
            List of dicts with keys: video_url, poster_url, attr_id.
            Empty list if extraction fails.
        """
        if post_id in self._webm_url_cache:
            if time.time() - self._cache_ts.get(post_id, 0) < self._cache_ttl:
                return self._webm_url_cache[post_id]
            # Expired — clear and refetch
            self._webm_url_cache.pop(post_id, None)
            self._image_url_cache.pop(post_id, None)
            self._cache_ts.pop(post_id, None)

        result: list[dict] = []
        try:
            headers = {
                "User-Agent": UA,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Referer": f"https://joyreactor.cc/post/{post_id}",
            }
            resp = await self.session.get(
                f"https://joyreactor.cc/post/{post_id}",
                headers=headers,
            )
            resp.raise_for_status()
            html = resp.text

            # Только .webm/.mp4 из data-src: lazy-картинки тоже используют
            # data-src (их .jpg/.webp/.png URL не должны стать видео).
            video_urls = [
                u for u in re.findall(r'data-src="([^"]*)"', html)
                if re.search(r'\.(?:webm|mp4)(?:\?|$)', u, re.IGNORECASE)
            ]
            if not video_urls and self._VIDEO_SOURCE_FALLBACK:
                video_urls = [
                    u for u in re.findall(r'<source\s+[^>]*src="([^"]*)"', html)
                    if re.search(r'\.(?:webm|mp4)(?:\?|$)', u, re.IGNORECASE)
                ]
            poster_urls = re.findall(r'poster="([^"]*)"', html)

            # Pair by position — poster list may be shorter than video list
            for idx, video_url_raw in enumerate(video_urls):
                # Prepend CDN host to relative URLs
                video_url = video_url_raw if video_url_raw.startswith("http") else _CDN + video_url_raw

                # Get poster by same index, or None if poster list is shorter
                poster_url_raw = poster_urls[idx] if idx < len(poster_urls) else None
                poster_url = None
                if poster_url_raw:
                    poster_url = poster_url_raw if poster_url_raw.startswith("http") else _CDN + poster_url_raw

                # Derive poster from video URL if HTML had no poster attribute
                if video_url and not poster_url:
                    if '/webm/' in video_url and video_url.endswith('.webm'):
                        poster_url = video_url.replace('/webm/', '/static/', 1)
                        poster_url = poster_url.rsplit('.', 1)[0] + '.jpeg'
                    elif self._MP4_POSTER_STATIC and '/mp4/' in video_url and video_url.endswith('.mp4'):
                        poster_url = video_url.replace('/mp4/', '/static/', 1)
                        poster_url = poster_url.rsplit('.', 1)[0] + '.jpeg'
                    elif not self._MP4_POSTER_STATIC and video_url.endswith('.mp4'):
                        poster_url = video_url.rsplit('.', 1)[0] + '.jpeg'

                # Extract attr_id from URL: ...-{attr_id}.webm or ...-{attr_id}.mp4
                attr_id = None
                if video_url:
                    attr_match = re.search(r'-(\d+)\.\w+$', video_url)
                    if attr_match:
                        attr_id = int(attr_match.group(1))

                result.append({
                    "video_url": video_url,
                    "poster_url": poster_url,
                    "attr_id": attr_id,
                })

            # Also extract image URLs (with slug) from same HTML
            image_results: dict[int, dict] = {}
            img_full_urls = re.findall(self._IMAGE_FULL_URL_RE, html)
            img_preview_urls = re.findall(
                r'<img[^>]*src="([^"]*pics/post/(?!full)[^"]+\.(?:jpe?g|png|gif|webp))"', html
            )
            for url in img_full_urls:
                # Protocol-relative URL (//img...): prepend https:, NOT _CDN,
                # otherwise we get a doubled host (https://img...//img...).
                if self._HANDLE_PROTOCOL_RELATIVE and url.startswith("//"):
                    url = "https:" + url
                elif url and not url.startswith("http"):
                    url = _CDN + url
                m = re.search(r'-(\d+)\.\w+$', url)
                if m:
                    image_results.setdefault(int(m.group(1)), {})["url"] = url
            for url in img_preview_urls:
                if url and not url.startswith("http"):
                    url = _CDN + url
                m = re.search(r'-(\d+)\.\w+$', url)
                if m:
                    image_results.setdefault(int(m.group(1)), {})["preview_url"] = url
            self._image_url_cache[post_id] = image_results
            log.debug(
                '[JoyReactor] webm-экстракция поста: найдено',
                post_id=post_id,
                urls=[r["video_url"] for r in result],
            )

        except Exception as e:
            self._log_html_extract_error(post_id, e)

        self._cache_ts[post_id] = time.time()
        self._webm_url_cache[post_id] = result
        return result

    async def _get_image_content_urls(self, post_id: int) -> dict[int, dict]:
        if post_id in self._image_url_cache:
            return self._image_url_cache[post_id]
        # Invalidate video cache to force re-fetch of HTML with image extraction
        self._webm_url_cache.pop(post_id, None)
        await self._get_webm_content_urls(post_id)
        return self._image_url_cache.get(post_id, {})

    def clear_cache(self) -> None:
        """Clear all cached HTML data (video URLs, image URLs)."""
        self._webm_url_cache.clear()
        self._image_url_cache.clear()
        self._cache_ts.clear()