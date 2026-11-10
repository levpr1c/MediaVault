"""Фоновая задача: до-заполнить ``files.post_date`` / ``post_id`` у старых файлов.

``post_date`` пишется при загрузке, поэтому у всего, что скачано до появления
колонки (``d4f1a8c93b57``), даты нет. Без неё ленты «Что нового» не могут
применить правило владельца «всё, что вышло после моего последнего скачанного
арта»: ``services.artist_feeds`` честно отвечает ``boundary.source='none'`` и
страница откатывается к «самое новое на источнике».

Задача берёт строки с ``COALESCE(post_date, 0) = 0`` и спрашивает у источника,
которому эта строка принадлежит, дату ЕГО поста. Никакого нового HTTP-клиента:
используется ``backends.api_raw.ApiRawBackend.fetch`` — тот же md5-lookup, что
у tagfetch и content-search.

── ЧТО ИМЕННО ПИШЕТСЯ ─────────────────────────────────────────────────────────
Дата — это СОБСТВЕННАЯ дата источника:
  * rule34   — ``change`` (в ``_fetch_rule34`` он уже разложен в ``changed_at``);
               поля ``created_at`` у DAPI нет вообще, это измерено;
  * danbooru — ``created_at`` (ISO-8601).
Нормализует ``services.db_index.coerce_post_date``: он понимает epoch/int/ISO/ms
и возвращает ``None`` на мусор. ``None`` означает «строку не трогаем», а НЕ
«запишем время скачивания». ``mtime`` в эту колонку не попадает никогда — он
всегда позже публикации, и подмена скрыла бы все посты между upload и download.

── ЧАСТИЧНАЯ ЗАПИСЬ ──────────────────────────────────────────────────────────
``UPDATE ... COALESCE(...)`` + ``commit`` после каждой строки: отмена на 200-й
из 400 оставляет 200 дат, а повторный запуск продолжает с того же места
(выборка снова берёт только ``post_date = 0``). ``COALESCE`` гарантирует, что
повторный прогон не затрёт дату, записанную настоящей загрузкой.

Экспорт: start, get_status, request_cancel, cancel_commands, count_pending,
         maybe_autostart, last_decision, site_order, DEFAULT_LIMIT
"""

from __future__ import annotations

import asyncio
import os
import secrets
import time

from sqlalchemy import text

from .. import state as _state
from ..config import API_DELAY
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services import db_index
from ..services.media_helpers import _md5_from_filename

log = get_logger(__name__)

STATUS_IDLE = 'idle'
STATUS_RUNNING = 'running'
STATUS_DONE = 'done'
STATUS_CANCELLED = 'cancelled'
STATUS_ERROR = 'error'

#: Один прогон на процесс: и кнопка, и (гипотетический) авто-старт идут через `start`.
_lock = asyncio.Lock()
_cancel = False
_task: asyncio.Task | None = None
#: Отмена живёт до перезапуска процесса: иначе авто-старт вернул бы работу.
_cancel_happened = False
_last_decision = ''

#: Потолок на один прогон. 400 — это ~7 минут при ``API_DELAY`` = 1 с, то есть
#: задача укладывается в один заход владельца, а не молотит всю библиотеку.
DEFAULT_LIMIT = 400
MAX_LIMIT = 5000

#: Пауза между lookup'ами. ``config.API_DELAY`` существует именно для этого:
#: tagfetch и классификация уже ходят на те же API с этой машины.
DEFAULT_DELAY = API_DELAY

#: Сайты, у которых md5-lookup вообще возвращает дату поста. Порядок — порядок
#: попыток; собственный ``source_site`` строки ставится первым, если он здесь.
_LOOKUP_SITES = ('rule34', 'danbooru')


def _fresh_progress() -> dict:
    return {
        'status': STATUS_IDLE,
        'task_id': '',
        'trigger': '',           # manual | startup
        'limit': 0,
        'delay_seconds': 0.0,
        'index': 0,
        'total': 0,
        'processed': 0,
        'updated': 0,
        'unmatched': 0,
        'missing_md5': 0,
        'errors': 0,
        'last_path': '',
        'last_site': '',
        'ms_per_file': 0.0,
        'eta_seconds': 0,
        'elapsed_seconds': 0.0,
        'error': '',
        'started_at': None,
        'finished_at': None,
    }


_progress: dict = _fresh_progress()


def get_status() -> dict:
    """Снапшот прогресса (копия, не сама dict)."""
    return dict(_progress)


def cancel_commands() -> bool:
    """Пользователь уже отменял прогон в этом процессе."""
    return _cancel_happened


