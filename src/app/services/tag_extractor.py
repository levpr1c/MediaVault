"""Extract tags from JoyReactor-style filenames."""

from __future__ import annotations

import re

# Pattern: strip extension, then split on separators.
# JoyReactor filenames: tag1_tag2_tag3-12345.jpg
# The trailing -NUMBER or _NUMBER before the extension is an ID, not a tag.

_TRAILING_ID_RE = re.compile(r"[-_]\d+\s*$")
_EXT_RE = re.compile(r"\.[^.]+$")


def extract_tags_from_filename(filename: str) -> list[str]:
    """Parse a JoyReactor-style filename into a list of tags.

    Rules:
    - Separators: ``_``, ``-``, space
    - Trailing ``-DIGITS`` or ``_DIGITS`` (before extension) is an ID → stripped
    - Single-word filenames (no separator) → empty list
    - All tags are lowercased; spaces become underscores

    Returns an empty list when no tags are found.
    """
    if not filename or not filename.strip():
        return []

    # Remove extension
    name = _EXT_RE.sub("", filename).strip()
    if not name:
        return []

    # Remove trailing numeric ID (e.g. -12345, _12345)
    name = _TRAILING_ID_RE.sub("", name).strip()
    if not name:
        return []

    # Normalize: replace spaces and hyphens with underscores, lowercase
    normalized = re.sub(r"[\s-]+", "_", name).lower()

    # Split on underscores, drop empty segments
    tags = [t for t in normalized.split("_") if t]

    # Reject single-word filenames — JoyReactor always has ID or multiple tags
    if len(tags) == 1:
        return []

    return tags
