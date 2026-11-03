"""Source-site migration tests (gallery-vue W0-T1).

Verifies the source_site revision (down_revision 2b9efd46e0e3):
  1. Pre-migration `files` has NO source_site column (live-DB snapshot).
  2. `alembic upgrade head` adds nullable source_site + ix_files_source_site.
  3. Backfill infers site ONLY from the Downloads/<Site>/% path convention;
     non-matching paths stay NULL.
  4. Repeat upgrade is a no-op (data unchanged).
  5. Downgrade removes the column/index without touching other data.

Uses its own isolated temp DB (NOT conftest._test_db_path) so
upgrade/downgrade cycles don't affect other tests. The real production DB
is never touched.

Head is resolved from the script directory, not pinned: the source_site
revision stopped being head when pass 1c-1 added `sessions` on top of it, and
relative steps ('-1') therefore no longer land on it. Downgrades here target
the revision by id, so they keep testing THIS revision as later ones accrue.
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
from app.services.content_classifier import infer_site_from_path

_HERE = Path(__file__).resolve().parent.parent

PREV_HEAD = '2b9efd46e0e3'


def _head_revision(cfg: Config) -> str:
    """Actual head id (survives new revisions being stacked on top)."""
    return ScriptDirectory.from_config(cfg).get_current_head()


def _make_alembic_cfg(db_path: str, monkeypatch: pytest.MonkeyPatch) -> Config:
    """Build an Alembic Config targeting *db_path*."""
    cfg = Config(str(_HERE / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')  # memoise before nullifying
    cfg.config_file_name = None
    # env.py reads _DB_PATH from app.config; override via env-var
    monkeypatch.setenv('MEDIAVAULT_ALEMBIC_DB_PATH', db_path)
    return cfg


# Live-DB snapshot: files WITHOUT source_site (11-column shape) + stragglers,
# stamped at the pre-migration head so only the new revision runs.
_OLD_SCHEMA_SQL = """\
CREATE TABLE IF NOT EXISTS files (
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
);
CREATE TABLE IF NOT EXISTS alembic_version (
    version_num VARCHAR(32) NOT NULL,
    CONSTRAINT alembic_version_pk PRIMARY KEY (version_num)
);
"""

_SEED_ROWS = [
    # (path, name, tags) — backfill expectations in test_upgrade_*
    ('Downloads/Rule34/abc123.jpg', 'abc123.jpg', 'photo'),
    ('Downloads/Danbooru/def456.png', 'def456.png', 'landscape'),
    ('Downloads/nHentai/12345/001.jpg', '001.jpg', 'manga'),
    ('Downloads/nhentai/67890/002.jpg', '002.jpg', 'manga'),
    ('Downloads/E-Hentai/ghi789.jpg', 'ghi789.jpg', 'photo'),
    ('Downloads/JoyReactor/post_1/img.jpg', 'img.jpg', 'photo'),
    ('Gallery/local.jpg', 'local.jpg', 'photo'),
    ('Comics/ch1.cbz', 'ch1.cbz', ''),
    ('Downloads/Unknown/xyz.jpg', 'xyz.jpg', 'photo'),
]


def _columns(db_path: str, table: str) -> set[str]:
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(f'PRAGMA table_info({table})').fetchall()
    finally:
        conn.close()
    return {row[1] for row in rows}


def _index_names(db_path: str) -> set[str]:
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()
    finally:
        conn.close()
    return {row[0] for row in rows}


def _site_by_path(db_path: str) -> dict[str, object]:
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute('SELECT path, source_site FROM files').fetchall()
    finally:
        conn.close()
    return {path: site for path, site in rows}


@pytest.fixture()
def old_db(tmp_path: Path):
    """Isolated temp DB shaped like a live DB missing source_site."""
    db_path = str(tmp_path / 'source_site_test.db')
    conn = sqlite3.connect(db_path)
    conn.executescript(_OLD_SCHEMA_SQL)
    conn.executemany(
        'INSERT INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
        [(p, n, 'image', 1000, 1700000000, t) for p, n, t in _SEED_ROWS],
    )
    conn.execute('DELETE FROM alembic_version')
    conn.execute('INSERT INTO alembic_version (version_num) VALUES (?)', [PREV_HEAD])
    conn.commit()
    conn.close()
    yield db_path


class TestInferSiteFromPath:
    def test_known_folders(self) -> None:
        assert infer_site_from_path('Downloads/Rule34/a.jpg') == 'rule34'
        assert infer_site_from_path('Downloads/Danbooru/b.png') == 'danbooru'
        assert infer_site_from_path('Downloads/nHentai/1/01.jpg') == 'nhentai'
        assert infer_site_from_path('Downloads/nhentai/1/01.jpg') == 'nhentai'
        assert infer_site_from_path('Downloads/E-Hentai/x.jpg') == 'ehentai'
        assert infer_site_from_path('Downloads/JoyReactor/p/x.jpg') == 'joyreactor'
        assert infer_site_from_path('Downloads/Realbooru/x.jpg') == 'realbooru'
        assert infer_site_from_path('Downloads/Gelbooru/x.jpg') == 'gelbooru'
        assert infer_site_from_path('Downloads/E621/x.jpg') == 'e621'

    def test_case_insensitive(self) -> None:
        assert infer_site_from_path('downloads/rule34/a.jpg') == 'rule34'
        assert infer_site_from_path('DOWNLOADS/DANBOORU/a.jpg') == 'danbooru'

    def test_non_matching_is_none(self) -> None:
        assert infer_site_from_path('Gallery/a.jpg') is None
        assert infer_site_from_path('Comics/a.cbz') is None
        assert infer_site_from_path('Downloads/Unknown/a.jpg') is None
        assert infer_site_from_path('Downloads/a.jpg') is None
        assert infer_site_from_path('') is None
        assert infer_site_from_path(None) is None


class TestSourceSiteMigration:
    def test_pre_migration_no_column(self, old_db: str) -> None:
        """Snapshot guard: fixture really lacks source_site before migrate."""
        assert 'source_site' not in _columns(old_db, 'files')

    def test_upgrade_adds_column_index_and_backfills(
        self, old_db: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        cfg = _make_alembic_cfg(old_db, monkeypatch)
        command.upgrade(cfg, 'head')

        conn = sqlite3.connect(old_db)
        try:
            ver = conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
        finally:
            conn.close()
        assert ver == _head_revision(cfg)

        cols = _columns(old_db, 'files')
        assert 'source_site' in cols
        assert 'ix_files_source_site' in _index_names(old_db)

        sites = _site_by_path(old_db)
        assert sites['Downloads/Rule34/abc123.jpg'] == 'rule34'
        assert sites['Downloads/Danbooru/def456.png'] == 'danbooru'
        assert sites['Downloads/nHentai/12345/001.jpg'] == 'nhentai'
        assert sites['Downloads/nhentai/67890/002.jpg'] == 'nhentai'
        assert sites['Downloads/E-Hentai/ghi789.jpg'] == 'ehentai'
        assert sites['Downloads/JoyReactor/post_1/img.jpg'] == 'joyreactor'
        # Outside the convention → NULL
        assert sites['Gallery/local.jpg'] is None
        assert sites['Comics/ch1.cbz'] is None
        assert sites['Downloads/Unknown/xyz.jpg'] is None

    def test_repeat_upgrade_is_noop(
        self, old_db: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        cfg = _make_alembic_cfg(old_db, monkeypatch)
        command.upgrade(cfg, 'head')
        before = _site_by_path(old_db)
        command.upgrade(cfg, 'head')
        assert _site_by_path(old_db) == before

    def test_downgrade_removes_column_keeps_data(
        self, old_db: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        cfg = _make_alembic_cfg(old_db, monkeypatch)
        command.upgrade(cfg, 'head')
        # By id, not '-1': later revisions (sessions) sit above this one.
        command.downgrade(cfg, PREV_HEAD)

        cols = _columns(old_db, 'files')
        assert 'source_site' not in cols
        assert 'ix_files_source_site' not in _index_names(old_db)
        # Other data untouched: all 9 rows + original columns intact
        conn = sqlite3.connect(old_db)
        try:
            rows = conn.execute('SELECT path, name, tags FROM files').fetchall()
            ver = conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
        finally:
            conn.close()
        assert len(rows) == len(_SEED_ROWS)
        assert {r[0]: (r[1], r[2]) for r in rows} == {
            p: (n, t) for p, n, t in _SEED_ROWS
        }
        assert ver == PREV_HEAD


class TestRoundtripOnCopy:
    def test_roundtrip_on_copy(
        self, old_db: str, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        cfg = _make_alembic_cfg(old_db, monkeypatch)
        command.upgrade(cfg, 'head')

        copy_path = old_db + '.roundtrip.db'
        shutil.copy2(old_db, copy_path)
        try:
            rt_cfg = _make_alembic_cfg(copy_path, monkeypatch)
            command.downgrade(rt_cfg, PREV_HEAD)
            assert 'source_site' not in _columns(copy_path, 'files')
            command.upgrade(rt_cfg, 'head')
            sites = _site_by_path(copy_path)
            assert sites['Downloads/Rule34/abc123.jpg'] == 'rule34'
            assert sites['Gallery/local.jpg'] is None
        finally:
            os.unlink(copy_path)
