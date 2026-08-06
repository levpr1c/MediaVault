"""Tests for T5: metrics_history — миграция + снапшот-таск + retention.

Covers:
(a) alembic upgrade head на свежей тестовой БД создаёт metrics_history
    (inspect sqlite_master) и идемпотентен;
(b) _write_snapshot() пишет строки incl. db_size_bytes / files_total;
(c) retention: строка со старым ts удаляется после _prune_history(retention_days=1);
(d) load_settings() включает три новых ключа metrics_* с дефолтами;
(e) settings.json roundtrip сохраняет metrics_token.
"""

import contextlib
import os
import sqlite3
import time
from pathlib import Path

from sqlalchemy import text

from app.config import _DB_PATH, SETTINGS_FILE, load_settings, save_settings
from app.database import get_async_session
from app.tasks import metrics_snapshot


def _connect():
    return sqlite3.connect(_DB_PATH)


def test_migration_creates_metrics_history():
    """(a) alembic upgrade head (повторно) создаёт/сохраняет metrics_history."""
    from alembic.config import Config

    from alembic import command

    cfg = Config(str(Path(__file__).parent.parent / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')
    cfg.config_file_name = None
    command.upgrade(cfg, 'head')

    conn = _connect()
    try:
        row = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='metrics_history'"
        ).fetchone()
        assert row is not None, 'metrics_history table missing after alembic upgrade head'
    finally:
        conn.close()


async def test_write_snapshot_inserts_rows():
    """(b) _write_snapshot() пишет строки incl. db_size_bytes / files_total."""
    await metrics_snapshot._write_snapshot()

    conn = _connect()
    try:
        rows = conn.execute('SELECT ts, name, value FROM metrics_history').fetchall()
        names = {name for _ts, name, _value in rows}
        assert 'db_size_bytes' in names
        assert 'files_total' in names
        assert rows, 'metrics_history empty after _write_snapshot()'
        assert all(ts > 0 for ts, _name, _value in rows)
    finally:
        conn.close()


async def test_prune_history_removes_old_rows():
    """(c) Строка со старым ts удаляется после _prune_history(retention_days=1)."""
    old_ts = int(time.time()) - 3 * 86400
    new_ts = int(time.time())
    async with get_async_session() as session:
        await session.execute(
            text('INSERT INTO metrics_history (ts, name, value) VALUES (:ts, :name, :value)'),
            {'ts': old_ts, 'name': 'test_old', 'value': 1.0},
        )
        await session.execute(
            text('INSERT INTO metrics_history (ts, name, value) VALUES (:ts, :name, :value)'),
            {'ts': new_ts, 'name': 'test_new', 'value': 1.0},
        )
        await session.commit()

    deleted = await metrics_snapshot._prune_history(retention_days=1)
    assert deleted >= 1

    conn = _connect()
    try:
        names = {
            name
            for name, in conn.execute(
                "SELECT name FROM metrics_history WHERE name IN ('test_old', 'test_new')"
            )
        }
        assert 'test_old' not in names, 'old row survived retention pruning'
        assert 'test_new' in names, 'fresh row wrongly pruned'
    finally:
        conn.close()


def test_load_settings_includes_metrics_defaults():
    """(d) load_settings() без файла настроек включает ключи metrics_* с дефолтами."""
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SETTINGS_FILE)

    s = load_settings()
    assert s.get('metrics_snapshot_interval_sec') == 300
    assert s.get('metrics_retention_days') == 7
    assert s.get('metrics_token') == ''


def test_settings_roundtrip_preserves_metrics_token():
    """(e) settings.json roundtrip сохраняет metrics_token."""
    s = load_settings()
    s['metrics_token'] = 'tok-123'
    save_settings(s)

    loaded = load_settings()
    assert loaded.get('metrics_token') == 'tok-123'
    assert loaded.get('metrics_snapshot_interval_sec') == 300