def last_decision() -> str:
    """Результат последнего ``maybe_autostart`` — для лога и тестов."""
    return _last_decision


def request_cancel() -> bool:
    """Попросить прогон остановиться. False — если останавливать нечего."""
    global _cancel, _cancel_happened
    if _progress['status'] != STATUS_RUNNING:
        return False
    _cancel = True
    _cancel_happened = True
    log.info('backfill_post_dates: cancel requested',
             index=_progress['index'], total=_progress['total'])
    return True


async def count_pending() -> int:
    """Сколько строк ещё без даты (та же популяция, что берёт ``_load_rows``)."""
    sql = "SELECT COUNT(*) FROM files WHERE COALESCE(post_date, 0) = 0 AND COALESCE(path, '') <> ''"
    async with get_async_session() as session:
        return int((await session.execute(text(sql))).scalar_one())


def site_order(source_site: object) -> list[str]:
    """Порядок источников для строки: свой первым, затем rule34, danbooru.

    Собственный сайт ставится первым только если md5-поиск умеет вернуть его
    дату (``_LOOKUP_SITES``). Иначе, например, строка ``source_site='nhentai'``
    отправила бы md5 как gallery id — лишний запрос с заведомо пустым ответом.
    """
    own = str(source_site or '').strip().lower()
    order: list[str] = [own] if own in _LOOKUP_SITES else []
    for site in _LOOKUP_SITES:
        if site not in order:
            order.append(site)
    return order


def _tag_tokens(tags: object) -> set[str]:
    return {token.strip().lower() for token in str(tags or '').split(',') if token.strip()}


def order_rows(rows: list[dict], artist_counts: dict[str, int]) -> list[dict]:
    """Отсортировать строки так, чтобы артисты лент шли первыми.

    Ключ — максимальное количество локальных файлов среди artist-тегов строки.
    Это ровно те артисты, которых страница «Что нового» показывает в голове
    списка (``services.artist_feeds``), поэтому их даты нужны первыми. Внутри
    одного ранга порядок детерминирован путём.
    """
    def rank(row: dict) -> int:
        return max((artist_counts.get(tag, 0) for tag in _tag_tokens(row.get('tags'))), default=0)

    return sorted(rows, key=lambda row: (-rank(row), str(row.get('path') or '')))


async def _load_pending_rows() -> list[dict]:
    sql = (
        "SELECT path, COALESCE(name, ''), COALESCE(tags, ''), COALESCE(source_site, '') "
        "FROM files WHERE COALESCE(post_date, 0) = 0 AND COALESCE(path, '') <> ''"
    )
    async with get_async_session() as session:
        raw = (await session.execute(text(sql))).fetchall()
    return [
        {'path': row[0], 'name': row[1], 'tags': row[2], 'source_site': row[3]}
        for row in raw
    ]


#: Локальное количество файлов по artist-тегам. Форма CSV-split'а взята из
#: ``services.artist_feeds._SPLIT_CTE``: второго токенизатора в репозитории быть
#: не должно. ``COUNT(DISTINCT _path)`` — потому что тег может повториться в
#: одной CSV-строке, а ``files.path`` — PK.
_ARTIST_COUNTS_SQL = (
    " WITH RECURSIVE _sp(_path, _tok, _rest) AS ("
    "   SELECT path, '', COALESCE(tags, '') || ',' FROM files"
    "   WHERE tags IS NOT NULL AND tags <> ''"
    "   UNION ALL"
    "   SELECT _path, substr(_rest, 1, instr(_rest, ',') - 1),"
    "          substr(_rest, instr(_rest, ',') + 1)"
    "   FROM _sp WHERE _rest <> ''"
    " )"
    " SELECT LOWER(TRIM(_tok)) AS tag, COUNT(DISTINCT _path) AS n"
    " FROM _sp"
    " WHERE TRIM(_tok) <> '' AND LOWER(TRIM(_tok)) IN ("
    "   SELECT LOWER(tag_name) FROM tag_category_members WHERE category = 'artist'"
    " )"
    " GROUP BY 1"
)


async def _load_artist_counts() -> dict[str, int]:
    async with get_async_session() as session:
        rows = (await session.execute(text(_ARTIST_COUNTS_SQL))).fetchall()
    return {str(tag): int(count) for tag, count in rows}


def _row_md5(row: dict) -> str | None:
    """md5 из имени файла, иначе из кэша. ФС здесь НЕ читается."""
    filename_md5 = _md5_from_filename(os.path.basename(str(row.get('path') or '')))
    if filename_md5:
        return filename_md5
    cached = _state.md5_cache.get(str(row.get('path') or ''))
    return str(cached) if cached else None


