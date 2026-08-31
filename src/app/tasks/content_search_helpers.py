"""Вспомогательные функции загрузки контента: авто-теги, размеры, dhash.

Экспорт: _video_has_audio, _get_auto_tags, _get_aspect_ratio_tag,
         _get_file_type, _get_image_dimensions, _compute_dhash.
"""

import os
import shutil
import subprocess

from ..config import _AUTO_TAG_MAP, _VIDEO_EXTS
from ..services.media_helpers import (
    compute_dhash as _compute_dhash,
    get_aspect_ratio_tag as _get_aspect_ratio_tag,
    get_file_type as _get_file_type,
    get_image_dimensions as _get_image_dimensions,
)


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