"""Background задачи загрузки контента.

Тонкая обёртка: реэкспорт из content_search_manager / content_search_helpers /
content_search_dl_file / content_search_dl_manga / content_search_dl_joyreactor /
content_search_dl_plugin.

Экспорт: bg_download_file, bg_download_manga, bg_download_joyreactor,
         bg_download_plugin, dl_plugin_page,
         start_background_task, download_tasks, download_tasks_lock
"""

import httpx  # noqa: F401 — monkeypatch contract: tests patch app.tasks.content_search.httpx.AsyncClient
import shutil  # noqa: F401 — monkeypatch contract: tests patch app.tasks.content_search.shutil.which

from .content_search_dl_file import bg_download_file
from .content_search_dl_joyreactor import _joyreactor_slug, bg_download_joyreactor
from .content_search_dl_manga import bg_download_manga
from .content_search_dl_plugin import bg_download_plugin, dl_plugin_page
from .content_search_helpers import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_file_type,
    _get_image_dimensions,
    _video_has_audio,
)
from .content_search_manager import (
    download_tasks,
    download_tasks_lock,
    start_background_task,
)

__all__ = [
    'bg_download_file', 'bg_download_manga', 'bg_download_joyreactor',
    'bg_download_plugin', 'dl_plugin_page',
    'start_background_task', 'download_tasks', 'download_tasks_lock',
    '_video_has_audio', '_get_auto_tags', '_get_aspect_ratio_tag',
    '_get_file_type', '_get_image_dimensions', '_compute_dhash',
    '_joyreactor_slug',
]