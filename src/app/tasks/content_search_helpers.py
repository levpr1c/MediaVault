"""Вспомогательные функции загрузки контента: авто-теги, размеры, dhash.

Экспорт: _video_has_audio, _get_auto_tags, _get_aspect_ratio_tag,
         _get_file_type, _get_image_dimensions, _compute_dhash.
"""

import math
import os
import shutil
import subprocess

from ..config import _AUDIO_EXTS, _AUTO_TAG_MAP, _IMAGE_EXTS, _VIDEO_EXTS


def _video_has_audio(filepath):
    """Проверяет наличие аудиодорожки через ffprobe."""
    ffprobe = shutil.which('ffprobe')
    if not ffprobe:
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


def _get_auto_tags(filepath):
    """Return auto-tags based on file extension + audio detection for video."""
    ext = os.path.splitext(filepath)[1].lower()
    tags = _AUTO_TAG_MAP.get(ext, '')
    if ext in _VIDEO_EXTS and tags and _video_has_audio(filepath):
        tags += ',sound'
    return tags


def _get_aspect_ratio_tag(width, height):
    """Return aspect ratio tag like '16:9', '4:3' from width/height."""
    if not width or not height:
        return ''
    try:
        g = math.gcd(width, height)
        return f'{width // g}:{height // g}'
    except Exception:
        return ''


def _get_file_type(ext):
    """Returns 'image', 'video', 'audio', or 'other' based on file extension."""
    if ext in _IMAGE_EXTS:
        return 'image'
    if ext in _VIDEO_EXTS:
        return 'video'
    if ext in _AUDIO_EXTS:
        return 'audio'
    return 'other'


def _get_image_dimensions(filepath):
    """Returns (width, height) tuple or (0, 0) for non-image files."""
    try:
        from PIL import Image
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0


def _compute_dhash(filepath):
    """Compute difference hash (dHash) for an image file."""
    try:
        from PIL import Image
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