async def _load_rows(limit: int) -> tuple[list[dict], int]:
    """Выбрать упорядоченные строки, у которых есть md5. Возвращает (rows, missing_md5).

    ``missing_md5`` — сколько строк с начала очереди пришлось пропустить: ни
    md5 в имени, ни записи в ``md5_cache``. Считать md5 с диска здесь нельзя —
    задача сетевая, а не сканер; такие строки честно остаются без даты.
    """
    rows = await _load_pending_rows()
    counts = await _load_artist_counts()
    ordered = order_rows(rows, counts)
    wanted = limit if limit > 0 else DEFAULT_LIMIT
    selected: list[dict] = []
    missing = 0
    for row in ordered:
        md5 = _row_md5(row)
        if not md5:
            missing += 1
            continue
        row['md5'] = md5
        selected.append(row)
        if len(selected) >= wanted:
            break
    return selected, missing


def _post_date_from_payload(payload: object) -> int | None:
    """Дата поста из ответа клиента, нормализованная до epoch-секунд.

    ``created_at`` — поле danbooru и gelbooru-подобных; у rule34 его нет, и
    единственная дата там — ``change``, который ``_fetch_rule34`` уже положил в
    ``changed_at``. Клиент ставит ``error`` на неудачный lookup — такой ответ
    датой не считается.
    """
    if not isinstance(payload, dict) or payload.get('error'):
        return None
    return (
        db_index.coerce_post_date(payload.get('created_at'))
        or db_index.coerce_post_date(payload.get('changed_at'))
    )


async def _lookup(backend, row: dict) -> tuple[int | None, str | None, str]:
    """Первый источник, ответивший датированным постом. Остальные не опрашиваются."""
    for site in site_order(row.get('source_site')):
        payload = await backend.fetch(site, row['md5'], _state.settings)
        date = _post_date_from_payload(payload)
        if date is not None:
            post_id = db_index.coerce_post_id(payload.get('post_id')) if isinstance(payload, dict) else None
            return date, post_id, site
    return None, None, ''


async def _write_stamp(session, path: str, date: int, post_id: str | None) -> None:
    """COALESCE-запись: уже существующую дату/ id не перезаписываем.

    Именно поэтому повторный прогон безопасен: значение, поставленное настоящей
    загрузкой между выборкой и UPDATE, остаётся.
    """
    await session.execute(
        text(
            'UPDATE files SET post_date = COALESCE(post_date, :post_date), '
            'post_id = COALESCE(post_id, :post_id) WHERE path = :path'
        ),
        {'post_date': int(date), 'post_id': post_id, 'path': path},
    )
    await session.commit()


def _finish(status: str, error: str = '') -> None:
    _progress['status'] = status
    _progress['finished_at'] = time.time()
    _progress['eta_seconds'] = 0
    if error:
        _progress['error'] = error


async def _run(rows: list[dict], delay: float) -> None:
    """Тело прогона: один lookup на строку, коммит после каждой записи."""
    global _cancel
    started = time.monotonic()
    from backends.api_raw import ApiRawBackend

    backend = ApiRawBackend()
    try:
        async with get_async_session() as session:
            for index, row in enumerate(rows, 1):
                if _cancel:
                    log.info('backfill_post_dates: cancelled — work kept',
                             updated=_progress['updated'], total=_progress['total'])
                    _finish(STATUS_CANCELLED)
                    return
                if index > 1 and delay > 0:
                    await asyncio.sleep(delay)
                if _cancel:
                    log.info('backfill_post_dates: cancelled — work kept',
                             updated=_progress['updated'], total=_progress['total'])
                    _finish(STATUS_CANCELLED)
                    return
                _progress['index'] = index
                try:
                    date, post_id, site = await _lookup(backend, row)
                    if date is None:
                        _progress['unmatched'] += 1
                    else:
                        await _write_stamp(session, row['path'], date, post_id)
                        _progress['updated'] += 1
                        _progress['last_path'] = row['path']
                        _progress['last_site'] = site
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    # Одна строка не должна убивать прогон: продолжаем следующей.
                    _progress['errors'] += 1
                    log.error('backfill_post_dates: row failed',
                              index=index, path=row.get('path'), error=e)

                _progress['processed'] = index
                elapsed_total = time.monotonic() - started
                per_file_ms = (elapsed_total / index) * 1000 if index else 0.0
                _progress['elapsed_seconds'] = round(elapsed_total, 1)
                _progress['ms_per_file'] = round(per_file_ms, 1)
                _progress['eta_seconds'] = round((len(rows) - index) * per_file_ms / 1000)
                if index % 25 == 0:
                    log.info('backfill_post_dates: progress', done=index, total=len(rows),
                             updated=_progress['updated'], unmatched=_progress['unmatched'],
                             errors=_progress['errors'], ms_per_file=_progress['ms_per_file'],
                             eta_s=_progress['eta_seconds'])
        _finish(STATUS_DONE)
        log.info(
            'backfill_post_dates: done',
            total=_progress['total'], updated=_progress['updated'],
            unmatched=_progress['unmatched'], missing_md5=_progress['missing_md5'],
            errors=_progress['errors'], elapsed_s=_progress['elapsed_seconds'],
        )
    except asyncio.CancelledError:
        # Штатное завершение процесса (lifespan отменяет _bg_tasks): записанное
        # остаётся, статус не должен врать «running» после рестарта в dev.
        _finish(STATUS_CANCELLED, error='shutdown')
        raise
    except Exception as e:
        log.error('backfill_post_dates: job failed', error=e)
        _finish(STATUS_ERROR, error=str(e))


