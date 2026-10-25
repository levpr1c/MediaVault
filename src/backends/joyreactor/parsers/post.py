"""Post-node parsing for the authenticated JoyReactor client.

The auth client (client.py) parses GraphQL Post nodes with cleaned text
(attribute-insert placeholders and HTML tags stripped) and slug-based CDN
URLs; the anonymous client keeps the raw text. These helpers implement
the auth flavor on top of the shared parse_node_common().
"""

from app.logging_setup import get_logger

log = get_logger(__name__)

from ..models import Post
from ..transport import JoyReactorTransport, parse_node_common
from .image_url import (
    build_full_url,
    build_preview_url,
    build_video_poster_url,
    build_video_url,
    parse_relay_id,
)


def parse_post_node(node: dict) -> Post | None:
    """Parse a GraphQL Post node into a Post model (search result)."""
    if not node:
        return None
    common = parse_node_common(node, clean_text=True)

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
    )


def parse_search_post_node(client: JoyReactorTransport, node: dict) -> Post | None:
    """Parse a search Post node into a Post model (with file_previews)."""
    if not node:
        return None
    common = parse_node_common(node, clean_text=True)
    relay_id = common["relay_id"]
    numeric_id = common["numeric_id"]

    attributes = node.get("attributes", []) or []
    file_count = 0
    file_previews: list[dict] = []
    preview_url: str | None = None
    file_url: str | None = None

    # Build slug from tags+author for CDN URL construction.
    # Slug is required for correct CDN resolution — /pics/post/{slug}-{id}.{ext}
    slug = client._build_slug(Post(
        id=relay_id, numeric_id=numeric_id or 0,
        tags=common["tags"], author=common["author"],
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
                    log.debug(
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
        title=common["title"],
        text=common["text"],
        rating=common["rating"],
        tags=common["tags"],
        author=common["author"],
        created_at=common["created_at"],
        nsfw=common["nsfw"],
        file_count=file_count,
        file_previews=file_previews,
        preview_url=preview_url,
        file_url=file_url,
    )
