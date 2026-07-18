"""SQLite БД: управление соединениями, схема, категоризация тегов.

Экспорт: get_db, close_db, _ensure_db_schema,
         _has_non_meta_tags, _ensure_categories, _ensure_r34_categories,
         _ensure_common_meta, _categorize_r34_tag,
         _COMMON_META_TAGS, _R34_CAT_PREFIXES, _NHENTAI_TYPE_MAP,
         async_engine, async_session_factory, get_async_session
"""

from __future__ import annotations

import os
import sqlite3
import time
from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from .config import _DB_PATH, _DB_DIR, _ensure_db_dir
from .helpers import log_debug_green, log_debug_red


# ── Соединение с БД (sync) ──

def get_db():
    """Открывает соединение с БД (создаёт папку при необходимости)."""
    _ensure_db_dir()
    conn = sqlite3.connect(_DB_PATH)
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA busy_timeout=15000')
    return conn


def close_db(conn):
    """Закрывает соединение с БД."""
    try:
        conn.close()
    except Exception:
        pass


# ── Async SQLAlchemy engine ──

def _build_async_db_url() -> str:
    """Формирует async URL подключения к SQLite БД."""
    db_path = os.path.abspath(_DB_PATH)
    return f'sqlite+aiosqlite:///{db_path}'


async_engine = create_async_engine(
    _build_async_db_url(),
    echo=False,
    connect_args={'timeout': 15},
)

async_session_factory = async_sessionmaker(
    bind=async_engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def get_async_session() -> AsyncGenerator[AsyncSession, None]:
    """Async context manager для получения сессии SQLAlchemy.

    Usage:
        async with get_async_session() as session:
            result = await session.execute(select(File))
    """
    async with async_session_factory() as session:
        yield session


# ── Проверка мета-тегов ──

_META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}
_ASPECT_RATIO_RE = __import__('re').compile(r'^\d+:\d+$')


def _has_non_meta_tags(tag_str: str) -> bool:
    """Return True if tag_str contains any tag not in META_TAGS and not an aspect-ratio auto-tag."""
    return any(
        t.strip() and t.strip() not in _META_TAGS and not _ASPECT_RATIO_RE.match(t.strip())
        for t in tag_str.split(',')
    )


# ── Категории тегов ──

_COMMON_META_TAGS = [
    'photo', 'video', 'gif', 'animated', 'sound',
    'ratio:1:1', 'ratio:3:2', 'ratio:4:3', 'ratio:5:4', 'ratio:16:9',
    'ratio:16:10', 'ratio:21:9', 'ratio:32:9', 'ratio:9:16',
]

_R34_CAT_PREFIXES = {
    'artist': 'artist',
    'character': 'character',
    'series': 'copyright',
    'copyright': 'copyright',
    'translator': 'translator',
    'meta': 'meta',
}

_NHENTAI_TYPE_MAP = {
    'tag': 'general',
    'artist': 'artist',
    'character': 'character',
    'parody': 'copyright',
    'group': 'general',
    'language': 'meta',
    'category': 'general',
    'other': 'general',
}


def _ensure_common_meta(db):
    """Добавляет категорию 'meta' и заполняет её типовыми мета-тегами."""
    db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES ('meta', '#999999')")
    meta_exists = db.execute("SELECT color FROM tag_categories WHERE name = 'meta'").fetchone()
    if not meta_exists:
        db.execute("INSERT INTO tag_categories (name, color) VALUES ('meta', '#999999')")
    for tag in _COMMON_META_TAGS:
        db.execute(
            "INSERT OR IGNORE INTO tag_category_members (tag_name, category, source, last_updated) "
            "VALUES (?, ?, 'auto', ?)",
            [tag, 'meta', int(time.time())]
        )


def _ensure_categories(dan_result):
    """Создаёт категории из Danbooru-ответа (artist, character, copyright, meta, general)."""
    if not dan_result:
        return
    db = get_db()
    cats = {
        'tag_artist': 'artist',
        'tag_character': 'character',
        'tag_copyright': 'copyright',
        'tag_translator': 'translator',
        'tag_meta': 'meta',
        'tag_general': 'general',
    }
    cat_colors = {
        'artist': '#ff4444',
        'character': '#44cc44',
        'copyright': '#4488ff',
        'translator': '#ff8800',
        'meta': '#999999',
        'general': '#cccccc',
    }
    for field, cat_name in cats.items():
        tags = dan_result.get(field, [])
        if not tags:
            continue
        db.execute(
            "INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
            [cat_name, cat_colors[cat_name]]
        )
        for tag in tags:
            db.execute("""
                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                VALUES (?, ?, 'danbooru', ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    category = excluded.category,
                    source = 'danbooru',
                    last_updated = excluded.last_updated
            """, [tag, cat_name, int(time.time())])
    _ensure_common_meta(db)
    db.commit()
    db.close()


