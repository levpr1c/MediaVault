"""Public GraphQL client for JoyReactor.
Uses the public GraphQL API without authentication.
Works for public posts; NSFW posts return None.
"""

import base64
import re

from .models import Post, PostDetails, SearchResult
from .parsers.image_url import build_full_url, build_preview_url, parse_relay_id
from .transport import JoyReactorTransport, build_search_query, parse_node_common

from app.logging_setup import get_logger

log = get_logger(__name__)


class JoyReactorGraphQLNoLogin(JoyReactorTransport):
    """Access JoyReactor public data via GraphQL API (no login required).

    Uses the public GraphQL API at api.joyreactor.cc/graphql.
    No authentication needed for public posts.
    NSFW posts return None from get_post().

    Usage:
        scraper = JoyReactorGraphQLNoLogin()
        post = await scraper.get_post(12345)
        results = await scraper.search("fate")
    """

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
            log.info('Post is NSFW — content requires auth', post_id=post_id)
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
        q, var_values = build_search_query(query, tag_names, username, page)

        data = await self._graphql(q, var_values)
        search = data.get("search", {})
        post_pager = search.get("postPager", {})
        total = post_pager.get("count", 0)
        raw_posts = post_pager.get("posts", [])

        posts: list[Post] = []
        for node in raw_posts:
            if not node:
                continue
            common = parse_node_common(node)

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
                id=common["relay_id"],
                numeric_id=common["numeric_id"],
                title=common["title"],
                text=common["text"],
                rating=common["rating"],
                tags=common["tags"],
                author=common["author"],
                created_at=common["created_at"],
                nsfw=common["nsfw"],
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
        common = parse_node_common(node)
        numeric_id = common["numeric_id"] or fallback_numeric_id

        post_slug = self._build_slug(Post(
            id=common["relay_id"], numeric_id=numeric_id,
            tags=common["tags"], author=common["author"],
        ))

        contents, preview_url = await self._build_post_contents(node, numeric_id, post_slug)

        post = Post(
            id=common["relay_id"],
            numeric_id=numeric_id,
            title=common["title"],
            text=common["text"],
            rating=common["rating"],
            tags=common["tags"],
            author=common["author"],
            created_at=common["created_at"],
            nsfw=common["nsfw"],
            file_count=len(contents),
            preview_url=preview_url,
        )

        return PostDetails(post=post, contents=contents)