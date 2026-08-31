"""Логика сканирования: авто-теги, прогресс, quick_scan, full_scan.

Тонкая обёртка: состояние скана + реэкспорт из scan_helpers / scan_markers /
scan_quick / scan_full.

Экспорт: quick_scan, full_scan, compute_dhash, get_image_dimensions,
         video_has_audio, count_media_files, is_dir_empty, маркеры
         auto_scan/scan_results, get_auto_tags, get_file_type, ...
"""

import asyncio

from ..config import (
    _AUDIO_EXTS,
    _AUTO_TAG_MAP,
    _IMAGE_EXTS,
    _MEDIA_EXTS,
    _VIDEO_EXTS,
)

IMAGE_EXTS = _IMAGE_EXTS
VIDEO_EXTS = _VIDEO_EXTS
AUDIO_EXTS = _AUDIO_EXTS
MEDIA_EXTS = _MEDIA_EXTS
AUTO_TAG_MAP = _AUTO_TAG_MAP

_scan_lock = asyncio.Lock()
_scan_in_progress = False

_scan_progress_lock = asyncio.Lock()
_scan_progress = {
    'status': 'idle',
    'current_folder': '',
    'type': '',
    'total_folders': 0,
    'folders_done': 0,
    'error': ''
}

_FFPROBE_AVAILABLE = None

from .scan_helpers import (  # noqa: E402
    _compute_dhash_sync,
    _count_media_files_sync,
    _get_image_dimensions_sync,
    _is_dir_empty_sync,
    _video_has_audio_sync,
    _walk_media_tree,
    compute_dhash,
    count_media_files,
    get_aspect_ratio_tag,
    get_auto_tags,
    get_file_type,
    get_image_dimensions,
    is_dir_empty,
    video_has_audio,
)
from .scan_markers import (  # noqa: E402
    ensure_auto_scan_table,
    ensure_scan_results_table,
    get_tag_categories,
    has_tags_found,
    is_auto_scanned,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
    remove_stale_record,
    was_tags_not_found,
)
from .scan_quick import quick_scan  # noqa: E402
from .scan_full import full_scan  # noqa: E402

__all__ = [
    'IMAGE_EXTS', 'VIDEO_EXTS', 'AUDIO_EXTS', 'MEDIA_EXTS', 'AUTO_TAG_MAP',
    '_scan_lock', '_scan_in_progress', '_scan_progress_lock', '_scan_progress',
    '_FFPROBE_AVAILABLE',
    '_walk_media_tree',
    'ensure_auto_scan_table', 'ensure_scan_results_table',
    'get_auto_tags', '_video_has_audio_sync', 'video_has_audio',
    'get_aspect_ratio_tag',
    '_is_dir_empty_sync', 'is_dir_empty',
    '_count_media_files_sync', 'count_media_files',
    'mark_tags_found', 'has_tags_found', 'mark_tags_not_found',
    'was_tags_not_found', 'is_auto_scanned', 'mark_auto_scanned',
    'get_tag_categories', 'get_file_type',
    '_get_image_dimensions_sync', 'get_image_dimensions',
    '_compute_dhash_sync', 'compute_dhash',
    'remove_stale_record', 'quick_scan', 'full_scan',
]