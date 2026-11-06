"""GraphQL client for JoyReactor API.

Provides authenticated access to JoyReactor's GraphQL API:
  - Login via login mutation → cookie session
  - Search posts, get post details, tag autocomplete
  - Rate limiting (500ms) + exponential backoff on 429
"""

import asyncio
import base64
import re

import httpx

from app.logging_setup import get_logger

log = get_logger(__name__)

from .html_extractor import _IMG_FULL_URL_RE_AUTH
from .models import Post, PostContent, PostDetails, SearchResult, User
from .parsers.image_url import build_full_url
from .parsers.post import parse_post_node, parse_search_post_node
from .transport import (
    ENDPOINT,
    MAX_BACKOFF,
    UA,
    AuthError,
    JoyReactorTransport,
    RateLimitError,
    build_search_query,
)

__all__ = ["GraphQLClient", "build_full_url"]


class GraphQLClient(JoyReactorTransport):
    """GraphQL client for JoyReactor API.

    Handles authentication, rate limiting, and response parsing.
    All API calls go through httpx.AsyncClient() which persists cookies.

    Usage:
        client = GraphQLClient(username="user", password="pass")
        await client.login()
        results = await client.search(query="fate")
    """

    _SESSION_HEADERS = {
        "User-Agent": UA,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    _VIDEO_SOURCE_FALLBACK = True
    _MP4_POSTER_STATIC = False
    _IMAGE_FULL_URL_RE = _IMG_FULL_URL_RE_AUTH
    _HANDLE_PROTOCOL_RELATIVE = False
    _IMAGE_LOOKUP_FIRST = False
    _LOG_SLUG_FALLBACK = False
    _VIDEO_POSTER_FALLBACK_JPG = True

    def __init__(self, username: str = "", password: str = "", session: httpx.AsyncClient | None = None):
        super().__init__(session=session)
        self.username = username
        self.password = password
        self._token: str | None = None
        self._is_authenticated = bool(username and password)

    def _log_html_extract_error(self, post_id: int, exc: Exception) -> None:
        """Log a webm-extraction failure (auth flavor: log_jr_error)."""
        self.log_jr_error(f"_get_webm_content_urls(post_id={post_id})", exc)

    # ─── Auth ───

    async def login(self) -> bool:
        """Authenticate via GraphQL login mutation.

        Sends: mutation login(name, password) { me { username token } }
        Server responds with Set-Cookie header (handled by Client).

        Returns:
            True if login succeeded, False otherwise.
        """
        if not self.username or not self.password:
            log.warning('Login attempted without credentials')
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
                log.info('Logged in as', username=me['username'])
                return True
            errors = data.get("errors", [])
            if errors:
                log.error('Login failed', errors=errors, type=type(errors).__name__)
            else:
                log.error(
                    'Login failed — сервер вернул me без ошибок',
                    errors=errors,
                    type=type(errors).__name__,
                    me=data.get('login', {}).get('me'),
                    data=data,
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
                log.info('Session expired, re-logging...')
                self._is_authenticated = False
                if not await self.login():
                    raise AuthError("Re-login failed")
        except httpx.HTTPStatusError as e:
            if e.response.status_code in (401, 403):
                log.info('Session expired, re-logging...', status=e.response.status_code)
                self._is_authenticated = False
                if not await self.login():
                    raise AuthError(f"Re-login failed after HTTP {e.response.status_code}") from e
            else:
                self.log_jr_error("_ensure_auth", e)
                raise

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
                        log.warning('Rate limited (429), backing off', backoff_s=backoff)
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
                            log.warning(
                                'Auth error in response',
                                message=msg,
                                err=err,
                                type=type(err).__name__,
                            )
                            self._is_authenticated = False
                            await self._ensure_auth()
                            continue  # retry after re-auth
                        if not msg:
                            # Empty message: cannot classify, but record repr+type
                            log.warning(
                                'Auth error in response: empty message',
                                err=err,
                                type=type(err).__name__,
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
        q, var_values = build_search_query(query, tag_names, username, page, has_video=True)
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
        return parse_search_post_node(self, node)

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
        return parse_post_node(node)

    async def _parse_post_node_full(self, node: dict) -> tuple[Post | None, list[PostContent]]:
        post = self._parse_post_node(node)
        if not post:
            return None, []

        contents, _ = await self._build_post_contents(node, post.numeric_id, self._build_slug(post))

        post.file_count = len(contents)
        return post, contents