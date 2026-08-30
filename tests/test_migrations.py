"""Alembic migration tests for MediaVault.

Regression guard for a real incident: a live DB had its alembic_version row
pointing at a revision id that no longer exists in src/alembic/versions/,
so the app could not start and the only fix was manually stamping head.

Every test runs alembic against a throwaway SQLite file under tmp_path —
the real production DB (~/.local/share/MediaVault/MediaVaultDataBase.db)
is never touched.

How the DB path is redirected:
  src/alembic/env.py (_build_async_db_url) builds the URL from
  app.config._DB_PATH at call time, so each test points alembic at its own
  tmp file by monkeypatching that attribute (monkeypatch restores it
  automatically afterwards). This mirrors the mechanism tests/conftest.py
  already uses.
"""

import sqlite3
import sys
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from alembic import command

# Registered by tests/conftest.py (importlib-loaded from src/app/config.py
# with _DB_PATH pre-patched to a temp file). We re-use that exact module
# object so the monkeypatch below is picked up by src/alembic/env.py at
# migration time (env.py does `from app.config import _DB_PATH` at call time).
# NOTE: `import app.config` would fail here — conftest pre-registers the
# module in sys.modules, so it is never bound as an attribute on `app`.
_APP_CONFIG = sys.modules['app.config']


# ── Helpers ─────────────────────────────────────────────────────────────

# All 11 tables the single baseline revision (61d7cb7f61ee) creates —
# src/alembic/versions/61d7cb7f61ee_baseline_schema.py + src/app/models.py.
# NOTE: `settings` / `scan_progress` are NOT DB tables: settings live in
# settings.json and scan_progress is an in-memory dict (src/app/state.py),
# so they are intentionally absent from this set.
EXPECTED_TABLES = {
    'files',
    'file_tags',
    'tag_categories',
    'tag_category_members',
    'auto_scan',
    'scan_results',
    'thumbnail_cache',
    'comics',
    'comic_pages',
    'users',
    'tag_aliases',
}

# Columns the baseline migration's guarded ALTER adds to `files` when they
# are missing (fixes the silent scan.py INSERT failure on old live DBs).
GUARDED_ALTER_COLUMNS = ('content_rating', 'content_class', 'source_site')

# Columns revision #5 (add_totp_2fa) adds to `users` (Phase D).
TOTP_2FA_COLUMNS = ('totp_secret', 'totp_enabled', 'recovery_codes')


