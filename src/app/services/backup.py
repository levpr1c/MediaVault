"""Автоматическое резервное копирование БД через VACUUM INTO.

Экспорт: create_db_backup
"""

import contextlib
import datetime
import glob
import os
import sqlite3

from ..config import _DB_PATH
from ..logging_setup import get_logger

log = get_logger(__name__)

_BACKUP_DIR = os.path.join(os.path.dirname(_DB_PATH), 'db_backup')
_BACKUP_RETENTION = 7


def _prune_old_backups() -> None:
    """Удаляет старые копии, оставляя последние 7."""
    backups = sorted(glob.glob(os.path.join(_BACKUP_DIR, 'MediaVaultDataBase-*.db')))
    for old in backups[:-_BACKUP_RETENTION]:
        with contextlib.suppress(OSError):
            os.remove(old)


def create_db_backup() -> str | None:
    """Создаёт консистентную резервную копию БД (одна в день).

    Использует sqlite3 VACUUM INTO: снимок базы вместе с данными из WAL,
    безопасен на живой БД. Одна копия за календарный день в
    {DB_DIR}/db_backup/MediaVaultDataBase-YYYYMMDD.db, старые копии
    (сверх последних 7) удаляются.

    Returns:
        Путь к созданной копии, или None если копия за сегодня уже есть
        либо произошла ошибка (ошибка логируется через log.error).
    """
    try:
        if not os.path.exists(_DB_PATH):
            log.info('create_db_backup: skip — database not found at', db_path=_DB_PATH)
            return None
        os.makedirs(_BACKUP_DIR, exist_ok=True)
        today = datetime.date.today().strftime('%Y%m%d')
        backup_path = os.path.join(_BACKUP_DIR, f'MediaVaultDataBase-{today}.db')
        if os.path.exists(backup_path):
            return None
        conn = sqlite3.connect(_DB_PATH, timeout=30)
        try:
            conn.execute(f"VACUUM INTO '{backup_path.replace(chr(39), chr(39) * 2)}'")
        finally:
            conn.close()
        _prune_old_backups()
        log.info('DB backup created', backup_path=backup_path)
        return backup_path
    except Exception as e:
        log.error('create_db_backup error', error=e)
        return None


def create_import_backup() -> str | None:
    """Безусловный снапшот БД перед импортом (не per-day, всегда уникальное имя).

    Имя MediaVaultDataBase-preimport-YYYYMMDD-HHMMSS.db матчится глобом
    `MediaVaultDataBase-*.db` в _prune_old_backups → retention автоматический.
    Используется как источник rollback при неудачном swap импорта.

    Returns:
        Путь к созданной копии, или None при ошибке (логируется log.error).
    """
    try:
        if not os.path.exists(_DB_PATH):
            log.error('create_import_backup: skip — database not found at', db_path=_DB_PATH)
            return None
        os.makedirs(_BACKUP_DIR, exist_ok=True)
        ts = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
        backup_path = os.path.join(_BACKUP_DIR, f'MediaVaultDataBase-preimport-{ts}.db')
        n = 1
        while os.path.exists(backup_path):
            backup_path = os.path.join(_BACKUP_DIR, f'MediaVaultDataBase-preimport-{ts}-{n}.db')
            n += 1
        conn = sqlite3.connect(_DB_PATH, timeout=30)
        try:
            conn.execute(f"VACUUM INTO '{backup_path.replace(chr(39), chr(39) * 2)}'")
        finally:
            conn.close()
        log.info('Pre-import backup created', backup_path=backup_path)
        return backup_path
    except Exception as e:
        log.error('create_import_backup error', error=e)
        return None
