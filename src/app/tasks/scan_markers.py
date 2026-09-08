"""Маркеры сканирования: таблицы auto_scan/scan_results, stale-чистка."""

import os
import time

from sqlalchemy import text

from ..config import _DB_PATH
from ..database import get_async_session
from ..helpers import log_debug, log_debug_green, log_debug_red, log_warning


async def ensure_auto_scan_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)'))
            await session.commit()
    except Exception as _exc:
        log_error('ensure_auto_scan_table suppressed Exception: %s', _exc)


async def ensure_scan_results_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)'))
            await session.commit()
    except Exception as _exc:
        log_error('ensure_scan_results_table suppressed Exception: %s', _exc)


async def mark_tags_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 1, :found_at)'),
                                  {'path': rel_path, 'found_at': int(time.time())})
            await session.commit()
        log_debug_green('tags_found marked for %s', rel_path)
    except Exception as _exc:
        log_error('mark_tags_found suppressed Exception: %s', _exc)


async def has_tags_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT 1 FROM scan_results WHERE path = :path AND tags_found = 1'),
                                         {'path': rel_path})).fetchone()
        return row is not None
    except Exception:
        return False


async def mark_tags_not_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 0, :found_at)'),
                                  {'path': rel_path, 'found_at': int(time.time())})
            await session.commit()
        log_debug_red('tags_not_found marked for %s', rel_path)
    except Exception as _exc:
        log_error('mark_tags_not_found suppressed Exception: %s', _exc)


async def was_tags_not_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT 1 FROM scan_results WHERE path = :path AND tags_found = 0'),
                                         {'path': rel_path})).fetchone()
        return row is not None
    except Exception:
        return False


async def is_auto_scanned(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT 1 FROM auto_scan WHERE path = :path'),
                                         {'path': rel_path})).fetchone()
        return row is not None
    except Exception:
        return False


async def mark_auto_scanned(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR IGNORE INTO auto_scan (path, scanned_at) VALUES (:path, :scanned_at)'),
                                  {'path': rel_path, 'scanned_at': int(time.time())})
            await session.commit()
    except Exception as _exc:
        log_error('mark_auto_scanned suppressed Exception: %s', _exc)


async def get_tag_categories():
    try:
        async with get_async_session() as session:
            rows = (await session.execute(
                text('SELECT m.tag_name, m.category, c.color FROM tag_category_members m JOIN tag_categories c ON m.category = c.name')
            )).fetchall()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}


async def remove_stale_record(session, rel_path, reason=''):
    log_warning('stale record: path=%s reason=%s — removing from DB', rel_path, reason)
    try:
        await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': rel_path})
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': rel_path})
        return True
    except Exception as e:
        log_debug('stale record: failed to remove path=%s: %s', rel_path, e)
        return False