def _alembic_config() -> Config:
    """Build an Alembic Config pointing at src/alembic.ini.

    Mirrors tests/conftest.py: script_location is read (memoized) BEFORE
    config_file_name is cleared so env.py never calls fileConfig(), which
    would disable the app's existing loggers.
    """
    cfg = Config(str(Path(__file__).parent.parent / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')
    cfg.config_file_name = None
    return cfg


def _head_revision(cfg: Config) -> str:
    """Current head revision id as resolved from src/alembic/versions/."""
    return ScriptDirectory.from_config(cfg).get_current_head()


def _table_names(db_path: Path) -> set[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
    finally:
        conn.close()
    return {row[0] for row in rows}


def _columns(db_path: Path, table: str) -> set[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(f'PRAGMA table_info({table})').fetchall()
    finally:
        conn.close()
    return {row[1] for row in rows}


def _version_num(db_path: Path) -> str:
    conn = sqlite3.connect(str(db_path))
    try:
        return conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
    finally:
        conn.close()


# ── Tests ───────────────────────────────────────────────────────────────


def test_fresh_db_upgrade_to_head(tmp_path, monkeypatch):
    """Empty DB → `alembic upgrade head` creates every core table and stamps head."""
    db_path = tmp_path / 'fresh.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    cfg = _alembic_config()

    head = _head_revision(cfg)
    assert head, 'alembic versions/ dir must contain at least one revision'

    command.upgrade(cfg, 'head')

    # All core tables from models.py exist
    tables = _table_names(db_path)
    for table in EXPECTED_TABLES:
        assert table in tables, f'migration did not create table {table!r}'

    # alembic_version points at the actual head revision id
    assert _version_num(db_path) == head

    # The single baseline revision is idempotent: upgrading again is a no-op
    command.upgrade(cfg, 'head')
    assert _version_num(db_path) == head
    assert _table_names(db_path) >= EXPECTED_TABLES


def test_old_schema_guarded_alter(tmp_path, monkeypatch):
    """Old `files` schema (no content_rating/...) → upgrade adds the columns AND keeps data."""
    db_path = tmp_path / 'old_schema.db'
    conn = sqlite3.connect(str(db_path))
    try:
        # Old live-DB schema: files WITHOUT the guarded-ALTER columns
        # (matching the 11-column table that predates the baseline migration).
        conn.execute(
            """CREATE TABLE files (
                path TEXT PRIMARY KEY,
                name TEXT,
                type TEXT,
                size INTEGER,
                mtime INTEGER,
                tags TEXT,
                width INTEGER DEFAULT 0,
                height INTEGER DEFAULT 0,
                created_at INTEGER,
                folder_type TEXT DEFAULT 'gallery',
                phash TEXT DEFAULT ''
            )"""
        )
        conn.execute(
            'INSERT INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
            ['/media/old.jpg', 'old.jpg', 'image', 12345, 1700000000, 'photo,landscape'],
        )
        conn.commit()
    finally:
        conn.close()

    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    command.upgrade(_alembic_config(), 'head')

    # Guarded ALTER added all three columns
    cols = _columns(db_path, 'files')
    for column in GUARDED_ALTER_COLUMNS:
        assert column in cols, f'guarded ALTER did not add column {column!r}'

    # Pre-existing row survives the upgrade with all original data intact,
    # and the new column is NULL (no destructive rebuild).
    conn = sqlite3.connect(str(db_path))
    try:
        row = conn.execute(
            "SELECT path, name, type, size, mtime, tags, content_rating FROM files WHERE path = '/media/old.jpg'",
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, 'pre-existing row was lost by the migration'
    assert row[:6] == (
        '/media/old.jpg',
        'old.jpg',
        'image',
        12345,
        1700000000,
        'photo,landscape',
    )
    assert row[6] is None


def test_foreign_alembic_version_fails_clearly(tmp_path, monkeypatch):
    """alembic_version pointing at a non-existent revision → upgrade raises loudly.

    Regression test for the incident: the DB version stamp referenced a
    revision that no longer exists in versions/, the app could not start,
    and the only fix was manually stamping head. The failure must be loud
    (an exception), never a silent success.
    """
    db_path = tmp_path / 'foreign_rev.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))

    # Build a fully-migrated DB, then corrupt its version stamp exactly like
    # the incident DB was.
    command.upgrade(_alembic_config(), 'head')
    bogus_rev = 'deadbeefcafe'
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute('UPDATE alembic_version SET version_num = ?', [bogus_rev])
        conn.commit()
    finally:
        conn.close()

    with pytest.raises(Exception) as excinfo:
        command.upgrade(_alembic_config(), 'head')

    # The error must be identifiable — it should name the missing revision.
    message = str(excinfo.value)
    assert bogus_rev in message, f'error should name the missing revision, got: {message}'


def test_totp_2fa_columns_added_to_users(tmp_path, monkeypatch):
    """Fresh DB → upgrade head adds the 3 TOTP 2FA columns to `users` (Phase D)."""
    db_path = tmp_path / 'totp.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    command.upgrade(_alembic_config(), 'head')

    cols = _columns(db_path, 'users')
    for column in TOTP_2FA_COLUMNS:
        assert column in cols, f'migration did not add column {column!r}'

    # totp_enabled defaults to 0 (server_default) — existing rows are not 2FA.
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            ['u', 'h', 'user'],
        )
        conn.commit()
        row = conn.execute(
            'SELECT totp_enabled, totp_secret, recovery_codes FROM users WHERE username = ?',
            ['u'],
        ).fetchone()
    finally:
        conn.close()
    assert row is not None
    assert row[0] == 0
    assert row[1] is None
    assert row[2] is None
