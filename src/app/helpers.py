"""Мелкие утилиты — мост уровня логирования.

Единственный стек — ``app.logging_setup`` (structlog, один ``dictConfig``,
редактирование секретов в ``redact_secrets``). Весь код пишет так::

    from app.logging_setup import get_logger
    log = get_logger(__name__)
    log.info('thumbnail.generated', path=rel, bytes=size)

Что осталось в этом модуле и почему:

* ``LOG`` / ``LOG_LEVEL`` / ``_set_log_level`` — постоянный мост уровня:
  ``create_app`` и ``services/settings_ops`` меняют уровень через него,
  хендлеры выдаёт ``dictConfig`` (своих здесь нет — два файловых на один файл
  дублировали бы каждую строку).

Legacy-фасад ``log_debug`` … ``log_error`` и ANSI-суффиксы удалены вместе с
последним модулем ``tagfetch_*`` (миграция завершена). Возвращать его нельзя:
``tests/test_logging_migration.py`` падает, если хоть один модуль ``src/``
снова импортирует или вызывает эти имена.

Экспорт: _set_log_level, LOG, LOG_LEVEL
"""

import logging

from .logging_setup import set_level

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
