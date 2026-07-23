from dataclasses import dataclass, field
from datetime import datetime


@dataclass
class Tag:
    """JoyReactor tag."""
    id: str
    name: str
    category: str | None = None


@dataclass
class User:
    """JoyReactor user/author."""
    id: str
    username: str
    avatar_url: str | None = None


@dataclass
class PostContent:
    """Single file/content in a post (image, gif, video)."""
    id: str
    url: str                    # full-size URL (via image_url.py)
    preview_url: str            # preview URL
    content_type: str           # "image" | "gif" | "video"
    width: int | None = None
    height: int | None = None


@dataclass
class Post:
    """JoyReactor post (search result or detail)."""
    id: str                     # Relay ID (base64, e.g. "UG9zdDoxMjM0NQ==")
    numeric_id: int             # numeric ID (e.g. 12345)
    title: str | None = None
    text: str | None = None
    rating: int = 0
    tags: list[Tag] = field(default_factory=list)
    author: User | None = None
    created_at: datetime | None = None
    nsfw: bool = False
    file_count: int = 0
    file_previews: list[dict] = field(default_factory=list)
    preview_url: str | None = None
    file_url: str | None = None


@dataclass
class PostDetails:
    """Full post details with all contents/files."""
    post: Post
    contents: list[PostContent] = field(default_factory=list)


@dataclass
class SearchResult:
    """Paginated search results."""
    results: list[Post]
    total: int
    page: int = 1
    total_pages: int = 1
    query: str = ""
