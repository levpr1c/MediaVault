"""Shared GraphQL transport for the two JoyReactor clients.

Consolidates the duplicated surface of client.py (auth) and
graphql_no_login.py (anonymous): constants, session creation, GraphQL
POST, rate limiting, CDN slug building, and the post-contents merge
logic. HTML video/image extraction lives in JoyReactorHtmlExtractor
(html_extractor.py).

Behavioral differences between the two clients are preserved via
class-level knobs (see JoyReactorTransport); the auth client overrides
them in client.py.
"""

import asyncio
import base64
import contextlib
import re
import time
from datetime import datetime

import httpx

from app.config import pinned_transport
from app.logging_setup import get_logger

from .html_extractor import JoyReactorHtmlExtractor, UA
from .models import Post, PostContent, Tag, User
from .parsers.image_url import build_full_url, build_preview_url, parse_relay_id

log = get_logger(__name__)

ENDPOINT = "https://api.joyreactor.cc/graphql"
MIN_INTERVAL = 0.5  # 500ms between requests
MAX_BACKOFF = 30  # max 30s exponential backoff
DEFAULT_TIMEOUT = 30


class AuthError(Exception):
    """Authentication failed or session expired."""


class RateLimitError(Exception):
    """HTTP 429 — too many requests."""


def parse_node_common(node: dict, *, clean_text: bool = False) -> dict:
    """Parse the fields shared by both clients from a GraphQL Post node.

    Returns a dict with relay_id, numeric_id, text, title, tags, author,
    created_at, rating, nsfw. ``clean_text`` strips the attribute-insert
    placeholders and HTML tags (auth client behavior); the no-login
    client keeps the raw text.
    """
    relay_id = node.get("id", "")
    try:
        _, numeric_id = parse_relay_id(relay_id)
    except ValueError:
        numeric_id = 0

    text = node.get("text", "") or ""
    if clean_text:
        text = re.sub(r'&attribute_insert_\d+&|<[^>]+>', '', text).strip()
    title = text.strip()[:100] if text.strip() else None

    tags: list[Tag] = []
    for pt in node.get("postTags", []) or []:
        t = pt.get("tag")
        if t:
            tags.append(Tag(id=t.get("id", ""), name=t.get("name", "")))

    author: User | None = None
    u = node.get("user")
    if u:
        author = User(id=u.get("id", ""), username=u.get("username", ""))

    created_at: datetime | None = None
    dt_str = node.get("createdAt")
    if dt_str:
        with contextlib.suppress(ValueError, TypeError):
            created_at = datetime.fromisoformat(dt_str.replace("Z", "+00:00"))

    return {
        "relay_id": relay_id,
        "numeric_id": numeric_id,
        "text": text,
        "title": title,
        "tags": tags,
        "author": author,
        "created_at": created_at,
        "rating": node.get("rating", 0) or 0,
        "nsfw": node.get("nsfw", False),
    }


def build_search_query(
    query: str,
    tag_names: list[str] | None,
    username: str,
    page: int,
    *,
    has_video: bool = False,
) -> tuple[str, dict]:
    """Build the search GraphQL query + variables shared by both clients.

    ``has_video`` adds the ``hasVideo`` field to the image selection
    (auth client only; the public API rejects it).
    """
    var_names = ["$query: String!", "$page: Int"]
    var_pairs = ["query: $query"]
    var_values: dict[str, str | list[str] | int | None] = {"query": query or "", "page": page}

    if tag_names:
        var_names.append("$tagNames: [String!]")
        var_pairs.append("tagNames: $tagNames")
        var_values["tagNames"] = tag_names
    if username:
        var_names.append("$username: String!")
        var_pairs.append("username: $username")
        var_values["username"] = username

    vars_decl = ", ".join(var_names)
    args_decl = ", ".join(var_pairs)
    image_fields = "id width height type hasVideo" if has_video else "id width height type"

    q = f"""
    query Search({vars_decl}) {{
        search({args_decl}) {{
            postPager {{
                count
                posts(page: $page) {{
                    id
                    text
                    rating
                    createdAt
                    nsfw
                    unsafe
                    commentsCount
                    user {{ id username }}
                    postTags {{ tag {{ id name nsfw }} }}
                    attributes {{
                        ... on PostAttributePicture {{
                            id
                            image {{ {image_fields} }}
                        }}
                    }}
                }}
            }}
            tags {{ id name }}
        }}
    }}
    """
    return q, var_values


