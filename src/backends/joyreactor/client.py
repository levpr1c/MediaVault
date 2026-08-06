"""GraphQL client for JoyReactor API.

Provides authenticated access to JoyReactor's GraphQL API:
  - Login via login mutation → cookie session
  - Search posts, get post details, tag autocomplete
  - Rate limiting (500ms) + exponential backoff on 429
"""

import asyncio
import base64
import contextlib
import logging
import re
import time
from datetime import datetime

import httpx

from app.helpers import log_debug, log_debug_red, log_error

from .models import Post, PostContent, PostDetails, SearchResult, Tag, User
from .parsers.image_url import (
    build_full_url,
    build_preview_url,
    build_video_poster_url,
    build_video_url,
    parse_relay_id,
)

logger = logging.getLogger(__name__)

ENDPOINT = "https://api.joyreactor.cc/graphql"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/125.0.0.0 Safari/537.36"
)
MIN_INTERVAL = 0.5  # 500ms between requests
MAX_BACKOFF = 30  # max 30s exponential backoff


class AuthError(Exception):
    """Authentication failed or session expired."""


class RateLimitError(Exception):
    """HTTP 429 — too many requests."""


class GraphQLClient:
    """GraphQL client for JoyReactor API.

    Handles authentication, rate limiting, and response parsing.
    All API calls go through httpx.AsyncClient() which persists cookies.

    Usage:
        client = GraphQLClient(username="user", password="pass")
        await client.login()
        results = await client.search(query="fate")
    """

    def __init__(self, username: str = "", password: str = "", session: httpx.AsyncClient | None = None):
        self.username = username
        self.password = password
        self.session = session or self._create_session()
        self._token: str | None = None
        self._is_authenticated = bool(username and password)
        self._last_request_time: float = 0.0
        self._webm_url_cache: dict[int, list[dict]] = {}
        self._image_url_cache: dict[int, dict[int, dict]] = {}
        self._cache_ttl = 86400  # 24 hours in seconds
        self._cache_ts: dict[int, float] = {}  # post_id -> timestamp when cached

    @staticmethod
    def _create_session() -> httpx.AsyncClient:
        return httpx.AsyncClient(
            headers={
                "User-Agent": UA,
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            timeout=30,
        )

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
            log_error(
                "[JoyReactor] %s: %s: %r (cause: %s: %r)",
                ctx, type(exc).__name__, exc, type(cause).__name__, cause,
            )
        else:
            log_error(
                "[JoyReactor] %s: %s: %r",
                ctx, type(exc).__name__, exc,
            )

    async def _get_webm_content_urls(self, post_id: int) -> list[dict]:
        """Fetch all webm/video URLs from post HTML page.

        Caches results per post_id (key = numeric post_id).
        Falls back to empty list on any error — caller uses existing URL builders.

        Returns:
            List of dicts with keys: video_url, poster_url, attr_id.
            Each dict represents one video found on the page.
        """
        if post_id in self._webm_url_cache:
            if time.time() - self._cache_ts.get(post_id, 0) < self._cache_ttl:
                return self._webm_url_cache[post_id]
            # Expired — clear and refetch
            self._webm_url_cache.pop(post_id, None)
            self._image_url_cache.pop(post_id, None)
            self._cache_ts.pop(post_id, None)

        results: list[dict] = []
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

            _cdn = "https://img10.joyreactor.cc"

            # Только .webm/.mp4 из data-src: lazy-картинки тоже используют
            # data-src (их .jpg/.webp/.png URL не должны стать видео).
            video_urls_raw = [
                u for u in re.findall(r'data-src="([^"]*)"', html)
                if re.search(r'\.(?:webm|mp4)(?:\?|$)', u, re.IGNORECASE)
            ]
            if not video_urls_raw:
                video_urls_raw = [
                    u for u in re.findall(r'<source\s+[^>]*src="([^"]*)"', html)
                    if re.search(r'\.(?:webm|mp4)(?:\?|$)', u, re.IGNORECASE)
                ]
            poster_urls_raw = re.findall(r'poster="([^"]*)"', html)

            # Pair by position — poster list may be shorter than video list
            for idx, video_url_raw in enumerate(video_urls_raw):
                # Prepend CDN host to relative URLs
                if video_url_raw and not video_url_raw.startswith("http"):
                    video_url_raw = _cdn + video_url_raw

                # Get poster by same index, or None if poster list is shorter
                poster_url_raw = poster_urls_raw[idx] if idx < len(poster_urls_raw) else None
                if poster_url_raw and not poster_url_raw.startswith("http"):
                    poster_url_raw = _cdn + poster_url_raw

                # Extract attr_id from URL: ...-{attr_id}.webm or ...-{attr_id}.mp4
                attr_id = None
                if video_url_raw:
                    attr_match = re.search(r'-(\d+)\.\w+$', video_url_raw)
                    if attr_match:
                        attr_id = int(attr_match.group(1))

                # Derive poster from video URL if HTML had no poster attribute
                poster_url = poster_url_raw
                if video_url_raw and not poster_url and '/webm/' in video_url_raw and video_url_raw.endswith('.webm'):
                    poster_url = video_url_raw.replace('/webm/', '/static/', 1)
                    poster_url = poster_url.rsplit('.', 1)[0] + '.jpeg'
                elif video_url_raw and not poster_url and video_url_raw.endswith('.mp4'):
                    poster_url = video_url_raw.rsplit('.', 1)[0] + '.jpeg'

                results.append({
                    "video_url": video_url_raw,
                    "poster_url": poster_url,
                    "attr_id": attr_id,
                })

            # Also extract image URLs (with slug) from same HTML
            image_results: dict[int, dict] = {}
            img_full_urls = re.findall(
                r'<a[^>]*href="([^"]*pics/post/full/[^"]+\.(?:jpe?g|png|gif|webp))"', html
            )
            img_preview_urls = re.findall(
                r'<img[^>]*src="([^"]*pics/post/(?!full)[^"]+\.(?:jpe?g|png|gif|webp))"', html
            )
            for url in img_full_urls:
                if url and not url.startswith("http"):
                    url = _cdn + url
                m = re.search(r'-(\d+)\.\w+$', url)
                if m:
                    image_results.setdefault(int(m.group(1)), {})["url"] = url
            for url in img_preview_urls:
                if url and not url.startswith("http"):
                    url = _cdn + url
                m = re.search(r'-(\d+)\.\w+$', url)
                if m:
                    image_results.setdefault(int(m.group(1)), {})["preview_url"] = url
            self._image_url_cache[post_id] = image_results
            log_debug_red(
                "[JoyReactor] webm-экстракция поста %d: найдено URL=%s",
                post_id, [r["video_url"] for r in results],
            )

        except Exception as e:
            self.log_jr_error(f"_get_webm_content_urls(post_id={post_id})", e)

        self._cache_ts[post_id] = time.time()
        self._webm_url_cache[post_id] = results
        return results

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

    # ─── Auth ───

    async def login(self) -> bool:
        """Authenticate via GraphQL login mutation.

        Sends: mutation login(name, password) { me { username token } }
        Server responds with Set-Cookie header (handled by Client).

        Returns:
            True if login succeeded, False otherwise.
        """
        if not self.username or not self.password:
            logger.warning("Login attempted without credentials")
            return False

        query = """
        mutation Login($name: String!, $password: String!) {
            login(name: $name, password: $password) {
                me {
                    username
                    token
                }
            }
        }
        """
        try:
            data = await self._raw_query(query, {"name": self.username, "password": self.password}, _no_retry=True)
            me = (data.get("login") or {}).get("me") or {}
            if me.get("username"):
                self._token = me.get("token")
                self._is_authenticated = True
                logger.info("Logged in as %s", me["username"])
                return True
            errors = data.get("errors", [])
            if errors:
                logger.error("Login failed: errors=%r (type=%s)", errors, type(errors).__name__)
            else:
                logger.error(
                    "Login failed: errors=%r (type=%s) — сервер вернул me=%r без ошибок (data=%r)",
                    errors, type(errors).__name__, data.get("login", {}).get("me"), data,
                )
            return False
        except httpx.HTTPError as e:
            self.log_jr_error("login", e)
            return False

    async def _ensure_auth(self):
        """Ensure session is still valid; re-login if needed."""
        if not self._is_authenticated:
            if not await self.login():
                raise AuthError("Not authenticated and login failed")
            return
        # Probe with me() — if 401, re-login
        try:
            me = await self._raw_query("query Me { me { id } }", {}, _no_retry=True)
            if me.get("me") is None:
                logger.info("Session expired, re-logging...")
                self._is_authenticated = False
                if not await self.login():
                    raise AuthError("Re-login failed")
        except httpx.HTTPStatusError as e:
            if e.response.status_code in (401, 403):
                logger.info("Session expired (HTTP %d), re-logging...", e.response.status_code)
                self._is_authenticated = False
                if not await self.login():
                    raise AuthError(f"Re-login failed after HTTP {e.response.status_code}") from e
            else:
                self.log_jr_error("_ensure_auth", e)
                raise

    # ─── Rate Limiting ───

    async def _rate_limit(self):
        """Ensure minimum interval between requests (500ms)."""
        now = time.monotonic()
        elapsed = now - self._last_request_time
        if elapsed < MIN_INTERVAL:
            await asyncio.sleep(MIN_INTERVAL - elapsed)
        self._last_request_time = time.monotonic()

    # ─── Core Request ───

    async def _raw_query(self, query: str, variables: dict[str, str | list[str] | None], _no_retry: bool = False) -> dict:
        """Execute a raw GraphQL query and return the data dict.

        Args:
            query: GraphQL query/mutation string.
            variables: Variables dict.
            _no_retry: Skip auth ensure and retry logic (for login itself).

        Returns:
            The 'data' portion of the GraphQL response.

        Raises:
            RateLimitError: On HTTP 429 after max backoff.
            AuthError: On auth failure.
            httpx.HTTPError: On network errors.
        """
        if not _no_retry:
            await self._ensure_auth()

        await self._rate_limit()

        payload = {"query": query, "variables": variables}
        backoff = 1

        for attempt in range(6):  # max 5 retries
            try:
                resp = await self.session.post(ENDPOINT, json=payload)

                if resp.status_code == 429:
                    if attempt < 5:
                        logger.warning("Rate limited (429), backoff %ds", backoff)
                        await asyncio.sleep(backoff)
                        backoff = min(backoff * 2, MAX_BACKOFF)
                        continue
                    raise RateLimitError("Rate limited after 5 retries")

                resp.raise_for_status()

                body = resp.json()
                if "errors" in body and not _no_retry:
                    # Check if auth-related error
                    for err in body.get("errors", []):
                        msg = err.get("message", "") or ""
                        if "login" in msg.lower() or "auth" in msg.lower() or "session" in msg.lower():
                            logger.warning(
                                "Auth error in response: %s (err=%r, type=%s)",
                                msg, err, type(err).__name__,
                            )
                            self._is_authenticated = False
                            await self._ensure_auth()
                            continue  # retry after re-auth
                        if not msg:
                            # Empty message: cannot classify, but record repr+type
                            logger.warning(
                                "Auth error in response: empty message, err=%r (type=%s)",
                                err, type(err).__name__,
                            )

                return body.get("data", {})

            except httpx.HTTPStatusError as e:
                if e.response.status_code == 429 and attempt < 5:
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2, MAX_BACKOFF)
                    continue
                raise

        return {}  # unreachable but satisfies mypy

    async def _query(self, query: str, variables: dict[str, str | list[str] | None] | None = None) -> dict:
        """Execute a GraphQL query with auth and error handling.

        Returns the 'data' portion of the response.
        """
        return await self._raw_query(query, variables or {})

    # ─── Public API Methods ───

    async def search(
        self,
        query: str = "",
        tag_names: list[str] | None = None,
        username: str = "",
        page: int = 1,
    ) -> SearchResult:
        """Search posts by query, tags, and/or author.

        Args:
            query: Free text search query.
            tag_names: Filter by tag names.
            username: Filter by author username.
            page: Page number (1-based, 10 posts per page).

        Returns:
            SearchResult with matched posts.
        """
        var_names = ["$query: String!", "$page: Int"]
        var_pairs = ["query: $query"]
        var_values: dict[str, str | int | list[str] | None] = {"query": query or "", "page": page}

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
                                image {{ id width height type hasVideo }}
                            }}
                        }}
                    }}
                }}
                tags {{ id name }}
            }}
        }}
        """
        data = await self._raw_query(q, var_values)

        search = data.get("search", {})
        post_pager = search.get("postPager", {})
        total = post_pager.get("count", 0)
        raw_posts = post_pager.get("posts", [])

        posts = [self._parse_search_post_node(p) for p in raw_posts if p]
        posts = [p for p in posts if p is not None]

        return SearchResult(
            results=posts,
            total=total or len(posts),
            page=page,
            query=query,
        )

    def _parse_search_post_node(self, node: dict) -> Post | None:
        """Parse a search Post node into a Post model."""
        if not node:
            return None

        relay_id = node.get("id", "")
        try:
            _, numeric_id = parse_relay_id(relay_id)
        except ValueError:
            numeric_id = 0

        text = node.get("text", "") or ""
        clean = re.sub(r'&attribute_insert_\d+&|<[^>]+>', '', text).strip()
        title = clean[:100] if clean else None
        text = clean

        tags: list[Tag] = []
        for pt in node.get("postTags", []) or []:
            t = pt.get("tag")
            if t:
                tags.append(Tag(
                    id=t.get("id", ""),
                    name=t.get("name", ""),
                ))

        author: User | None = None
        u = node.get("user")
        if u:
            author = User(id=u.get("id", ""), username=u.get("username", ""))

        created_at: datetime | None = None
        dt_str = node.get("createdAt")
        if dt_str:
            with contextlib.suppress(ValueError, TypeError):
                created_at = datetime.fromisoformat(dt_str.replace("Z", "+00:00"))

        attributes = node.get("attributes", []) or []
        file_count = 0
        file_previews: list[dict] = []
        preview_url: str | None = None
        file_url: str | None = None

        # Build slug from tags+author for CDN URL construction.
        # Slug is required for correct CDN resolution — /pics/post/{slug}-{id}.{ext}
        slug = self._build_slug(Post(
            id=relay_id, numeric_id=numeric_id or 0,
            tags=tags, author=author,
        ))

        # ── First pass: count all images, set preview_url/file_url from first valid ──
        for attr in attributes:
            img = attr.get("image") or {}
            if not img:
                continue
            file_count += 1
            attr_id = attr.get("id")
            if not attr_id:
                continue
            if preview_url and file_url:
                continue
            try:
                _, attr_num = parse_relay_id(attr_id)
                img_type = img.get("type", "jpeg")
                if img_type.lower() in ("mp4", "webm"):
                    if not preview_url:
                        preview_url = build_video_poster_url(attr_num, slug)
                    if not file_url:
                        # Search не делает HTML-экстракцию: видео-слот остаётся
                        # без file_url, URL видео доступен в file_previews.
                        log_debug(
                            "[JoyReactor] _parse_search_post_node: видео attr_num=%d не получил file_url (search)",
                            attr_num,
                        )
                        file_url = None
                else:
                    if not preview_url:
                        preview_url = build_preview_url(attr_num, img_type, slug)
                    if not file_url:
                        file_url = build_full_url(attr_num, img_type, slug)
            except ValueError:
                continue

        # ── Second pass: build file_previews list ──
        for attr in attributes:
            img = attr.get("image") or {}
            if not img:
                continue
            attr_id = attr.get("id")
            if not attr_id:
                continue
            try:
                _, attr_num = parse_relay_id(attr_id)
                img_type = img.get("type", "jpeg")
                width = img.get("width")
                height = img.get("height")
                if img_type.lower() in ("mp4", "webm"):
                    # Видео живёт в /pics/post/webm/, а не /full/ —
                    # build_full_url для webm/mp4 даёт битый URL (404).
                    file_previews.append({
                        "url": build_video_url(attr_num, slug),
                        "preview_url": build_video_poster_url(attr_num, slug),
                        "type": "video",
                        "width": width,
                        "height": height,
                    })
                else:
                    file_previews.append({
                        "url": build_full_url(attr_num, img_type, slug),
                        "preview_url": build_preview_url(attr_num, img_type, slug),
                        "type": "image",
                        "width": width,
                        "height": height,
                    })
            except ValueError:
                continue

        return Post(
            id=relay_id,
            numeric_id=numeric_id,
            title=title,
            text=text,
            rating=node.get("rating", 0) or 0,
            tags=tags,
            author=author,
            created_at=created_at,
            nsfw=node.get("nsfw", False),
            file_count=file_count,
            file_previews=file_previews,
            preview_url=preview_url,
            file_url=file_url,
        )

    async def get_post(self, post_id: str) -> PostDetails | None:
        """Get full post details by ID (Relay ID or numeric).

        Args:
            post_id: Post ID — can be Relay ID ("UG9zdDoxMjM0NQ==") or numeric string.

        Returns:
            PostDetails with all contents, or None if not found.
        """
        # Normalize to Relay ID — extract numeric ID from URL or raw numeric
        url_match = re.search(r'/post/(\d+)', post_id)
        if url_match:
            post_id = url_match.group(1)

        if post_id.isdigit():
            encoded = base64.b64encode(f"Post:{post_id}".encode()).decode()
            relay_id = encoded
        else:
            relay_id = post_id

        q = """
        query Post($id: ID!) {
            node(id: $id) {
                ... on Post {
                    id
                    text
                    rating
                    createdAt
                    nsfw
                    unsafe
                    commentsCount
                    user { id username }
                    postTags { tag { id name nsfw } }
                    attributes {
                        ... on PostAttributePicture {
                            id
                            image { id width height type }
                        }
                    }
                }
            }
        }
        """
        data = await self._query(q, {"id": relay_id})
        node = data.get("node")
        if not node:
            return None

        post, contents = await self._parse_post_node_full(node)
        if post is None:
            return None
        return PostDetails(post=post, contents=contents)

    async def tag_autocomplete(self, mask: str) -> list[str]:
        """Get tag suggestions for autocomplete.

        Args:
            mask: Partial tag name to match.

        Returns:
            List of matching tag names.
        """
        q = """
        query TagAutocomplete($mask: String!) {
            tagAutocomplete(mask: $mask)
        }
        """
        data = await self._query(q, {"mask": mask})
        return data.get("tagAutocomplete", []) or []

    async def me(self) -> User | None:
        """Get current authenticated user info.

        Returns:
            User object for the logged-in user, or None if not logged in.
        """
        q = """
        query Me {
            me {
                id
                username
                avatarUrl
            }
        }
        """
        try:
            data = await self._query(q)
            u = data.get("me")
            if u:
                return User(
                    id=u.get("id", ""),
                    username=u.get("username", ""),
                    avatar_url=u.get("avatarUrl"),
                )
        except AuthError:
            pass
        return None

    async def get_user_posts(self, username: str, page: int = 1) -> SearchResult:
        """Get posts by a specific user.

        Args:
            username: Username to search.
            page: Page number (1-based, 10 posts per page).

        Returns:
            SearchResult with user's posts.
        """
        return await self.search(username=username, page=page)

    async def get_tag_posts(self, tag_name: str, page: int = 1) -> SearchResult:
        """Get posts by tag.

        Args:
            tag_name: Tag name to search.
            page: Page number (1-based, 10 posts per page).

        Returns:
            SearchResult with tagged posts.
        """
        return await self.search(tag_names=[tag_name], page=page)

    # ─── Response Parsing ───

    def _parse_post_node(self, node: dict) -> Post | None:
        """Parse a GraphQL Post node into a Post model (search result)."""
        if not node:
            return None

        relay_id = node.get("id", "")
        try:
            _, numeric_id = parse_relay_id(relay_id)
        except ValueError:
            numeric_id = 0

        text = node.get("text", "") or ""
        clean = re.sub(r'&attribute_insert_\d+&|<[^>]+>', '', text).strip()
        title = clean[:100] if clean else None
        text = clean

        # Tags
        tags: list[Tag] = []
        for pt in node.get("postTags", []) or []:
            t = pt.get("tag")
            if t:
                tags.append(Tag(
                    id=t.get("id", ""),
                    name=t.get("name", ""),
                ))

        # Author
        author: User | None = None
        u = node.get("user")
        if u:
            author = User(
                id=u.get("id", ""),
                username=u.get("username", ""),
            )

        # Date
        created_at: datetime | None = None
        dt_str = node.get("createdAt")
        if dt_str:
            with contextlib.suppress(ValueError, TypeError):
                created_at = datetime.fromisoformat(dt_str.replace("Z", "+00:00"))

        attributes = node.get("attributes", []) or []
        file_count = 0
        preview_url: str | None = None
        for attr in attributes:
            img = attr.get("image") or {}
            if img:
                file_count += 1
                if not preview_url:
                    attr_id = attr.get("id")
                    if attr_id:
                        try:
                            _, attr_num = parse_relay_id(attr_id)
                            img_type = img.get("type", "jpeg")
                            if img_type.lower() in ("mp4", "webm"):
                                preview_url = None
                            else:
                                preview_url = build_preview_url(attr_num, img_type)
                        except ValueError:
                            pass

        return Post(
            id=relay_id,
            numeric_id=numeric_id,
            title=title,
            text=text,
            rating=node.get("rating", 0) or 0,
            tags=tags,
            author=author,
            created_at=created_at,
            nsfw=node.get("nsfw", False),
            file_count=file_count,
            preview_url=preview_url,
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

    async def _parse_post_node_full(self, node: dict) -> tuple[Post | None, list[PostContent]]:
        post = self._parse_post_node(node)
        if not post:
            return None, []

        attributes = node.get("attributes", []) or []
        contents: list[PostContent] = []

        # Fetch all video URLs once, build lookup by attr_num
        webm_entries = await self._get_webm_content_urls(post.numeric_id)
        video_lookup: dict[int, dict] = {}
        for entry in webm_entries:
            aid = entry.get("attr_id")
            if aid is not None:
                video_lookup[aid] = entry

        image_lookup = await self._get_image_content_urls(post.numeric_id)

        # Build slug from tags+author for URL fallback
        post_slug = self._build_slug(post)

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
            elif img_type.lower() in ("mp4", "webm"):
                content_type = "video"
                video_entry = video_lookup.get(attr_num)
                if video_entry and video_entry.get("video_url"):
                    url = video_entry["video_url"]
                    pv = video_entry.get("poster_url") or build_preview_url(attr_num, "jpg")
                else:
                    # Пропуск слота: slug-fallback для webm/mp4 даёт битый URL
                    # (видео живёт в /pics/post/webm/, а не /pics/post/full/).
                    if video_entry is None:
                        logger.warning(
                            "No video URL found for attr_num=%d in post %s (type=%s) — пропуск слота: "
                            "attr_num отсутствует в video_lookup (причина: missing)",
                            attr_num, post.numeric_id, img_type,
                        )
                    else:
                        logger.warning(
                            "No video URL found for attr_num=%d in post %s (type=%s) — пропуск слота: "
                            "video_url пуст или отсутствует, entry=%r (причина: empty video_url)",
                            attr_num, post.numeric_id, img_type, video_entry,
                        )
                    continue
            else:
                # For images: prefer constructed slug URL over HTML-extracted
                # HTML extraction may return slug-less URLs which CDN serves
                # at lower quality. Constructed URL with slug = best quality.
                url = build_full_url(attr_num, img_type, post_slug)
                pv = build_preview_url(attr_num, img_type, post_slug)

            content = PostContent(
                id=attr_relay_id,
                url=url,
                preview_url=pv,
                content_type=content_type,
                width=width,
                height=height,
            )
            contents.append(content)

        # Merge HTML-extracted media that the GraphQL attributes list did not
        # expose: the post HTML can contain more images/videos than the API
        # node reports. Dedup by attr_num via seen_attr_nums.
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

        post.file_count = len(contents)
        return post, contents
