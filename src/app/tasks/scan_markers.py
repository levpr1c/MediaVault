"""Маркеры сканирования: таблицы auto_scan/scan_results, stale-чистка."""

import os
import time

from sqlalchemy import text

from ..config import _DB_PATH
from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

# How long a `tags_found = 0` verdict stays authoritative. It answers a
# QUESTION ("we asked both sources, neither had this MD5"), not a fact about
# the file — and a question asked while the proxy was down is answered wrongly.
# A positive verdict is fetched data, so it never expires.
NEGATIVE_VERDICT_TTL_SECONDS = 7 * 86400


async def ensure_auto_scan_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)'))
            await session.commit()
    except Exception as _exc:
        log.error('ensure_auto_scan_table suppressed Exception', exc=_exc)


async def ensure_scan_results_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)'))
            await session.commit()
    except Exception as _exc:
        log.error('ensure_scan_results_table suppressed Exception', exc=_exc)


async def mark_tags_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 1, :found_at)'),
                                  {'path': rel_path, 'found_at': int(time.time())})
            await session.commit()
        log.debug('tags_found marked for', rel_path=rel_path)
    except Exception as _exc:
        log.error('mark_tags_found suppressed Exception', exc=_exc)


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
    """«Оба источника ответили, ни у одного нет этого MD5» — единственный писатель.

    Здесь же ставится `source_site = 'manual'` (владелец, 2026-11-14: «A file
    whose post cannot be found anywhere gets `source_site = 'manual'` — he
    uploads some files himself and they cannot be matched by md5»).

    ПОЧЕМУ ИМЕННО ЗДЕСЬ, и почему это не пишется на скане. Все четыре вызова
    этой функции (`services/tagfetch_save:159`, `services/tagfetch_scan:275`,
    `tasks/tagfetch_gallery:168`, `tasks/tagfetch_retry:246`) стоят под одним и
    тем же условием: лукап СОСТОЯЛСЯ и payload'а не было ни с одного сайта.
    Скан такой уверенности не даёт — он не ходил в сеть и не знает, опознан ли
    пост; писать `manual` на скане значило бы объявить «нигде не нашёлся»
    файлы, которые никто не искал.

    Условия записи (`UPDATE … WHERE`) держат её честной:
    `COALESCE(source_site, '') = ''` — существующий источник НЕ перезаписывается
    никогда (строка с `rule34` остаётся `rule34`), и только при пустом
    источнике путь проверяется на выводимость: `Downloads/Rule34/…` уже говорит
    «rule34», и штамповать ему `manual` было бы прямым противоречием.
    """
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 0, :found_at)'),
                                  {'path': rel_path, 'found_at': int(time.time())})
            await _stamp_manual_source(session, rel_path)
            await session.commit()
        log.debug('tags_not_found marked for', rel_path=rel_path)
    except Exception as _exc:
        log.error('mark_tags_not_found suppressed Exception', exc=_exc)


async def _stamp_manual_source(session, rel_path) -> None:
    """`source_site='manual'` — только пустому источнику и только невыводимому пути.

    Отдельной функцией, а не блоком в `mark_tags_not_found`: у правила есть
    собственный тест, и он должен уметь позвать его один.
    """
    if not rel_path:
        return
    from ..services.content_classifier import infer_site_from_path

    if infer_site_from_path(rel_path) is not None:
        return
    await session.execute(
        text("UPDATE files SET source_site = 'manual' "
             "WHERE path = :path AND COALESCE(source_site, '') = ''"),
        {'path': rel_path},
    )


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


async def should_skip_scan(rel_path, *, force=False):
    """The single skip predicate: `(skip, reason)` for `rel_path`.

    Reasons: `has_tags` (positive verdict, no TTL), `no_tags_found` (negative
    verdict inside the TTL), `stale_negative` / `forced` / `not_scanned`.

    Admitting a row DELETES it from BOTH `scan_results` and `auto_scan`. The
    second delete is load-bearing: `auto_scan` re-blocks the file on the very
    next scan, so clearing only `scan_results` never un-poisoned a file.
    """
    if not os.path.exists(_DB_PATH):
        return False, 'not_scanned'
    reason = 'forced' if force else 'stale_negative'
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT tags_found, found_at FROM scan_results WHERE path = :path'),
                                         {'path': rel_path})).fetchone()
            if row is None:
                reason = 'not_scanned'
            elif not force and int(row[0] or 0) == 1:
                return True, 'has_tags'
            elif not force and (time.time() - int(row[1] or 0)) < NEGATIVE_VERDICT_TTL_SECONDS:
                return True, 'no_tags_found'
            await session.execute(text('DELETE FROM scan_results WHERE path = :path'), {'path': rel_path})
            await session.execute(text('DELETE FROM auto_scan WHERE path = :path'), {'path': rel_path})
            await session.commit()
    except Exception as _exc:
        log.error('should_skip_scan suppressed Exception', exc=_exc)
        return False, 'not_scanned'
    return False, reason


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
        log.error('mark_auto_scanned suppressed Exception', exc=_exc)


async def list_auto_scanned():
    """All paths recorded in auto_scan, oldest scan first.

    Sibling of ``is_auto_scanned``, which is a per-path check only — the table's
    contents were previously unreadable. Backs the "save all from cache" scope
    in auto mode: the set of files the auto scanner has ever touched, across
    sessions, not just the current run's results.
    """
    if not os.path.exists(_DB_PATH):
        return []
    try:
        async with get_async_session() as session:
            rows = (await session.execute(
                text('SELECT path FROM auto_scan ORDER BY scanned_at, path')
            )).fetchall()
        return [r[0] for r in rows]
    except Exception as _exc:
        log.error('list_auto_scanned suppressed Exception', exc=_exc)
        return []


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
    log.warning('stale record — removing from DB', path=rel_path, reason=reason)
    try:
        await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': rel_path})
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': rel_path})
        return True
    except Exception as e:
        log.debug('stale record: failed to remove', path=rel_path, error=e)
        return False