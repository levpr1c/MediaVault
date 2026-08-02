"""URL construction for JoyReactor images and videos.

Images (jpeg/png/gif/webp):
  https://img10.joyreactor.cc/pics/post/full/-<attr_id>.<ext>   (full size)
  https://img10.joyreactor.cc/pics/post/-<attr_id>.<ext>        (preview)

Videos (webm/mp4) follow their own CDN pattern:
  https://img10.joyreactor.cc/pics/post/webm/{slug}-{attr_id}.webm   (video file)
  https://img10.joyreactor.cc/pics/post/static/{slug}-{attr_id}.jpeg (poster)

The slug is derived from tags+author but is unreliable to construct
(garbage slug → 404), so client.py: _get_webm_content_urls() fetches
the post HTML and extracts data-src and poster via re.search() as the
authoritative source. build_video_url()/build_video_poster_url() are
used for search-result slots where HTML extraction is not available.

The API returns attr.id (numeric) and image.type (MIME type like "jpeg").
"""

import base64

# MIME type → file extension mapping
EXT_MAP: dict[str, str] = {
    "jpeg": "jpg",
    "jpg": "jpg",
    "png": "png",
    "gif": "gif",
    "webp": "webp",
    "webm": "webm",
    "mp4": "mp4",
}

IMAGE_HOST = "https://img10.joyreactor.cc"


def build_video_poster_url(attr_id: int, slug: str = "") -> str:
    """Build poster (preview) URL for video/webm attachments.

    Videos don't have direct preview images in the CDN.
    The poster is a static JPEG generated from the video.

    Pattern: https://img10.joyreactor.cc/pics/post/static/{slug}-{attr_id}.jpeg

    Args:
        attr_id: Numeric attachment ID from API (attr.id).
        slug: CDN slug derived from author+tags (e.g. "Beerka762-Эротика").
              When empty, produces ``-{attr_id}.jpeg`` (backward compatible).

    Returns:
        Poster (preview) URL for the video.
    """
    slug_part = f"{slug}-" if slug else "-"
    return f"{IMAGE_HOST}/pics/post/static/{slug_part}{attr_id}.jpeg"


def build_video_url(attr_id: int, slug: str, fmt: str = "webm") -> str:
    """Build video file URL (webm/mp4) for the JoyReactor CDN.

    Videos live under /pics/post/webm/, NOT /pics/post/full/ — using
    build_full_url() for a video slot produces a guaranteed 404.

    Pattern: https://img10.joyreactor.cc/pics/post/webm/{slug}-{attr_id}.{fmt}

    Args:
        attr_id: Numeric attachment ID from API (attr.id).
        slug: CDN slug derived from author+tags (e.g. "Beerka762-Эротика").
              When empty, produces ``-{attr_id}.{fmt}`` (backward compatible).
        fmt: File extension — "webm" (default) or "mp4".

    Returns:
        Video file URL on the CDN.
    """
    slug_part = f"{slug}-" if slug else "-"
    return f"{IMAGE_HOST}/pics/post/webm/{slug_part}{attr_id}.{fmt}"


def build_full_url(attr_id: int, image_type: str, slug: str = "") -> str:
    """Build full-size image URL from attachment ID, MIME type, and optional CDN slug.

    Args:
        attr_id: Numeric attachment ID from API (attr.id).
        image_type: MIME type string (e.g. "jpeg", "png", "gif").
        slug: CDN slug derived from author+tags (e.g. "Beerka762-Эротика").
              When empty, produces ``-{attr_id}.{ext}`` (backward compatible).

    Returns:
        Full URL to the image file.
    """
    ext = EXT_MAP.get(image_type.lower(), image_type.lower())
    slug_part = f"{slug}-" if slug else "-"
    return f"{IMAGE_HOST}/pics/post/full/{slug_part}{attr_id}.{ext}"


def build_preview_url(attr_id: int, image_type: str, slug: str = "") -> str:
    """Build preview (thumbnail) URL from attachment ID, MIME type, and optional CDN slug.

    Args:
        attr_id: Numeric attachment ID from API (attr.id).
        image_type: MIME type string (e.g. "jpeg", "png", "gif").
        slug: CDN slug derived from author+tags (e.g. "Beerka762-Эротика").
              When empty, produces ``-{attr_id}.{ext}`` (backward compatible).

    Returns:
        Preview URL (medium size, no /full/ path).
    """
    ext = EXT_MAP.get(image_type.lower(), image_type.lower())
    slug_part = f"{slug}-" if slug else "-"
    return f"{IMAGE_HOST}/pics/post/{slug_part}{attr_id}.{ext}"


def parse_relay_id(relay_id: str) -> tuple[str, int]:
    """Parse a Relay global ID into (type, numeric_id).

    JoyReactor uses Relay-style base64 IDs like "UG9zdDoxMjM0NQ==".
    Decoded: "Post:12345"

    Args:
        relay_id: Base64-encoded Relay ID.

    Returns:
        Tuple of (type_name, numeric_id), e.g. ("Post", 12345).

    Raises:
        ValueError: If the relay_id cannot be parsed.
    """
    try:
        decoded = base64.b64decode(relay_id).decode("utf-8")
        # Format: "Type:NumericId"
        type_name, num_str = decoded.split(":", 1)
        return type_name, int(num_str)
    except Exception as e:
        raise ValueError(f"Cannot parse relay ID: {relay_id}") from e
