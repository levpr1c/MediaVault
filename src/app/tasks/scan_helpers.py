"""Медиа-хелперы сканирования: авто-теги, размеры, dhash, ffprobe-audio.

CPU-bound функции имеют _*_sync пару, вызываемую через asyncio.to_thread.
_FFPROBE_AVAILABLE живёт в scan.py (обёртке) — тесты патчат
scan_mod._FFPROBE_AVAILABLE и ожидают, что _video_has_audio_sync его видит.
"""

import asyncio
import math
import os
import shutil
import subprocess

from PIL import Image

from ..config import (
    _AUDIO_EXTS,
    _AUTO_TAG_MAP,
    _IMAGE_EXTS,
    _MEDIA_EXTS,
    _VIDEO_EXTS,
)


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


def _video_has_audio_sync(filepath):
    from . import scan as _scan_mod
    if _scan_mod._FFPROBE_AVAILABLE is None:
        _scan_mod._FFPROBE_AVAILABLE = shutil.which('ffprobe') is not None
    if not _scan_mod._FFPROBE_AVAILABLE:
        return False
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
             '--', filepath],
            capture_output=True, text=True, timeout=5
        )
        return result.returncode == 0 and result.stdout.strip() == 'audio'
    except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError):
        return False


async def video_has_audio(filepath):
    """CPU-bound (subprocess ffprobe): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_video_has_audio_sync, filepath)


async def get_aspect_ratio_tag(width, height):
    if not width or not height:
        return ''
    try:
        g = math.gcd(width, height)
        return f'{width // g}:{height // g}'
    except Exception:
        return ''


def _is_dir_empty_sync(path):
    try:
        for entry in os.scandir(path):
            if entry.is_file(follow_symlinks=False) and not entry.name.startswith('.'):
                return False
            if entry.is_dir(follow_symlinks=False) and not entry.name.startswith('.'):
                for sub in os.scandir(entry.path):
                    if sub.is_file(follow_symlinks=False) and not sub.name.startswith('.'):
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
    if ext in _IMAGE_EXTS:
        return 'image'
    if ext in _VIDEO_EXTS:
        return 'video'
    if ext in _AUDIO_EXTS:
        return 'audio'
    return 'other'


def _get_image_dimensions_sync(filepath):
    try:
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0


async def get_image_dimensions(filepath):
    """CPU-bound (PIL): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_get_image_dimensions_sync, filepath)


def _compute_dhash_sync(filepath):
    try:
        Image.MAX_IMAGE_PIXELS = None
        with Image.open(filepath) as img:
            gray = img.convert('L')
            small = gray.resize((9, 8), Image.Resampling.LANCZOS)
            data = small.tobytes()
            bits = []
            for y in range(8):
                row = y * 9
                for x in range(8):
                    bits.append('1' if data[row + x] > data[row + x + 1] else '0')
            hex_str = hex(int(''.join(bits), 2))[2:]
            return hex_str.zfill(16)
    except Exception:
        return ''


async def compute_dhash(filepath):
    """CPU-bound (PIL): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_compute_dhash_sync, filepath)