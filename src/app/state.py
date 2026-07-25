"""Централизованное состояние приложения (mutable state, не в app.state FastAPI).

Все глобальные переменные, которые раньше жили в web_app.py,
теперь здесь — чтобы их могли импортировать FastAPI-модули без
круговых зависимостей.
"""

import threading
from typing import Any

# ── Настройки (кэш, синхронизируется с settings.json) ──
settings: dict[str, Any] = {}

# ── Состояние сканирования ──
scan_lock = threading.Lock()
scan_in_progress = False
scan_progress_lock = threading.Lock()
scan_progress: dict[str, Any] = {
    'status': 'idle',
    'current_folder': '',
    'type': '',
    'total_folders': 0,
    'folders_done': 0,
    'error': '',
}

# ── Регенерация миниатюр ──
thumb_regen_progress: dict[str, Any] = {
    'running': False,
    'current': 0,
    'total': 0,
    'skipped': 0,
    'mode': '',
    '_started_at': None,
}
thumb_regen_cancel: bool = False

# ── Перехеширование ──
rehash_progress: dict[str, Any] = {
    'status': 'idle',
    'done': 0,
    'total': 0,
    'error': '',
}

# ── Кэш API/MD5 ──
api_cache: dict[str, Any] = {}
md5_cache: dict[str, Any] = {}

# ── Фоновые задачи скачивания ──
download_tasks: dict[str, Any] = {}
download_tasks_lock = threading.Lock()

# ── Поиск оригиналов (find-originals) ──
find_originals_progress: dict[str, dict[str, Any]] = {}
find_originals_task_counter: int = 0
find_originals_lock = threading.Lock()

# ── Хранилище учётных данных (инициализируется в create_app()) ──
credential_store = None  # type: ignore
