"""Public GraphQL client for JoyReactor.
Uses the public GraphQL API without authentication.
Works for public posts; NSFW posts return None.
"""

import base64
import contextlib
import logging
import re
import time
from datetime import datetime

import httpx

from app.helpers import log_debug_red

from .models import Post, PostContent, PostDetails, SearchResult, Tag, User
from .parsers.image_url import build_full_url, build_preview_url, parse_relay_id

logger = logging.getLogger(__name__)

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/125.0.0.0 Safari/537.36"
)
DEFAULT_TIMEOUT = 30


class JoyReactorGraphQLNoLogin:
    """Access JoyReactor public data via GraphQL API (no login required).

    Uses the public GraphQL API at api.joyreactor.cc/graphql.
    No authentication needed for public posts.
    NSFW posts return None from get_post().

    Usage:
        scraper = JoyReactorGraphQLNoLogin()
        post = await scraper.get_post(12345)
        results = await scraper.search("fate")
    """

    GRAPHQL_ENDPOINT = "https://api.joyreactor.cc/graphql"

    def __init__(self, session: httpx.AsyncClient | None = None, timeout: int = DEFAULT_TIMEOUT):
        self.session = session or self._create_session(timeout=timeout)
        self._webm_url_cache: dict[int, list[dict]] = {}
        self._image_url_cache: dict[int, dict[int, dict]] = {}
        self._cache_ttl = 86400  # 24 hours in seconds
        self._cache_ts: dict[int, float] = {}  # post_id -> timestamp when cached

    @staticmethod
    def _create_session(timeout: int = DEFAULT_TIMEOUT) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json, text/plain, */*",
                "Accept-Language": "ru-RU,ru;q=0.8,en-US;q=0.5,en;q=0.3",
                "Content-Type": "application/json",
            },
            timeout=timeout,
        )

    async def _graphql(self, query: str, variables: dict) -> dict:
        """Execute a GraphQL query and return the data dict."""
        payload = {"query": query, "variables": variables}
        logger.debug("POST %s vars=%r", self.GRAPHQL_ENDPOINT, variables)
        resp = await self.session.post(self.GRAPHQL_ENDPOINT, json=payload)
        resp.raise_for_status()
        data = resp.json()
        if "errors" in data:
            logger.warning("GraphQL errors: %s", data["errors"])
        return data.get("data", {})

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
                "User-Agent": USER_AGENT,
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
            video_urls = [
                u for u in re.findall(r'data-src="([^"]*)"', html)
                if re.search(r'\.(?:webm|mp4)(?:\?|$)', u, re.IGNORECASE)
            ]
            poster_urls = re.findall(r'poster="([^"]*)"', html)

            for i, video_url_raw in enumerate(video_urls):
                # Prepend CDN to relative URLs
                video_url = video_url_raw if video_url_raw.startswith("http") else _cdn + video_url_raw

                # Pair poster by position; fall back to None
                poster_url_raw = poster_urls[i] if i < len(poster_urls) else None
                poster_url = None
                if poster_url_raw:
                    poster_url = poster_url_raw if poster_url_raw.startswith("http") else _cdn + poster_url_raw

                # Derive poster from video URL if no poster attribute
                if video_url and not poster_url:
                    if '/webm/' in video_url and video_url.endswith('.webm'):
                        poster_url = video_url.replace('/webm/', '/static/', 1)
                        poster_url = poster_url.rsplit('.', 1)[0] + '.jpeg'
                    elif '/mp4/' in video_url and video_url.endswith('.mp4'):
                        poster_url = video_url.replace('/mp4/', '/static/', 1)
                        poster_url = poster_url.rsplit('.', 1)[0] + '.jpeg'

                # Extract attr_id from URL (matches GraphQL attribute.id)
                attr_id_match = re.search(r'-(\d+)\.\w+$', video_url)
                attr_id = int(attr_id_match.group(1)) if attr_id_match else None

                result.append({
                    "video_url": video_url,
                    "poster_url": poster_url,
                    "attr_id": attr_id,
                })

            # Also extract image URLs (with slug) from same HTML.
            image_results: dict[int, dict] = {}
            img_full_urls = re.findall(
                r'(?:<a[^>]*href|<img[^>]*(?:data-src|src))="'
                r'([^"]*pics/post/full/[^"]+\.(?:jpe?g|png|gif|webp))"',
                html,
            )
            img_preview_urls = re.findall(
                r'<img[^>]*src="([^"]*pics/post/(?!full)[^"]+\.(?:jpe?g|png|gif|webp))"', html
            )
            for url in img_full_urls:
                # Protocol-relative URL (//img...): prepend https:, NOT _cdn,
                # otherwise we get a doubled host (https://img...//img...).
                if url.startswith("//"):
                    url = "https:" + url
                elif url and not url.startswith("http"):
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
                post_id, [r["video_url"] for r in result],
            )

        except Exception as e:
            log_debug_red(
                "[JoyReactor] webm-экстракция поста %d упала: %s (%s)",
                post_id, type(e).__name__, e,
            )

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

    # ─── Public API ───

    async def get_post(self, post_id: str | int) -> PostDetails | None:
        """Fetch a single post via public GraphQL API.

        Args:
            post_id: Numeric post ID, string numeric, or URL (e.g. "https://joyreactor.cc/post/12345").

        Returns:
            PostDetails with all images, or None if post not found / NSFW.
        """
        # Extract numeric ID from URL if needed
        post_id_str = str(post_id)
        url_match = re.search(r'/post/(\d+)', post_id_str)
        if url_match:
            post_id_str = url_match.group(1)
            post_id = int(post_id_str)

        # Convert numeric ID to Relay ID
        encoded = base64.b64encode(f"Post:{post_id}".encode()).decode()

        # Note: public API doesn't support 'title', 'images', 'avatarUrl'
        # Use same fields as search query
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
        data = await self._graphql(q, {"id": encoded})
        node = data.get("node")
        if not node:
            return None

        if node.get("nsfw", False):
            logger.info("Post %d is NSFW — content requires auth", post_id)
            return None

        return await self._parse_post_node_full(node, int(post_id))

    async def search(self, query: str = "", tag_names: list[str] | None = None,
               username: str = "", page: int = 1) -> SearchResult:
        """Search posts by query, tags, and/or author via public GraphQL API.

        Args:
            query: Search query string.
            tag_names: Optional list of tag names to filter by.
            username: Optional author username to filter by.
            page: Page number (1-based, 10 posts per page).

        Returns:
            SearchResult with matched posts.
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
                                image {{ id width height type }}
                            }}
                        }}
                    }}
                }}
                tags {{ id name }}
            }}
        }}
        """

        data = await self._graphql(q, var_values)
        search = data.get("search", {})
        post_pager = search.get("postPager", {})
        total = post_pager.get("count", 0)
        raw_posts = post_pager.get("posts", [])

        posts: list[Post] = []
        for node in raw_posts:
            if not node:
                continue
            relay_id = node.get("id", "")
            try:
                _, numeric_id = parse_relay_id(relay_id)
            except ValueError:
                numeric_id = 0

            text = node.get("text", "") or ""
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

            file_count = 0
            preview_url: str | None = None
            file_url: str | None = None
            for attr in node.get("attributes", []) or []:
                # Public API doesn't include __typename; all attrs are PostAttributePicture
                img = attr.get("image") or {}
                if img:
                    file_count += 1
                    if not preview_url or not file_url:
                        attr_id = attr.get("id")
                        if attr_id:
                            try:
                                _, attr_num = parse_relay_id(attr_id)
                                img_type = img.get("type", "jpeg")
                                if img_type.lower() in ("mp4", "webm"):
                                    if not preview_url:
                                        preview_url = None
                                    if not file_url:
                                        file_url = None
                                else:
                                    if not preview_url:
                                        preview_url = build_preview_url(attr_num, img_type)
                                    if not file_url:
                                        file_url = build_full_url(attr_num, img_type)
                            except ValueError:
                                pass

            posts.append(Post(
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
                file_url=file_url,
            ))

        return SearchResult(
            results=posts,
            total=total or len(posts),
            page=page,
            query=query,
        )

    # ─── Internal: Parse GraphQL node ───

    async def _parse_post_node_full(self, node: dict, fallback_numeric_id: int = 0) -> PostDetails | None:
        """Parse a GraphQL Post node into Post + contents.

        Uses 'attributes' (PostAttributePicture) instead of 'images'
        because the public API doesn't support the 'images' field.
        """
        relay_id = node.get("id", "")
        try:
            _, numeric_id = parse_relay_id(relay_id)
        except ValueError:
            numeric_id = fallback_numeric_id

        text = node.get("text", "") or ""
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

        rating = node.get("rating", 0) or 0

        # Parse images from attributes (PostAttributePicture)
        contents: list[PostContent] = []
        preview_url: str | None = None

        # Fetch video URLs once for the entire post (not per-attribute)
        webm_entries = await self._get_webm_content_urls(numeric_id)
        video_lookup: dict[int, dict] = {e["attr_id"]: e for e in webm_entries if e.get("attr_id") is not None}

        image_lookup = await self._get_image_content_urls(numeric_id)

        post_slug = self._build_slug(Post(
            id=relay_id, numeric_id=numeric_id, tags=tags, author=author,
        ))

        # Dedup guard for the HTML merge below: attr_nums already emitted here
        seen_attr_nums: set[int] = set()

        for attr in node.get("attributes", []) or []:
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
                    log_debug_red(
                        '[JoyReactor] slug-fallback url=%s post_id=%s attr=%s',
                        url, numeric_id, attr_num,
                    )
            elif img_type.lower() in ("mp4", "webm"):
                content_type = "video"
                entry = video_lookup.get(attr_num)
                if entry and entry.get("video_url"):
                    url = entry["video_url"]
                    pv = entry["poster_url"] or build_preview_url(attr_num, img_type)
                else:
                    # Пропуск слота: slug-fallback для webm/mp4 даёт битый URL
                    # (видео живёт в /pics/post/webm/, а не /pics/post/full/).
                    if entry is None:
                        logger.warning(
                            "No video URL found for attr_num=%d in post %s (type=%s) — пропуск слота: "
                            "attr_num отсутствует в video_lookup (причина: missing)",
                            attr_num, numeric_id, img_type,
                        )
                    else:
                        logger.warning(
                            "No video URL found for attr_num=%d in post %s (type=%s) — пропуск слота: "
                            "video_url пуст или отсутствует, entry=%r (причина: empty video_url)",
                            attr_num, numeric_id, img_type, entry,
                        )
                    continue
            else:
                img_entry = image_lookup.get(attr_num)
                if img_entry and img_entry.get("url"):
                    url = img_entry["url"]
                    pv = img_entry.get("preview_url") or build_preview_url(attr_num, img_type)
                else:
                    url = build_full_url(attr_num, img_type, post_slug)
                    pv = build_preview_url(attr_num, img_type, post_slug)
                    log_debug_red(
                        '[JoyReactor] slug-fallback url=%s post_id=%s attr=%s',
                        url, numeric_id, attr_num,
                    )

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

        post = Post(
            id=relay_id,
            numeric_id=numeric_id,
            title=title,
            text=text,
            rating=rating,
            tags=tags,
            author=author,
            created_at=created_at,
            nsfw=node.get("nsfw", False),
            file_count=len(contents),
            preview_url=preview_url,
        )

        return PostDetails(post=post, contents=contents)
