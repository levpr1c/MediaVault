"""Alembic: `a4d8f1c67b02` (users.totp_last_step) — upgrade → downgrade → upgrade.

Схемой владеет только Alembic, поэтому колонка replay-гарда проверяется так же,
как остальные: на одноразовой SQLite-копии под tmp_path, без живой БД. Главное
утверждение — downgrade удаляет ТОЛЬКО добавленную колонку, а строки `users`
остаются нетронутыми на всех трёх шагах.
"""

import sqlite3
import sys
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from alembic import command

# conftest регистрирует этот модуль (importlib) с уже подменённым _DB_PATH;
# env.py читает app.config._DB_PATH во время вызова, поэтому monkeypatch ниже
# перенаправляет alembic на tmp-файл.
_APP_CONFIG = sys.modules['app.config']

PREV_REV = 'e3a7c9d12f80'  # parent of the replay-guard revision


def _cfg() -> Config:
    cfg = Config(str(Path(__file__).parent.parent / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')  # memoize BEFORE clearing file name
    cfg.config_file_name = None
    return cfg


def _columns(db_path: Path, table: str) -> set[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        return {row[1] for row in conn.execute(f'PRAGMA table_info({table})').fetchall()}
    finally:
        conn.close()


def _users(db_path: Path) -> list[tuple]:
    conn = sqlite3.connect(str(db_path))
    try:
        return conn.execute(
            'SELECT username, password_hash, role, totp_secret, totp_enabled FROM users ORDER BY id'
        ).fetchall()
    finally:
        conn.close()


def _version(db_path: Path) -> str:
    conn = sqlite3.connect(str(db_path))
    try:
        return conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
    finally:
        conn.close()


@pytest.fixture
def seeded_db(tmp_path, monkeypatch) -> Path:
    """БД на предыдущей ревизии с одной живой строкой users + TOTP-секретом."""
    db_path = tmp_path / 'totp_replay.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    command.upgrade(_cfg(), PREV_REV)
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            "INSERT INTO users (username, password_hash, role, totp_secret, totp_enabled) "
            "VALUES ('keeper', 'hash', 'user', 'JBSWY3DPEHPK3PXP', 1)"
        )
        conn.commit()
    finally:
        conn.close()
    return db_path


def test_upgrade_adds_column_and_keeps_rows(seeded_db, monkeypatch):
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(seeded_db))
    before = _users(seeded_db)

    command.upgrade(_cfg(), 'head')

    assert 'totp_last_step' in _columns(seeded_db, 'users')
    assert _users(seeded_db) == before
    assert _version(seeded_db) == ScriptDirectory.from_config(_cfg()).get_current_head()


def test_downgrade_drops_only_that_column(seeded_db, monkeypatch):
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(seeded_db))
    command.upgrade(_cfg(), 'head')
    before = _users(seeded_db)

    command.downgrade(_cfg(), PREV_REV)

    assert 'totp_last_step' not in _columns(seeded_db, 'users')
    # Остальные TOTP-колонки на месте, строки не потеряны/не продублированы.
    assert {'totp_secret', 'totp_enabled', 'recovery_codes'} <= _columns(seeded_db, 'users')
    assert _users(seeded_db) == before
    assert _version(seeded_db) == PREV_REV


def test_reupgrade_after_downgrade(seeded_db, monkeypatch):
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(seeded_db))
    command.upgrade(_cfg(), 'head')
    command.downgrade(_cfg(), PREV_REV)
    command.upgrade(_cfg(), 'head')

    assert 'totp_last_step' in _columns(seeded_db, 'users')
    assert len(_users(seeded_db)) == 1
    assert _version(seeded_db) == ScriptDirectory.from_config(_cfg()).get_current_head()
    # Повторный upgrade на head — no-op, а не duplicate column.
    command.upgrade(_cfg(), 'head')
    assert 'totp_last_step' in _columns(seeded_db, 'users')