async def start(*, limit: int = 0, trigger: str = 'manual', delay: float | None = None) -> dict:
    """Запустить прогон. Возвращает ``{'ok', 'task_id', 'total', …}``.

    Второй вызывающий не запускает второй прогон: он получает
    ``already_running`` и снапшот текущего прогресса.
    """
    global _task, _cancel
    async with _lock:
        if _progress['status'] == STATUS_RUNNING:
            snapshot = get_status()
            snapshot.update({'ok': True, 'already_running': True,
                             'reason': 'backfill_post_dates_in_progress'})
            return snapshot
        wanted = limit if limit and limit > 0 else DEFAULT_LIMIT
        wanted = min(wanted, MAX_LIMIT)
        effective_delay = DEFAULT_DELAY if delay is None else max(0.0, float(delay))
        rows, missing = await _load_rows(wanted)
        task_id = secrets.token_hex(8)
        # Ручной запуск после отмены обязан работать; `_cancel_happened` остаётся
        # памятью процесса только для авто-старта (см. sfw_classify).
        _cancel = False
        _progress.clear()
        _progress.update(_fresh_progress())
        _progress.update({
            'status': STATUS_RUNNING,
            'task_id': task_id,
            'trigger': trigger,
            'limit': wanted,
            'delay_seconds': effective_delay,
            'total': len(rows),
            'missing_md5': missing,
            'started_at': time.time(),
        })
        log.info('backfill_post_dates: started', task_id=task_id, trigger=trigger,
                 total=len(rows), limit=wanted, missing_md5=missing,
                 delay_seconds=effective_delay)
        _task = _state.spawn_task('backfill-post-dates', _run(rows, effective_delay))
        return {'ok': True, 'task_id': task_id, 'total': len(rows),
                'missing_md5': missing, 'limit': wanted, 'status': STATUS_RUNNING,
                'delay_seconds': effective_delay}


async def maybe_autostart() -> str:
    """Стартовый триггер. Возвращает решение строкой: ``scheduled`` / ``skipped_*``.

    По умолчанию ВЫКЛЮЧЕН: это сетевой прогон, а не локальная классификация.
    ``maybe_autostart`` не ноупит только при явной настройке
    ``backfill_dates_auto``; при пустой очереди не делает ни одного запроса.
    """
    global _last_decision
    if not _state.settings.get('backfill_dates_auto', False):
        _last_decision = 'disabled'
        log.debug('backfill_post_dates: skipped (disabled by settings)')
        return _last_decision
    if _progress['status'] == STATUS_RUNNING:
        _last_decision = 'already_running'
        log.debug('backfill_post_dates: skipped (already running)')
        return _last_decision
    if _cancel_happened:
        _last_decision = 'skipped_after_cancel'
        log.debug('backfill_post_dates: skipped (cancelled earlier in this process)')
        return _last_decision
    try:
        pending = await count_pending()
    except Exception as e:
        _last_decision = 'count_failed'
        log.warning('backfill_post_dates: skipped (count failed)', error=e)
        return _last_decision
    if pending <= 0:
        _last_decision = 'skipped_nothing_to_backfill'
        log.debug('backfill_post_dates: skipped (nothing pending)')
        return _last_decision
    result = await start(trigger='startup')
    if result.get('total'):
        _last_decision = 'scheduled'
        log.info('backfill_post_dates: scheduled', files=result['total'])
    else:
        _last_decision = 'skipped_nothing_to_backfill'
        log.debug('backfill_post_dates: skipped (nothing with an md5)')
    return _last_decision
