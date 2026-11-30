"""Централизованное состояние приложения (mutable state, не в app.state FastAPI).

Все глобальные переменные, которые раньше жили в web_app.py,
теперь здесь — чтобы их могли импортировать FastAPI-модули без
круговых зависимостей.
"""

import asyncio
from typing import Any

from .logging_setup import get_logger
from .services.cache import DEFAULT_TTL_SECONDS, TTLCache

log = get_logger(__name__)

# ── Настройки (кэш, синхронизируется с settings.json) ──
settings: dict[str, object] = {}

# ── Состояние сканирования ──
scan_lock = asyncio.Lock()
scan_in_progress = False
# scan_progress_lock — asyncio.Lock: все потребители (tagfetch bg-задачи)
# async после todo 14, как и find_originals_lock (todo 15).
scan_progress_lock = asyncio.Lock()
scan_progress: dict[str, object] = {
    'status': 'idle',
    'current_folder': '',
    'type': '',
    'total_folders': 0,
    'folders_done': 0,
    'error': '',
}

# ── Регенерация миниатюр ──
thumb_regen_progress: dict[str, object] = {
    'running': False,
    'current': 0,
    'total': 0,
    'skipped': 0,
    'mode': '',
    '_started_at': None,
}
thumb_regen_cancel: bool = False

# ── Импорт БД (concurrent-import guard) ──
db_import_in_progress = False

# ── Перехеширование ──
rehash_progress: dict[str, object] = {
    'status': 'idle',
    'done': 0,
    'total': 0,
    'error': '',
}

# ── Кэш API/MD5 (TTL-bounded, dict-совместимый интерфейс; см. services/cache.py) ──
api_cache: TTLCache[str, object] = TTLCache(ttl=DEFAULT_TTL_SECONDS)
md5_cache: TTLCache[str, object] = TTLCache(ttl=DEFAULT_TTL_SECONDS)

# Кэш статусов файлов уехал в `services/cache.py` (`tagfetch_status_cache`):
# он ключёван ПУТЁМ, который выбирает клиент, поэтому глобальный словарь без
# границ был утечкой памяти — см. комментарий там.

# ── Статус источников (для source_status/source_latency_ms гейджей) ──
# site → {'ok': bool, 'latency_ms': float | None, 'ts': float}
source_status_cache: dict[str, dict[str, Any]] = {}

# ── Длительность последнего завершённого скана (секунды) ──
last_scan_duration: float | None = None

# ── Фоновые задачи скачивания ──
download_tasks: dict[str, object] = {}
download_tasks_lock = asyncio.Lock()

# ── Поиск оригиналов (find-originals) ──
find_originals_progress: dict[str, dict[str, object]] = {}
find_originals_task_counter: int = 0
find_originals_lock = asyncio.Lock()

# ── Реестр фоновых задач (fire-and-forget, без «Task was destroyed») ──
_bg_tasks: set[asyncio.Task] = set()


def spawn_task(name: str, coro) -> asyncio.Task:
    """Запускает фоновую задачу с учётом времени жизни.

    Fire-and-forget: задача держится в _bg_tasks (сильная ссылка —
    защита от GC-предупреждений «Task was destroyed»), по завершении
    удаляется из множества. Исключения логируются через log.error,
    CancelledError игнорируется. name — человекочитаемое имя для отладки.
    Возвращает asyncio.Task — вызывающий может держать ссылку для
    отмены/проверки статуса (см. realtime._ScanProgressBroadcaster).
    """
    loop = asyncio.get_running_loop()
    task = loop.create_task(coro)

    def _on_done(t: asyncio.Task) -> None:
        _bg_tasks.discard(t)
        if t.cancelled():
            return
        exc = t.exception()
        if exc is not None:
            log.error('background task failed', name=name, exc=exc)

    _bg_tasks.add(task)
    task.add_done_callback(_on_done)
    return task

# ── Хранилище учётных данных (инициализируется в create_app()) ──
credential_store = None  # type: ignore
vault_manager = None  # type: ignore  # VaultManager, set in create_app()
active_users: set = set()  # user_ids with live sessions (approx; idle timer covers strays)

# ── Троттлинг логина (Phase D, D4) ──
# Счётчик неудачных попыток входа: ключ = f'{username}|{ip}', значение =
# (count, first_attempt_ts). TTL 15 минут — устаревшие записи вычищаются
# при каждом обращении. Сбрасывается при успешном входе.
LOGIN_FAIL_TTL = 900  # 15 минут
login_failures: dict[str, tuple[int, float]] = {}
