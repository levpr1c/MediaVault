"""baseline schema — полная схема БД (squash cfe59c303402)

Revision ID: 61d7cb7f61ee
Revises:
Create Date: 2026-08-04 06:40:00.000000

Сквош бывшей cfe59c303402 (ALTER-only, down_revision=None) в полный baseline.

Проблемы старой миграции:
1. Она была ALTER-only и падала на чистой БД — "no such table: files".
2. scan.py:380/:598 делает INSERT с 14 колонками files (включая
   content_rating/content_class/source_site), но таблица files на живой БД
   имеет только 11 колонок → INSERT молча падал (кроме строки :384).

Эта миграция:
- CREATE TABLE IF NOT EXISTS для всех 11 таблиц из models.py
  (target_metadata), включая tag_aliases;
- Guarded ALTER: добавляет content_rating/content_class/source_site
  только если их нет — чинит живой БД без пересоздания таблицы;
- CREATE INDEX IF NOT EXISTS idx_files_phash (идемпотентно);
- Не трогает legacy-таблицы (comic_tags, find_originals_progress,
  migratehistory), не удаляет дублирующий индекс files_phash.

Дефолты повторяют фактическую схему database.py _ensure_db_schema()
(живая БД), т.к. приложение вставляет raw-SQL без Python-side дефолтов
моделей (comics.py:108 без tags, admin.py:78 без created_at,
tagfetch.py:222 без folder_type/phash и т.д.).
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op


def _has_column(insp, table: str, column: str) -> bool:
    """SQLAlchemy 2.0: Inspector.has_column удалён — проверка через get_columns."""
    return any(c['name'] == column for c in insp.get_columns(table))


# revision identifiers, used by Alembic.
revision: str = '61d7cb7f61ee'
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    # ── Таблицы (CREATE TABLE IF NOT EXISTS — идемпотентно для существующих БД) ──
    op.execute(
        """CREATE TABLE IF NOT EXISTS files (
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
            phash TEXT DEFAULT '',
            content_rating TEXT,
            content_class TEXT,
            source_site TEXT
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS file_tags (
            path TEXT NOT NULL,
            tag TEXT NOT NULL,
            source TEXT DEFAULT 'nhentai',
            PRIMARY KEY (path, tag),
            FOREIGN KEY (path) REFERENCES files(path) ON DELETE CASCADE
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS tag_categories (
            name TEXT PRIMARY KEY,
            color TEXT NOT NULL
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS tag_category_members (
            tag_name TEXT PRIMARY KEY,
            category TEXT NOT NULL,
            source TEXT DEFAULT 'auto',
            site_id TEXT DEFAULT '',
            last_updated INTEGER DEFAULT 0,
            data TEXT DEFAULT '{}'
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS auto_scan (
            path TEXT PRIMARY KEY,
            scanned_at INTEGER NOT NULL
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS scan_results (
            path TEXT PRIMARY KEY,
            tags_found INTEGER DEFAULT 1,
            found_at INTEGER NOT NULL
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS thumbnail_cache (
            path TEXT PRIMARY KEY,
            data BLOB NOT NULL,
            mtime INTEGER NOT NULL
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS comics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            cover_path TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            source TEXT DEFAULT '',
            source_id TEXT DEFAULT '',
            tags TEXT DEFAULT ''
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS comic_pages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            comic_id INTEGER NOT NULL,
            page_number INTEGER NOT NULL,
            file_path TEXT NOT NULL,
            FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT DEFAULT 'user',
            created_at INTEGER DEFAULT (strftime('%s', 'now'))
        )"""
    )
    op.execute(
        """CREATE TABLE IF NOT EXISTS tag_aliases (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_tag VARCHAR(255) NOT NULL,
            target_tag VARCHAR(255) NOT NULL,
            source VARCHAR(50) NOT NULL,
            created_at DATETIME NOT NULL
        )"""
    )

    # ── Guarded ALTER: недостающие колонки files (фикс молчаливого отказа scan.py) ──
    if not _has_column(insp, 'files', 'content_rating'):
        op.add_column('files', sa.Column('content_rating', sa.Text(), nullable=True))
    if not _has_column(insp, 'files', 'content_class'):
        op.add_column('files', sa.Column('content_class', sa.Text(), nullable=True))
    if not _has_column(insp, 'files', 'source_site'):
        op.add_column('files', sa.Column('source_site', sa.Text(), nullable=True))

    # ── Индекс (идемпотентно; существующий дубликат files_phash не трогаем) ──
    op.execute('CREATE INDEX IF NOT EXISTS idx_files_phash ON files(phash)')


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    # Откатываем только то, что добавила эта миграция.
    for column in ('content_rating', 'content_class', 'source_site'):
        if _has_column(insp, 'files', column):
            op.drop_column('files', column)

    if insp.has_table('tag_aliases'):
        op.drop_table('tag_aliases')
