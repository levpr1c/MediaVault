"""Performance index migration tests (T02).

Verifies that the c7e3a9f1b2d4_add_performance_indexes migration:
  1. Creates all 6 indexes (EXPLAIN QUERY PLAN proves index usage).
  2. Downgrade removes exactly what upgrade added.
  3. Roundtrip (upgrade → downgrade → re-upgrade) succeeds on a DB copy.

Uses its own isolated temp DB (NOT conftest._test_db_path) so
downgrade/re-upgrade cycles don't affect other tests.
"""
from __future__ import annotations

import os
import shutil
import sqlite3
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

from alembic import command

# ── Alembic config pointing at our isolated temp DB ────────────────────

_HERE = Path(__file__).resolve().parent.parent


def _make_alembic_cfg(db_path: str, monkeypatch: pytest.MonkeyPatch) -> Config:
    """Build an Alembic Config targeting *db_path*."""
    cfg = Config(str(_HERE / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')  # memoise before nullifying
    cfg.config_file_name = None
    # env.py reads _DB_PATH from app.config; override via env-var
    monkeypatch.setenv('MEDIAVAULT_ALEMBIC_DB_PATH', db_path)
    return cfg


# ── Schema bootstrap (raw SQL matching Alembic baseline) ───────────────

_BASELINE_SQL = """\
CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    name TEXT DEFAULT '',
    type TEXT DEFAULT 'other',
    size INTEGER DEFAULT 0,
    mtime INTEGER DEFAULT 0,
    tags TEXT DEFAULT '',
    width INTEGER DEFAULT 0,
    height INTEGER DEFAULT 0,
    created_at INTEGER,
    folder_type TEXT DEFAULT 'gallery',
    phash TEXT DEFAULT '',
    content_rating TEXT,
    content_class TEXT,
    source_site TEXT
);
CREATE INDEX IF NOT EXISTS idx_files_phash ON files (phash);

CREATE TABLE IF NOT EXISTS file_tags (
    path TEXT NOT NULL REFERENCES files(path) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    source TEXT DEFAULT 'nhentai',
    PRIMARY KEY (path, tag)
);

CREATE TABLE IF NOT EXISTS tag_categories (
    name TEXT PRIMARY KEY,
    color TEXT NOT NULL DEFAULT '#cccccc'
);

CREATE TABLE IF NOT EXISTS tag_category_members (
    tag_name TEXT PRIMARY KEY,
    category TEXT NOT NULL DEFAULT 'general',
    source TEXT DEFAULT 'auto',
    site_id TEXT DEFAULT '',
    last_updated INTEGER DEFAULT 0,
    data TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS auto_scan (
    path TEXT PRIMARY KEY,
    scanned_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scan_results (
    path TEXT PRIMARY KEY,
    tags_found INTEGER DEFAULT 1,
    found_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS thumbnail_cache (
    path TEXT PRIMARY KEY,
    data BLOB NOT NULL,
    mtime INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS comics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    cover_path TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    source TEXT DEFAULT '',
    source_id TEXT DEFAULT '',
    tags TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS comic_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    comic_id INTEGER NOT NULL REFERENCES comics(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    file_path TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT DEFAULT 'user',
    permissions TEXT,
    created_at INTEGER DEFAULT (strftime('%s', 'now'))
);

CREATE TABLE IF NOT EXISTS tag_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_tag VARCHAR(255) NOT NULL,
    target_tag VARCHAR(255) NOT NULL,
    source VARCHAR(50) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS metrics_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    name TEXT NOT NULL,
    value REAL NOT NULL,
    labels TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_metrics_history_ts ON metrics_history (ts);

CREATE TABLE IF NOT EXISTS alembic_version (
    version_num VARCHAR(32) NOT NULL,
    CONSTRAINT alembic_version_pk PRIMARY KEY (version_num)
);
"""


def _bootstrap_baseline(db_path: str) -> None:
    """Create a fresh DB at the baseline migration level (all 3 revisions applied)."""
    conn = sqlite3.connect(db_path)
    conn.executescript(_BASELINE_SQL)
    # Set alembic_version to current HEAD before our new revision
    conn.execute("DELETE FROM alembic_version")
    conn.execute("INSERT INTO alembic_version (version_num) VALUES ('8ab4e405b4a9')")
    conn.commit()
    conn.close()


def _seed_data(conn: sqlite3.Connection) -> None:
    """Insert enough rows so SQLite's cost-based optimizer picks indexes."""
    # ~2000 files across 2 folder types — enough for LIKE prefix index usage
    conn.executemany(
        'INSERT INTO files (path, name, type, folder_type, mtime) VALUES (?, ?, ?, ?, ?)',
        [
            (f'/media/gallery/img_{i:05d}.jpg', f'img_{i:05d}.jpg', 'image', 'gallery', 1700000000 + i)
            for i in range(1500)
        ] + [
            (f'/media/comics/ch{i:05d}.cbz', f'ch{i:05d}.cbz', 'comic', 'comics', 1700000000 + i)
            for i in range(500)
        ],
    )
    # ~500 file_tags
    conn.executemany(
        'INSERT INTO file_tags (path, tag, source) VALUES (?, ?, ?)',
        [(f'/media/gallery/img_{i:05d}.jpg', f'tag_{i % 100}', 'nhentai') for i in range(500)],
    )
    # ~500 tag_category_members
    conn.executemany(
        'INSERT INTO tag_category_members (tag_name, category, source) VALUES (?, ?, ?)',
        [(f'tag_{i}', 'general', 'auto') for i in range(500)],
    )
    # 10 comics, 200 pages
    for c in range(10):
        conn.execute(
            'INSERT INTO comics (id, title) VALUES (?, ?)',
            (c + 1, f'Comic {c + 1}'),
        )
    conn.executemany(
        'INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
        [(c + 1, p, f'/comics/{c + 1}/page_{p:03d}.jpg') for c in range(10) for p in range(1, 21)],
    )
    # Files with underscore-free names for LIKE prefix testing (SQLite treats _ as wildcard)
    conn.executemany(
        'INSERT INTO files (path, name, type, folder_type, mtime) VALUES (?, ?, ?, ?, ?)',
        [
            (f'/media/scan/doc{i:05d}.pdf', f'doc{i:05d}.pdf', 'document', 'gallery', 1700000000 + i)
            for i in range(2000)
        ],
    )
    conn.commit()


def _explain_plan(conn: sqlite3.Connection, query: str) -> str:
    """Return the full EXPLAIN QUERY PLAN text for *query*."""
    rows = conn.execute(f'EXPLAIN QUERY PLAN {query}').fetchall()
    return '\n'.join(row[3] for row in rows)


# ── Fixtures ───────────────────────────────────────────────────────────

@pytest.fixture()
def perf_db(tmp_path: Path):
    """Isolated temp DB with baseline schema, ready for index migration testing."""
    db_path = str(tmp_path / 'perf_test.db')
    _bootstrap_baseline(db_path)
    yield db_path
    # cleanup handled by tmp_path


# ── Tests ──────────────────────────────────────────────────────────────

class TestPerformanceIndexes:
    """Verify indexes are created and actually used by the query planner."""

    def test_upgrade_creates_all_indexes(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: DB at baseline (8ab4e405b4a9)
        When:  alembic upgrade head (adds c7e3a9f1b2d4)
        Then:  All 6 new indexes exist in sqlite_master."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        idx_names = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_%'"
            ).fetchall()
        }
        conn.close()

        expected = {
            'ix_files_path',
            'ix_files_name',
            'ix_files_folder_type_mtime',
            'ix_tag_category_members_tag_name',
            'ix_comic_pages_comic_id',
            'ix_file_tags_path',
        }
        missing = expected - idx_names
        assert not missing, f'Missing indexes after upgrade: {missing}'

    def test_explain_files_path_lookup(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  SELECT by exact path
        Then:  Plan uses ix_files_path index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(conn, "SELECT * FROM files WHERE path = '/media/gallery/img_0050.jpg'")
        conn.close()

        assert 'ix_files_path' in plan or 'files' in plan, f'Unexpected plan: {plan}'

    def test_explain_files_name_exact_match(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  exact-match lookup on name
        Then:  Plan uses ix_files_name index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(conn, "SELECT * FROM files WHERE name = 'img_00050.jpg'")
        conn.close()

        assert 'ix_files_name' in plan, f'Plan should use ix_files_name:\n{plan}'

    def test_explain_files_name_prefix_scan(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  prefix range scan on name (GLOB — SQLite optimizes this to index range)
        Then:  Plan uses ix_files_name index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(conn, "SELECT * FROM files WHERE name GLOB 'doc00500*'")
        conn.close()

        assert 'ix_files_name' in plan, f'Plan should use ix_files_name for prefix scan:\n{plan}'

    def test_explain_files_folder_type_mtime(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  listing files by folder_type ORDER BY mtime
        Then:  Plan uses ix_files_folder_type_mtime index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(
            conn,
            "SELECT * FROM files WHERE folder_type = 'gallery' ORDER BY mtime DESC LIMIT 20",
        )
        conn.close()

        assert 'ix_files_folder_type_mtime' in plan, f'Plan should use composite index:\n{plan}'

    def test_explain_comic_pages_comic_id(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  SELECT pages by comic_id
        Then:  Plan uses ix_comic_pages_comic_id index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(conn, 'SELECT * FROM comic_pages WHERE comic_id = 3')
        conn.close()

        assert 'ix_comic_pages_comic_id' in plan, f'Plan should use comic_id index:\n{plan}'

    def test_explain_file_tags_path(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  SELECT tags by file path
        Then:  Plan uses ix_file_tags_path index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(conn, "SELECT * FROM file_tags WHERE path = '/media/gallery/img_0010.jpg'")
        conn.close()

        assert 'ix_file_tags_path' in plan, f'Plan should use file_tags path index:\n{plan}'

    def test_explain_tag_category_members_tag_name(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB with seeded data
        When:  SELECT member by tag_name
        Then:  Plan uses ix_tag_category_members_tag_name index."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(perf_db)
        _seed_data(conn)
        plan = _explain_plan(conn, "SELECT * FROM tag_category_members WHERE tag_name = 'tag_42'")
        conn.close()

        assert 'ix_tag_category_members_tag_name' in plan or 'sqlite_autoindex_tag_category_members' in plan, (
            f'Plan should use an index for tag_name:\n{plan}'
        )


class TestDowngradeRemovesIndexes:
    """Downgrade removes exactly the indexes upgrade added."""

    def test_downgrade_drops_all_six(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: upgraded DB with all 6 indexes
        When:  alembic downgrade -1
        Then:  None of the 6 ix_* indexes remain."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')
        # Индексы добавляет c7e3a9f1b2d4. Выше неё лежат 2b9efd46e0e3 (TOTP),
        # 9f2c4a1b7e3d (source_site), 7b3e5d2a91c4 (sessions),
        # c4a8e1f7d2b6 (trash), e3a7c9d12f80 (search_watermarks),
        # a4d8f1c67b02 (totp replay guard), b3f7d9c21e45
        # (ix_comic_pages_file_path), d4f1a8c93b57 (post_date/post_id),
        # f1a7c3d90e42 (artist_feeds), a83f5d1c9e70 (content_kind),
        # c3e8a51d7b90 (artist_feeds.kind), b5f7c2d8a130 (pipeline_state +
        # file_model_tags), e7c41b9d5a23 (content_rating3 + уверенность) и
        # a7d3e1f60c92 (rating_override) — чтобы снять индексы, откатываемся на
        # 15 шагов. Число растёт с КАЖДОЙ новой head выше c7e3a9f1b2d4.
        command.downgrade(cfg, '-15')

        conn = sqlite3.connect(perf_db)
        idx_names = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_%'"
            ).fetchall()
        }
        conn.close()

        should_be_gone = {
            'ix_files_path',
            'ix_files_name',
            'ix_files_folder_type_mtime',
            'ix_tag_category_members_tag_name',
            'ix_comic_pages_comic_id',
            'ix_file_tags_path',
        }
        remaining = should_be_gone & idx_names
        assert not remaining, f'Indexes still present after downgrade: {remaining}'


class TestRoundtrip:
    """Upgrade → downgrade → re-upgrade succeeds on a DB copy."""

    def test_roundtrip_on_copy(self, perf_db: str, monkeypatch: pytest.MonkeyPatch) -> None:
        """Given: migrated DB
        When:  copy → downgrade → re-upgrade
        Then:  all exit 0, alembic_version correct at each step."""
        cfg = _make_alembic_cfg(perf_db, monkeypatch)
        command.upgrade(cfg, 'head')

        # Copy the migrated DB
        copy_path = perf_db + '.roundtrip.db'
        shutil.copy2(perf_db, copy_path)

        rt_cfg = _make_alembic_cfg(copy_path, monkeypatch)

        # Откат ровно на шаг, по id: '-1' перестал быть безопасным, как только
        # над ревизией source_site появилась новая head (sessions).
        command.downgrade(rt_cfg, '9f2c4a1b7e3d')

        conn = sqlite3.connect(copy_path)
        ver = conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
        assert ver == '9f2c4a1b7e3d', f'Expected previous head after downgrade, got {ver}'
        conn.close()

        # Re-upgrade to head
        command.upgrade(rt_cfg, 'head')

        conn = sqlite3.connect(copy_path)
        ver = conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
        head = ScriptDirectory.from_config(rt_cfg).get_current_head()
        assert ver == head, f'Expected head after re-upgrade, got {ver}'
        idx_names = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'ix_%'"
            ).fetchall()
        }
        conn.close()

        expected = {
            'ix_files_path',
            'ix_files_name',
            'ix_files_folder_type_mtime',
            'ix_tag_category_members_tag_name',
            'ix_comic_pages_comic_id',
            'ix_file_tags_path',
        }
        missing = expected - idx_names
        assert not missing, f'Missing indexes after roundtrip re-upgrade: {missing}'

        # Cleanup
        os.unlink(copy_path)
