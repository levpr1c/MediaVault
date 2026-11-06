"""Мелкие утилиты. Логирование здесь — мост уровня + ВРЕМЕННЫЙ shim ``log_*``.

Единственный стек — ``app.logging_setup`` (structlog, один ``dictConfig``,
редактирование секретов в ``redact_secrets``). Весь код пишет так::

    from app.logging_setup import get_logger
    log = get_logger(__name__)
    log.info('thumbnail.generated', path=rel, bytes=size)

Что осталось в этом модуле и почему:

* ``LOG`` / ``LOG_LEVEL`` / ``_set_log_level`` — постоянный мост уровня:
  ``create_app`` и ``services/settings_ops`` меняют уровень через него,
  хендлеры выдаёт ``dictConfig`` (своих здесь нет — два файловых на один файл
  дублировали бы каждую строку);
* ``log_debug`` … ``log_error`` и ANSI-суффиксы — **временный shim**, пока
  семейство ``tagfetch_*`` не переехало на ``get_logger`` (его ведёт отдельная
  ветка). Shim всё равно безопасен: каждый вызов уходит в structlog-событие,
  поэтому ``redact_secrets`` выполняется и на сообщении, и на аргументах,
  включая query-строку. Цвет в текст не зашивается — красит колонку уровня
  ``ConsoleRenderer``, файл остаётся чистым.

**Удалить весь блок «legacy shim» вместе с последним tagfetch-модулем.**
Список отстающих закреплён в ``tests/test_logging_migration.py`` (``_DEFERRED``),
и там же есть тест, который падает, как только список опустеет.

Экспорт: _set_log_level, LOG, LOG_LEVEL,
         log_debug, log_info, log_warning, log_error (shim),
         log_debug_green, log_debug_red, log_debug_cyan, log_debug_yellow,
         log_info_green, log_info_red, log_info_cyan, log_info_yellow,
         log_request (shim)
"""

import logging
import sys
from typing import Any

from .logging_setup import get_logger, set_level

# ── Совместимость уровня ──

LOG = logging.getLogger('mediavault')

LOG_LEVEL: str = 'info'  # 'info' | 'warning' | 'debug'

_LEVELS = {
    'info': logging.INFO,
    'warning': logging.WARNING,
    'debug': logging.DEBUG,
}


def _set_log_level(level: str) -> None:
    """Установить уровень и на логгере, и на хендлерах нового стека.

    Хендлеры несут уровень (так задумано в ``logging_setup``), но логгер тоже
    переводим: иначе старый stdlib-код, пишущий в ``mediavault`` напрямую,
    остался бы на прежнем уровне, а тесты читают ``LOG.getEffectiveLevel()``.
    """
    global LOG_LEVEL
    if level not in _LEVELS:
        level = 'info'
    LOG_LEVEL = level
    LOG.setLevel(_LEVELS[level])
    set_level(level)


# ─────────────────────────────────────────────────────────────────────────────
# legacy shim — удалить вместе с последним tagfetch-модулем
# (tests/test_logging_migration.py::_DEFERRED)
# ─────────────────────────────────────────────────────────────────────────────

_ADAPTER_LOGGERS: dict[str, Any] = {}


def _caller_logger() -> Any:
    """structlog-логгер модуля, который вызвал ``log_*``."""
    frame = sys._getframe(3)  # 0 — этот кадр, 1 — _emit, 2 — адаптер, 3 — вызывающий
    name = frame.f_globals.get('__name__', 'mediavault')
    logger = _ADAPTER_LOGGERS.get(name)
    if logger is None:
        logger = get_logger(name)
        _ADAPTER_LOGGERS[name] = logger
    return logger


def _emit(level: str, msg: str, args: tuple[object, ...]) -> None:
    getattr(_caller_logger(), level)(msg, *args)


def log_debug(msg: str, *args: object) -> None:
    _emit('debug', msg, args)


def log_debug_green(msg: str, *args: object) -> None:
    _emit('debug', msg, args)


def log_debug_red(msg: str, *args: object) -> None:
    _emit('debug', msg, args)


def log_debug_cyan(msg: str, *args: object) -> None:
    _emit('debug', msg, args)


def log_debug_yellow(msg: str, *args: object) -> None:
    _emit('debug', msg, args)


def log_info(msg: str, *args: object) -> None:
    _emit('info', msg, args)


def log_info_green(msg: str, *args: object) -> None:
    _emit('info', msg, args)


def log_info_red(msg: str, *args: object) -> None:
    _emit('info', msg, args)


def log_info_cyan(msg: str, *args: object) -> None:
    _emit('info', msg, args)


def log_info_yellow(msg: str, *args: object) -> None:
    _emit('info', msg, args)


def log_error(msg: str, *args: object) -> None:
    _emit('error', msg, args)


def log_warning(msg: str, *args: object) -> None:
    _emit('warning', msg, args)


def log_request(method: str, path: str, query: str, status: int) -> None:
    """Одна строка на запрос; query уходит в событие и потому редактируется."""
    full = path + ('?' + query if query else '')
    _emit('debug', '%s %s → %d', (method, full, status))
