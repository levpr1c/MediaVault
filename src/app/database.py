"""SQLite БД: управление соединениями, схема, категоризация тегов.

Экспорт: get_db (deprecated),
         _has_non_meta_tags, _ensure_categories, _ensure_r34_categories,
         _ensure_common_meta, _categorize_r34_tag,
         find_file_in_db, _remove_stale_record, _relocate_or_clean, _get_tag_categories,
         _COMMON_META_TAGS, _R34_CAT_PREFIXES, _R34_TAG_INFO_MAP, _NHENTAI_TYPE_MAP,
         async_engine, async_session_factory, get_async_session, _db_gate
"""

from __future__ import annotations

import asyncio
import os
import sqlite3
import time
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from sqlalchemy import event, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from .config import _DB_PATH, META_TAGS, _ensure_db_dir
from .logging_setup import get_logger
from .services.cache import tag_read_cache
from .state import settings

log = get_logger(__name__)

# ── Соединение с БД (sync) ──

def get_db():
    """Opens a DB connection with WAL mode and generous busy timeout.

    DEPRECATED: sync-путь сохранён только как re-export для плагинов
    (src/app/__init__.py). Новый код должен использовать `get_async_session()`.
    """
    _ensure_db_dir()
    conn = sqlite3.connect(_DB_PATH, timeout=30)
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA busy_timeout=30000')
    conn.execute('PRAGMA synchronous=NORMAL')
    return conn


# ── Async SQLAlchemy engine ──

def _build_async_db_url() -> str:
    """Формирует async URL подключения к SQLite БД."""
    db_path = os.path.abspath(_DB_PATH)
    return f'sqlite+aiosqlite:///{db_path}'


async_engine = create_async_engine(
    _build_async_db_url(),
    echo=False,
    connect_args={'timeout': 30},
)

