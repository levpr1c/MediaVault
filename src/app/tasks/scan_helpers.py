"""Медиа-хелперы сканирования: авто-теги, размеры, dhash, ffprobe-audio.

CPU-bound функции имеют _*_sync пару, вызываемую через asyncio.to_thread.
_video_has_audio_sync/video_has_audio — канонические из services/media_helpers.
"""

import asyncio
import os

from ..config import (
    _AUTO_TAG_MAP,
    _MEDIA_EXTS,
    _VIDEO_EXTS,
)
from ..services.media_helpers import (
    _video_has_audio_sync,  # noqa: F401 — re-export: scan.py imports it from here
    video_has_audio,
)
from ..services.media_helpers import compute_dhash as _compute_dhash_sync
from ..services.media_helpers import get_image_dimensions as _get_image_dimensions_sync


def _walk_media_tree(media_dir):
    """Собирает (root, dirs, files) из os.walk, отфильтровывая dot-директории.

    CPU-bound: выполняется в отдельном потоке через asyncio.to_thread.
    """
    result = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        result.append((root, dirs, files))
    return result


async def get_auto_tags(filepath):
    ext = os.path.splitext(filepath)[1].lower()
    tags = _AUTO_TAG_MAP.get(ext, '')
    if ext in _VIDEO_EXTS and tags and await video_has_audio(filepath):
        tags += ',sound'
    return tags


async def get_aspect_ratio_tag(width, height):
    from ..services.media_helpers import get_aspect_ratio_tag as _get_aspect_ratio_tag
    return _get_aspect_ratio_tag(width, height)


def _is_dir_empty_sync(path):
    """True only when the WHOLE visible tree has no files (any depth).

    The old version looked at root files and one level of children. A library
    whose media lives deeper (``Downloads/<Site>/<pack>/<file>``) read as
    “empty/unmounted” while it was fully mounted, so both full_scan and
    quick_scan skipped stale-record deletion forever. Dot-directories and
    dot-files are ignored, matching the media walk.
    """
    try:
        for _root, dirs, files in os.walk(path):
            dirs[:] = [d for d in dirs if not d.startswith('.')]
            for name in files:
                if not name.startswith('.'):
                    return False
        return True
    except Exception:
        return True


async def is_dir_empty(path):
    """CPU-bound (os.scandir): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_is_dir_empty_sync, path)


def _count_media_files_sync(media_dir):
    count = 0
    for _root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'):
                continue
            if os.path.splitext(f)[1].lower() in _MEDIA_EXTS:
                count += 1
    return count


async def count_media_files(media_dir):
    """CPU-bound (os.walk): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_count_media_files_sync, media_dir)


async def get_file_type(ext):
    from ..services.media_helpers import get_file_type as _get_file_type
    return _get_file_type(ext)


async def get_image_dimensions(filepath):
    """CPU-bound (PIL): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_get_image_dimensions_sync, filepath)


async def compute_dhash(filepath):
    """CPU-bound (PIL): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_compute_dhash_sync, filepath)
