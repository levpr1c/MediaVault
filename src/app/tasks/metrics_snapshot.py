"""Снапшот-таск метрик: пишет metrics_history по интервалу + retention-очистка.

Экспорт: metrics_snapshot_loop, stop, _write_snapshot, _prune_history
"""

import asyncio
import contextlib
import json
import os
import time

from sqlalchemy import text

from ..config import _DB_PATH, UA, load_settings, pinned_transport
from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

_snapshot_running = False


def _clamp_interval(value) -> int:
    try:
        return max(30, int(value))
    except (TypeError, ValueError):
        return 300


async def _collect_db_counts() -> dict[str, float]:
    """Счётчики БД для снапшота (files/comics/users/tags/untagged) + размер файла БД.

    Побочно ставит гейджи metrics.* — collect_snapshot() читает REGISTRY,
    поэтому без установки дашборд видит нули.
    """
    from ..services import metrics  # lazy — конвенция против cycle import

    counts: dict[str, float] = {}
    try:
        async with get_async_session() as session:
            counts['files_total'] = float((await session.execute(text('SELECT COUNT(*) FROM files'))).scalar() or 0)
            counts['comics_total'] = float((await session.execute(text('SELECT COUNT(*) FROM comics'))).scalar() or 0)
            counts['users_total'] = float((await session.execute(text('SELECT COUNT(*) FROM users'))).scalar() or 0)
            counts['tags_total'] = float(
                (await session.execute(text('SELECT COUNT(DISTINCT tag_name) FROM tag_category_members'))).scalar() or 0
            )
            counts['untagged_files_total'] = float(
                (await session.execute(text("SELECT COUNT(*) FROM files WHERE tags IS NULL OR tags = ''"))).scalar() or 0
            )
    except Exception as e:
        log.error('metrics_snapshot: DB counts failed', error=e)
    with contextlib.suppress(OSError):
        counts['db_size_bytes'] = float(os.path.getsize(_DB_PATH))
    # Ключи dict совпадают с именами гейджей в services/metrics.py —
    # устанавливаем только успешно собранные (частичный сбой не затирает старые).
    for name, value in counts.items():
        getattr(metrics, name).set(value)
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

    snap = await _collect_db_counts()
    snap.update(metrics.collect_snapshot())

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


async def _wait_interval() -> int:
    """Ждать интервал из настроек, реагируя на смену значения во время ожидания.

    Сон кусочками по ≤5с: уменьшение интервала в настройках применяется без
    ожидания старого (при 300s новая настройка 30s иначе сработала бы через 5 минут).
    """
    def current_interval() -> int:
        return _clamp_interval(load_settings().get('metrics_snapshot_interval_sec', 300))

    deadline = time.monotonic() + current_interval()
    while time.monotonic() < deadline:
        await asyncio.sleep(min(5.0, max(0.0, deadline - time.monotonic())))
        deadline = min(deadline, time.monotonic() + current_interval())
    return current_interval()


async def _check_source_availability() -> None:
    """Проверить доступность built-in источников → source_status gauge."""
    import time as _time

    import httpx

    from backends import _DEFAULT_BACKEND

    from ..routes.admin_vue import _SOURCE_BASE_URLS, _SOURCE_PING_URLS
    from ..services import metrics

    headers = {'User-Agent': UA}

    async def _probe(client: httpx.AsyncClient, site: str, url: str) -> None:
        t0 = _time.monotonic()
        try:
            resp = await client.get(url)
            ok = 200 <= resp.status_code < 400
            metrics.record_source_status(site, ok, (_time.monotonic() - t0) * 1000)
        except Exception as e:
            log.debug('metrics_snapshot: source unavailable', site=site, error=e)
            metrics.record_source_status(site, False, None)

    # The probe goes through the SAME pinned transport as every other outbound
    # client: the host is resolved once and every answer must be public. Redirects
    # are NOT followed — a 3xx is already `ok` below (200..399), so a source that
    # redirects still reports its latency instead of sending this loop's request
    # to an internal address chosen by the remote.
    async with httpx.AsyncClient(
        timeout=10.0,
        follow_redirects=False,
        headers=headers,
        transport=pinned_transport(load_settings()),
    ) as client:
        probes = []
        for site in _DEFAULT_BACKEND:
            url = _SOURCE_PING_URLS.get(site) or _SOURCE_BASE_URLS.get(site)
            if url:
                probes.append(_probe(client, site, url))
            else:
                metrics.record_source_status(site, False, None)
        if probes:
            await asyncio.gather(*probes)


async def metrics_snapshot_loop() -> None:
    """Бесконечный цикл: интервал из настроек (clamp ≥30), снапшот + retention в итерации."""
    global _snapshot_running
    if _snapshot_running:
        log.debug('metrics_snapshot_loop: already running, skipping duplicate start')
        return
    _snapshot_running = True
    try:
        # Прогрев: первый снапшот сразу, чтобы дашборд не видел нули первые 300с
        try:
            await _write_snapshot()
            await _check_source_availability()
            log.debug('metrics_snapshot: warmup snapshot written')
        except Exception as e:
            log.error('metrics_snapshot: warmup failed', error=e)
        while True:
            interval = await _wait_interval()
            try:
                await _check_source_availability()
                await _write_snapshot()
                log.debug('metrics_snapshot: snapshot written', interval=interval)
            except Exception as e:
                log.error('metrics_snapshot: iteration failed', error=e)
    finally:
        _snapshot_running = False


def stop() -> None:
    """Остановить цикл (noop: задача fire-and-forget, живёт в lifespan)."""
    return None