async_session_factory = async_sessionmaker(
    bind=async_engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


class _DBGate:
    """Readers-writer gate: много конкурентных сессий БД, эксклюзивный swap.

    Reader'ы (get_async_session) конкурируют свободно, но ждут, пока
    писатель (импорт БД) не закончит критическую секцию; писатель ждёт,
    пока reader'ы полностью уйдут. asyncio.Condition завязывается на loop,
    а модульный синглтон живёт в приложении (один loop) и в тестах
    (TestClient создаёт свежий loop на каждый контекст) — при смене loop
    Condition пересоздаётся.
    """

    def __init__(self) -> None:
        self._readers = 0
        self._writer_waiting = False
        self._bound_loop: asyncio.AbstractEventLoop | None = None
        self._cond: asyncio.Condition | None = None

    def _condition(self) -> asyncio.Condition:
        loop = asyncio.get_running_loop()
        if self._cond is None or self._bound_loop is not loop:
            self._cond = asyncio.Condition()
            self._bound_loop = loop
        return self._cond

    @asynccontextmanager
    async def read(self):
        cond = self._condition()
        async with cond:
            while self._writer_waiting:
                await cond.wait()
            self._readers += 1
        try:
            yield
        finally:
            async def _release() -> None:
                cond = self._condition()
                async with cond:
                    self._readers -= 1
                    if self._readers == 0 and self._writer_waiting:
                        cond.notify_all()

            _release_task = asyncio.ensure_future(_release())
            try:
                await asyncio.shield(_release_task)
            except asyncio.CancelledError:
                await _release_task
                raise

    @asynccontextmanager
    async def write(self):
        cond = self._condition()
        async with cond:
            self._writer_waiting = True
            while self._readers > 0:
                await cond.wait()
        try:
            yield
        finally:
            cond = self._condition()
            async with cond:
                self._writer_waiting = False
                cond.notify_all()


_db_gate = _DBGate()


@event.listens_for(async_engine.sync_engine, 'connect')
def _set_sqlite_pragma(dbapi_connection, connection_record):
    """Применяет PRAGMA на каждое async-соединение (aiosqlite сам их не ставит)."""
    cursor = dbapi_connection.cursor()
    cursor.execute('PRAGMA journal_mode=WAL')
    cursor.execute('PRAGMA busy_timeout=30000')
    cursor.execute('PRAGMA synchronous=NORMAL')
    cursor.close()


@asynccontextmanager
async def get_async_session() -> AsyncGenerator[AsyncSession, None]:
    """Async context manager для получения сессии SQLAlchemy.

    Usage:
        async with get_async_session() as session:
            result = await session.execute(select(File))

    Сессия создаётся и живёт внутри read-секции _db_gate — swap БД
    (импорт) ждёт её завершения и гарантированно не пересекается с ней.

    Close защищён от cancel через asyncio.shield; узкий suppress — только
    OperationalError('no active connection') и только на cancel-unwind
    (CancelledError/GeneratorExit), сам cancel всегда пробрасывается.
    Upstream AsyncSession.__aexit__ (SQLAlchemy 2.0.52) уже делает
    create_task(close) + shield, поэтому жизненный цикл ведём вручную —
    ровно один shield, без двойного щита.
    """
    async with _db_gate.read():
        session = async_session_factory()
        cancel_unwinding = False
        try:
            yield session
        except (asyncio.CancelledError, GeneratorExit):
            cancel_unwinding = True
            raise
        finally:
            try:
                await asyncio.shield(session.close())
            except OperationalError as exc:
                if 'no active connection' not in str(exc) or not cancel_unwinding:
                    raise
                log.warning(
                    'get_async_session suppressed OperationalError on cancel unwind',
                    exc=exc,
                )


# ── Проверка мета-тегов ──

_ASPECT_RATIO_RE = __import__('re').compile(r'^\d+:\d+$')


def _has_non_meta_tags(tag_str: str) -> bool:
    """Return True if tag_str contains any tag not in META_TAGS and not an aspect-ratio auto-tag."""
    return any(
        t.strip() and t.strip() not in META_TAGS and not _ASPECT_RATIO_RE.match(t.strip())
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

# Authoritative per-tag types from Rule34 `fields=tag_info` (wire strings
# only — never int ids, never rule34Py's internal enum). Unknown/unexpected
# type strings fall back to 'general'.
_R34_TAG_INFO_MAP = {
    'tag': 'general',
    'artist': 'artist',
    'character': 'character',
    'copyright': 'copyright',
    'metadata': 'meta',
}


def _normalize_r34_tag_info(tag_info) -> dict:
    """Normalize tag_info to {tag_name: type_string}.

    Accepts the dict already produced by ApiRawBackend._parse_r34_tag_info
    ({tag: type}) or a verbatim wire list [{"tag":.., "type":.., ...}].
    Anything else (None, missing field, wrong shape) → {} so callers fall
    back to the `_categorize_r34_tag` heuristic byte-identically.
    """
    if not tag_info:
        return {}
    if isinstance(tag_info, dict):
        return {k: v for k, v in tag_info.items() if isinstance(k, str) and isinstance(v, str)}
    if isinstance(tag_info, list):
        result = {}
        for entry in tag_info:
            if not isinstance(entry, dict):
                continue
            name = entry.get('tag', entry.get('name'))
            typ = entry.get('type')
            if isinstance(name, str) and isinstance(typ, str) and name and typ:
                result[name] = typ
        return result
    return {}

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


async def _ensure_common_meta(session: AsyncSession):
    """Добавляет категорию 'meta' и заполняет её типовыми мета-тегами."""
    await session.execute(
        text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES ('meta', '#999999')")
    )
    meta_exists = (
        await session.execute(text("SELECT color FROM tag_categories WHERE name = 'meta'"))
    ).fetchone()
    if not meta_exists:
        await session.execute(
            text("INSERT INTO tag_categories (name, color) VALUES ('meta', '#999999')")
        )
    for tag in _COMMON_META_TAGS:
        await session.execute(
            text(
                "INSERT OR IGNORE INTO tag_category_members "
                "(tag_name, category, source, last_updated, site_id) "
                "VALUES (:tag, 'meta', 'auto', :ts, '')"
            ),
            {'tag': tag, 'ts': int(time.time())},
        )


async def _ensure_categories(dan_result, source='danbooru'):
    """Создаёт категории из Danbooru-ответа (artist, character, copyright, meta, general).

    E621 reuses the same native bucket shape (tag_artist/tag_character/
    tag_copyright/tag_general/tag_meta) — pass source='e621' so rows keep
    their own merge-only source value. Realbooru/Gelbooru expose NO typed
    buckets anywhere, so they intentionally stay on the untyped heuristic
    path (no fake category types are invented for them).
    """
    if not dan_result:
        return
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
    async with get_async_session() as session:
        for field, cat_name in cats.items():
            tags = dan_result.get(field, [])
            if not tags:
                continue
            await session.execute(
                text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                {'name': cat_name, 'color': cat_colors[cat_name]},
            )
            for tag in tags:
                await session.execute(
                    text("""
                        INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                        VALUES (:tag, :cat, :source, :ts, '')
                        ON CONFLICT(tag_name) DO UPDATE SET
                            category = excluded.category,
                            source = :source,
                            last_updated = excluded.last_updated
                    """),
                    {'tag': tag, 'cat': cat_name, 'source': source, 'ts': int(time.time())},
                )
        await _ensure_common_meta(session)
        await session.commit()


async def _categorize_r34_tag(tag: str) -> str:
    """Determine category for an R34 tag: check DB membership first, then heuristic prefix."""
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                row = (
                    await session.execute(
                        text("SELECT category FROM tag_category_members WHERE tag_name = :tag"),
                        {'tag': tag},
                    )
                ).fetchone()
            if row:
                return row[0]
        except Exception as _exc:
            log.error('_categorize_r34_tag suppressed Exception', exc=_exc)
    if ':' in tag:
        prefix = tag.split(':', 1)[0].lower()
        if prefix in _R34_CAT_PREFIXES:
            return _R34_CAT_PREFIXES[prefix]
    return 'general'


async def _ensure_r34_categories(r34_tags, tag_info=None):
    """Insert R34 tags into tag_category_members with cross-referenced or heuristic categories."""
    if not r34_tags:
        return
    if not os.path.exists(_DB_PATH):
        return
    type_lookup = _normalize_r34_tag_info(tag_info)
    try:
        async with get_async_session() as session:
            await _ensure_common_meta(session)
            cat_color_map = {
                'artist': '#ff4444', 'character': '#44cc44', 'copyright': '#4488ff',
                'translator': '#ff8800', 'general': '#cccccc', 'meta': '#999999',
            }
            for tag in r34_tags:
                if tag in type_lookup:
                    raw = type_lookup[tag]
                    cat = _R34_TAG_INFO_MAP.get(raw.strip().lower(), 'general') if isinstance(raw, str) else 'general'
                else:
                    cat = await _categorize_r34_tag(tag)
                await session.execute(
                    text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                    {'name': cat, 'color': cat_color_map.get(cat, '#cccccc')},
                )
                await session.execute(
                    text("""
                        INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                        VALUES (:tag, :cat, 'rule34', :ts, '')
                        ON CONFLICT(tag_name) DO UPDATE SET
                            category = excluded.category,
                            source = 'rule34',
                            last_updated = excluded.last_updated,
                            site_id = excluded.site_id
                    """),
                    {'tag': tag, 'cat': cat, 'ts': int(time.time())},
                )
            await session.commit()
    except Exception as _exc:
        log.error('_ensure_r34_categories suppressed Exception', exc=_exc)


# ── Поиск и очистка записей ──

async def find_file_in_db(file_rel_path):
    if not os.path.exists(_DB_PATH):
        return None
    try:
        attempts = [
            file_rel_path,
            '/' + file_rel_path,
            file_rel_path.lstrip('/'),
        ]
        if settings.get('media_dir'):
            md = str(settings['media_dir']).rstrip('/')
            child = os.path.basename(md)
            if child:
                attempts.append(child + '/' + file_rel_path.lstrip('/'))
        attempts.append(os.path.basename(file_rel_path))
        row = None
        async with get_async_session() as session:
            for a in attempts:
                result = await session.execute(
                    text('SELECT path, name, tags, type FROM files WHERE path = :path'),
                    {'path': a},
                )
                row = result.fetchone()
                if row:
                    break
        if row:
            return {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
    except Exception as _exc:
        log.error('find_file_in_db suppressed Exception', exc=_exc)
    return None


async def _remove_stale_record(session: AsyncSession, rel_path, reason=''):
    log.warning('stale record: — removing from DB', path=rel_path, reason=reason)
    try:
        await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': rel_path})
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': rel_path})
        return True
    except Exception as e:
        log.error('stale record: failed to remove', path=rel_path, error=e)
        return False


async def _relocate_or_clean(old_rel_path):
    """Search for a file by basename in media_dir. If found, update DB path.
    If not found, delete the stale DB record. Returns new safe path or None."""
    md = str(settings.get('media_dir', ''))
    if not md or not os.path.isdir(md):
        return None
    basename = os.path.basename(old_rel_path)
    found = None
    for root, _, files in os.walk(md):
        for f in files:
            if f == basename:
                found = os.path.join(root, f)
                break
        if found:
            break
    if found:
        new_rel = os.path.relpath(found, md)
        if os.path.exists(_DB_PATH):
            try:
                async with get_async_session() as session:
                    await session.execute(
                        text('UPDATE files SET path = :new_path WHERE path = :old_path'),
                        {'new_path': new_rel, 'old_path': old_rel_path},
                    )
                    await session.commit()
                log.info('[Relocate] →', old_rel_path=old_rel_path, new_rel=new_rel)
            except Exception as e:
                log.error('[Relocate] DB update failed', error=e)
        return found
    # Guard: if media_dir appears unmounted (empty), do NOT delete records
    try:
        entries = [e for e in os.listdir(md) if not e.startswith('.')]
        if not entries:
            log.info(
                '[Relocate] media_dir empty/unmounted, skip delete for',
                old_rel_path=old_rel_path,
            )
            return None
    except Exception:
        return None
    # Not found → delete stale record
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': old_rel_path})
                await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': old_rel_path})
                await session.commit()
            log.info('[Relocate] Deleted stale DB record', old_rel_path=old_rel_path)
        except Exception as e:
            log.error('[Relocate] DB delete failed', error=e)
    return None


async def _get_tag_categories():
    """Returns ({tag: color}, {tag: (category, color)}) dicts (кэш ~60s)."""
    cached = tag_read_cache.get('tag_category_map')
    if isinstance(cached, tuple):
        return cached
    try:
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text(
                        'SELECT m.tag_name, m.category, c.color FROM tag_category_members m '
                        'JOIN tag_categories c ON m.category = c.name'
                    )
                )
            ).fetchall()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        result = (tag_colors, cat_map)
        tag_read_cache['tag_category_map'] = result
        return result
    except Exception:
        return {}, {}
