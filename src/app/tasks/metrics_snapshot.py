"""Снапшот-таск метрик: пишет metrics_history по интервалу + retention-очистка.

Экспорт: metrics_snapshot_loop, stop, _write_snapshot, _prune_history
"""

import asyncio
import contextlib
import json
import os
import time

from sqlalchemy import text

from ..config import _DB_PATH, load_settings
from ..database import get_async_session
from ..helpers import log_debug, log_error

_snapshot_running = False


def _clamp_interval(value) -> int:
    try:
        return max(30, int(value))
    except (TypeError, ValueError):
        return 300


async def _collect_db_counts() -> dict[str, float]:
    """Счётчики БД для снапшота (files/comics/users/tags/untagged) + размер файла БД."""
    counts: dict[str, float] = {}
    try:
        async with get_async_session() as session:
            counts['files_total'] = float((await session.execute(text('SELECT COUNT(*) FROM files'))).scalar() or 0)
            counts['comics_total'] = float((await session.execute(text('SELECT COUNT(*) FROM comics'))).scalar() or 0)
            counts['users_total'] = float((await session.execute(text('SELECT COUNT(*) FROM users'))).scalar() or 0)
            counts['tags_total'] = float(
                (await session.execute(text('SELECT COUNT(DISTINCT name) FROM tag_category_members'))).scalar() or 0
            )
            counts['untagged_files_total'] = float(
                (await session.execute(text("SELECT COUNT(*) FROM files WHERE tags IS NULL OR tags = ''"))).scalar() or 0
            )
    except Exception as e:
        log_error('metrics_snapshot: DB counts failed: %s', e)
    with contextlib.suppress(OSError):
        counts['db_size_bytes'] = float(os.path.getsize(_DB_PATH))
    return counts


async def _prune_history(retention_days: int) -> int:
    """Удалить строки metrics_history старше retention_days. Возвращает число удалённых."""
    cutoff = int(time.time()) - retention_days * 86400
    async with get_async_session() as session:
        result = await session.execute(text('DELETE FROM metrics_history WHERE ts < :cutoff'), {'cutoff': cutoff})
        await session.commit()
        return result.rowcount or 0


async def _write_snapshot() -> None:
    """Одна итерация снапшота: собрать метрики + счётчики БД, INSERT, prune, commit."""
    from ..services import metrics  # lazy — конвенция против cycle import

    snap = metrics.collect_snapshot()
    snap.update(await _collect_db_counts())

    now = int(time.time())
    retention_days = max(1, int(load_settings().get('metrics_retention_days', 7) or 7))
    async with get_async_session() as session:
        for name, value in snap.items():
            if isinstance(value, dict):
                for site, v in value.items():
                    await session.execute(
                        text('INSERT INTO metrics_history (ts, name, value, labels) VALUES (:ts, :name, :value, :labels)'),
                        {'ts': now, 'name': name, 'value': float(v), 'labels': json.dumps({'site': site})},
                    )
            else:
                await session.execute(
                    text('INSERT INTO metrics_history (ts, name, value, labels) VALUES (:ts, :name, :value, :labels)'),
                    {'ts': now, 'name': name, 'value': float(value), 'labels': ''},
                )
        await session.execute(
            text('DELETE FROM metrics_history WHERE ts < :cutoff'),
            {'cutoff': now - retention_days * 86400},
        )
        await session.commit()


async def metrics_snapshot_loop() -> None:
    """Бесконечный цикл: интервал из настроек (clamp ≥30), снапшот + retention в итерации."""
    global _snapshot_running
    if _snapshot_running:
        log_debug('metrics_snapshot_loop: already running, skipping duplicate start')
        return
    _snapshot_running = True
    try:
        while True:
            interval = _clamp_interval(load_settings().get('metrics_snapshot_interval_sec', 300))
            await asyncio.sleep(interval)
            try:
                await _write_snapshot()
                log_debug('metrics_snapshot: snapshot written (interval=%ds)', interval)
            except Exception as e:
                log_error('metrics_snapshot: iteration failed: %s', e)
    finally:
        _snapshot_running = False


def stop() -> None:
    """Остановить цикл (noop: задача fire-and-forget, живёт в lifespan)."""
    return None