def _categorize_r34_tag(tag: str) -> str:
    """Determine category for an R34 tag: check DB membership first, then heuristic prefix."""
    if os.path.exists(_DB_PATH):
        try:
            db = get_db()
            row = db.execute(
                "SELECT category FROM tag_category_members WHERE tag_name = ?", [tag]
            ).fetchone()
            db.close()
            if row:
                return row[0]
        except Exception:
            pass
    if ':' in tag:
        prefix = tag.split(':', 1)[0].lower()
        if prefix in _R34_CAT_PREFIXES:
            return _R34_CAT_PREFIXES[prefix]
    return 'general'


def _ensure_r34_categories(r34_tags):
    """Insert R34 tags into tag_category_members with cross-referenced or heuristic categories."""
    if not r34_tags:
        return
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = get_db()
        _ensure_common_meta(db)
        cat_color_map = {
            'artist': '#ff4444', 'character': '#44cc44', 'copyright': '#4488ff',
            'translator': '#ff8800', 'general': '#cccccc', 'meta': '#999999',
        }
        for tag in r34_tags:
            cat = _categorize_r34_tag(tag)
            db.execute(
                "INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                [cat, cat_color_map.get(cat, '#cccccc')]
            )
            db.execute("""
                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                VALUES (?, ?, 'rule34', ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    category = excluded.category,
                    source = 'rule34',
                    last_updated = excluded.last_updated
            """, [tag, cat, int(time.time())])
        db.commit()
        db.close()
    except Exception:
        pass


# ── Схема БД ──

def _ensure_db_schema():
    """Create all required tables if they don't exist."""
    _ensure_db_dir()
    try:
        db = get_db()
        db.execute("CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, name TEXT, type TEXT, size INTEGER, mtime INTEGER, tags TEXT, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0, created_at INTEGER, folder_type TEXT DEFAULT 'gallery')")
        db.execute("CREATE TABLE IF NOT EXISTS tag_categories (name TEXT PRIMARY KEY, color TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS tag_category_members (tag_name TEXT PRIMARY KEY, category TEXT NOT NULL, source TEXT DEFAULT 'auto')")
        db.execute("CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS thumbnail_cache (path TEXT PRIMARY KEY, data BLOB NOT NULL, mtime INTEGER NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS comics (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, cover_path TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)")
        db.execute("CREATE TABLE IF NOT EXISTS comic_pages (id INTEGER PRIMARY KEY AUTOINCREMENT, comic_id INTEGER NOT NULL, page_number INTEGER NOT NULL, file_path TEXT NOT NULL, FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE)")
        db.execute("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT DEFAULT 'user', created_at INTEGER DEFAULT (strftime('%s', 'now')))")
        # Миграции
        for attempt in [
            "ALTER TABLE tag_category_members ADD COLUMN source TEXT DEFAULT 'auto'",
            "ALTER TABLE files ADD COLUMN folder_type TEXT DEFAULT 'gallery'",
            "ALTER TABLE tag_category_members ADD COLUMN site_id TEXT DEFAULT ''",
            "ALTER TABLE tag_category_members ADD COLUMN last_updated INTEGER DEFAULT 0",
            "ALTER TABLE tag_category_members ADD COLUMN data TEXT DEFAULT '{}'",
            "ALTER TABLE comics ADD COLUMN source TEXT DEFAULT ''",
            "ALTER TABLE comics ADD COLUMN source_id TEXT DEFAULT ''",
            "ALTER TABLE files ADD COLUMN phash TEXT DEFAULT ''",
        ]:
            try:
                db.execute(attempt)
            except Exception:
                pass  # колонка уже существует
        try:
            db.execute("ALTER TABLE comics ADD COLUMN tags TEXT DEFAULT ''")
        except Exception:
            pass
        try:
            db.execute('CREATE INDEX IF NOT EXISTS idx_files_phash ON files(phash)')
        except Exception:
            pass
        db.execute("CREATE TABLE IF NOT EXISTS file_tags (path TEXT NOT NULL, tag TEXT NOT NULL, source TEXT DEFAULT 'nhentai', PRIMARY KEY (path, tag))")
        db.commit()
        db.close()
    except Exception:
        pass