class JoyReactorTransport(JoyReactorHtmlExtractor):
    """Shared GraphQL transport for the two JoyReactor clients.

    Class-level knobs preserve the exact per-client behavior:
      _SESSION_HEADERS            — session headers
      _IMAGE_LOOKUP_FIRST         — prefer HTML-extracted image URLs
      _LOG_SLUG_FALLBACK          — log slug-fallback via log.debug
      _VIDEO_POSTER_FALLBACK_JPG  — video poster fallback uses "jpg"
    (HTML-extraction knobs live on JoyReactorHtmlExtractor.)
    """

    GRAPHQL_ENDPOINT = ENDPOINT
    _SESSION_HEADERS: dict[str, str] = {
        "User-Agent": UA,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "ru-RU,ru;q=0.8,en-US;q=0.5,en;q=0.3",
        "Content-Type": "application/json",
    }
    _IMAGE_LOOKUP_FIRST = True
    _LOG_SLUG_FALLBACK = True
    _VIDEO_POSTER_FALLBACK_JPG = False

    def __init__(self, session: httpx.AsyncClient | None = None, timeout: int = DEFAULT_TIMEOUT):
        super().__init__()
        self.session = session or self._create_session(timeout=timeout)
        self._last_request_time: float = 0.0

    @classmethod
    def _create_session(cls, timeout: int = DEFAULT_TIMEOUT) -> httpx.AsyncClient:
        # Pinned connection (`config.PinnedAsyncTransport`): the CSS/JS-relay and
        # CDN hosts come back inside remote HTML/JSON, so the fetch must dial the
        # address it validated instead of resolving the name a second time.
        #
        # The pin also decides WHO resolves the name: a SOCKS proxy is handed
        # the address, an http(s) proxy is handed the NAME — and then the host
        # must be one the app trusts (`config.TRUSTED_PROXY_HOSTS`), otherwise
        # the transport refuses before opening a socket with an `SSRFBlocked`
        # (an `httpx.ConnectError`), never a hang.
        return httpx.AsyncClient(
            headers=dict(cls._SESSION_HEADERS), timeout=timeout, transport=pinned_transport()
        )

    async def _graphql(self, query: str, variables: dict) -> dict:
        """Execute a GraphQL query and return the data dict."""
        payload = {"query": query, "variables": variables}
        # Only the variable NAMES: the login mutation carries the password here.
        log.debug('graphql.request', endpoint=self.GRAPHQL_ENDPOINT, variables=sorted(variables))
        resp = await self.session.post(self.GRAPHQL_ENDPOINT, json=payload)
        resp.raise_for_status()
        data = resp.json()
        if "errors" in data:
            log.warning('GraphQL errors', errors=data['errors'])
        return data.get("data", {})

    async def _rate_limit(self):
        """Ensure minimum interval between requests (500ms)."""
        now = time.monotonic()
        elapsed = now - self._last_request_time
        if elapsed < MIN_INTERVAL:
            await asyncio.sleep(MIN_INTERVAL - elapsed)
        self._last_request_time = time.monotonic()

    def log_jr_error(self, ctx: str, exc: Exception) -> None:
        """Log a JoyReactor error with exception type, repr, and __cause__ chain.

        ``str(exc)`` is often empty for transport-level errors (e.g. a bare
        ``httpx.ConnectError``), which is why the log records
        ``type(exc).__name__`` and ``repr(exc)`` — plus the cause
        (``exc.__cause__``) when one is attached.

        Args:
            ctx: Human-readable context, usually the method name.
            exc: The caught exception to log.
        """
        cause = exc.__cause__
        if cause is not None:
            log.error(
                '[JoyReactor] exception (cause attached)',
                ctx=ctx,
                error_type=type(exc).__name__,
                error=exc,
                cause_type=type(cause).__name__,
                cause=cause,
            )
        else:
            log.error(
                '[JoyReactor] exception',
                ctx=ctx,
                error_type=type(exc).__name__,
                error=exc,
            )

    @staticmethod
    def _build_slug(post: Post) -> str:
        """Build CDN slug from post author and tags.

        CDN stores images as {slug}-{attr_id}.{ext} where slug is
        derived from author username and tag names.
        """
        parts: list[str] = []
        if post.author and post.author.username:
            parts.append(post.author.username.replace(' ', '-'))
        for tag in post.tags:
            tag_name = tag.name.replace('#', '--').replace(' ', '-').strip()
            if tag_name:
                parts.append(tag_name)
        return '-'.join(parts)

    async def _build_post_contents(
        self, node: dict, numeric_id: int, post_slug: str
    ) -> tuple[list[PostContent], str | None]:
        """Build the post contents list from a GraphQL node + HTML extraction.

        Shared by both clients: fetches video/image URLs from the post HTML
        once, walks the GraphQL attributes, and merges HTML-extracted media
        that the API node did not expose (dedup by attr_num).

        Returns:
            (contents, preview_url) where preview_url is the first content's
            preview (used by the no-login client; the auth client derives
            preview_url from its own _parse_post_node).
        """
        attributes = node.get("attributes", []) or []
        contents: list[PostContent] = []
        preview_url: str | None = None

        # Fetch video URLs once for the entire post (not per-attribute)
        webm_entries = await self._get_webm_content_urls(numeric_id)
        video_lookup: dict[int, dict] = {e["attr_id"]: e for e in webm_entries if e.get("attr_id") is not None}

        image_lookup = await self._get_image_content_urls(numeric_id)

        # Dedup guard for the HTML merge below: attr_nums already emitted here
        seen_attr_nums: set[int] = set()

        for attr in attributes:
            img = attr.get("image") or {}
            if not img:
                continue
            attr_relay_id = attr.get("id", "")
            img_type = img.get("type", "jpeg")
            width = img.get("width")
            height = img.get("height")

            if not attr_relay_id:
                continue

            try:
                _, attr_num = parse_relay_id(attr_relay_id)
            except ValueError:
                continue
            seen_attr_nums.add(attr_num)

            content_type = "image"
            if img_type.lower() in ("gif",):
                content_type = "gif"
                img_entry = image_lookup.get(attr_num)
                if img_entry and img_entry.get("url"):
                    url = img_entry["url"]
                    pv = img_entry.get("preview_url") or build_preview_url(attr_num, img_type)
                else:
                    url = build_full_url(attr_num, img_type, post_slug)
                    pv = build_preview_url(attr_num, img_type, post_slug)
                    if self._LOG_SLUG_FALLBACK:
                        log.debug(
                            '[JoyReactor] slug-fallback',
                            url=url,
                            post_id=numeric_id,
                            attr=attr_num,
                        )
            elif img_type.lower() in ("mp4", "webm"):
                content_type = "video"
                video_entry = video_lookup.get(attr_num)
                if video_entry and video_entry.get("video_url"):
                    url = video_entry["video_url"]
                    if self._VIDEO_POSTER_FALLBACK_JPG:
                        pv = video_entry.get("poster_url") or build_preview_url(attr_num, "jpg")
                    else:
                        pv = video_entry.get("poster_url") or build_preview_url(attr_num, img_type)
                else:
                    # Пропуск слота: slug-fallback для webm/mp4 даёт битый URL
                    # (видео живёт в /pics/post/webm/, а не /pics/post/full/).
                    if video_entry is None:
                        log.warning(
                            'No video URL found for attr_num — пропуск слота: '
                            'attr_num отсутствует в video_lookup (причина: missing)',
                            attr_num=attr_num,
                            post=numeric_id,
                            type=img_type,
                        )
                    else:
                        log.warning(
                            'No video URL found for attr_num — пропуск слота: '
                            'video_url пуст или отсутствует (причина: empty video_url)',
                            attr_num=attr_num,
                            post=numeric_id,
                            type=img_type,
                            entry=video_entry,
                        )
                    continue
            else:
                if self._IMAGE_LOOKUP_FIRST:
                    img_entry = image_lookup.get(attr_num)
                    if img_entry and img_entry.get("url"):
                        url = img_entry["url"]
                        pv = img_entry.get("preview_url") or build_preview_url(attr_num, img_type)
                    else:
                        url = build_full_url(attr_num, img_type, post_slug)
                        pv = build_preview_url(attr_num, img_type, post_slug)
                        if self._LOG_SLUG_FALLBACK:
                            log.debug(
                                '[JoyReactor] slug-fallback',
                                url=url,
                                post_id=numeric_id,
                                attr=attr_num,
                            )
                else:
                    # For images: prefer constructed slug URL over HTML-extracted
                    # HTML extraction may return slug-less URLs which CDN serves
                    # at lower quality. Constructed URL with slug = best quality.
                    url = build_full_url(attr_num, img_type, post_slug)
                    pv = build_preview_url(attr_num, img_type, post_slug)

            if not preview_url:
                preview_url = pv

            contents.append(PostContent(
                id=attr_relay_id,
                url=url,
                preview_url=pv,
                content_type=content_type,
                width=width,
                height=height,
            ))

        # Mirror of the auth client merge: HTML can expose more images/videos
        # than the GraphQL attributes list. Dedup by attr_num.
        for attr_num, img_entry in image_lookup.items():
            if attr_num in seen_attr_nums:
                continue
            url = img_entry.get("url") if img_entry else None
            if not url:
                continue
            url_ext = (url.rsplit(".", 1)[-1] or "").lower()
            contents.append(PostContent(
                id=base64.b64encode(f"PostAttributePicture:{attr_num}".encode()).decode(),
                url=url,
                preview_url=img_entry.get("preview_url") or build_preview_url(attr_num, url_ext or "jpeg", post_slug),
                content_type="gif" if url_ext == "gif" else "image",
            ))

        for attr_num, video_entry in video_lookup.items():
            if attr_num in seen_attr_nums:
                continue
            video_url = video_entry.get("video_url") if video_entry else None
            if not video_url:
                continue
            contents.append(PostContent(
                id=base64.b64encode(f"PostAttributePicture:{attr_num}".encode()).decode(),
                url=video_url,
                preview_url=video_entry.get("poster_url") or build_preview_url(attr_num, "jpg", post_slug),
                content_type="video",
            ))

        return contents, preview_url