"""Фоновая задача: проставить `files.content_kind` (фотография / рисунок) каждому изображению.

Третья модель владельца, и по форме она — копия `tasks/sfw_classify.py`, потому
что все решения там были приняты по замеренным причинам:

* один файл за раз, в рабочем потоке (`asyncio.to_thread`): целевая машина —
  4-ядерный AMD A8-8650B без AVX2, инференс 60–80 мс на кадр у этой мобильной
  модели, а параллельные воркеры добавили бы только RSS и конкуренцию за кэш;
* `UPDATE` + `commit` ПОСЛЕ КАЖДОГО файла: отмена на 1500-м из 2891 оставляет
  1500 готовых значений, а не ноль;
* по умолчанию прогон берёт только строки с `content_kind IS NULL` — то есть
  «продолжить с места отмены», а `force` перезаписывает и уже размеченные.

Политика записи. Значение пишется БЕЗ `COALESCE`: повторный прогон перезаписывает
результат, и это нормально (модель может обновиться). Но NULL означает «не
смотрели» и остаётся NULL: файл, который не влез в бюджет памяти (`too_large`)
или не нашёлся на диске, НЕ получает ни `unknown`, ни пустую строку — иначе
следующий прогон считал бы его размеченным. `unknown` пишется только там, где
модель файл ВИДЕЛА и не смогла (битый файл, отказ PIL): это результат, а не
отсутствие результата.

Реестр — модульные синглтоны, как у `tasks/scan.py` и `tasks/sfw_classify.py`:
читатели (`routes/admin.py`) импортируют функции, третий global-словарь в
`state.py` не нужен.

Экспорт: start, get_status, request_cancel, maybe_autostart, count_pending,
         distribution, cancel_commands, last_decision
"""

from __future__ import annotations

import asyncio
import os
import secrets
import time

from sqlalchemy import text

from .. import state as _state
from ..config import _safe_media_path
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services import content_kind

log = get_logger(__name__)

STATUS_IDLE = 'idle'
STATUS_RUNNING = 'running'
STATUS_DONE = 'done'
STATUS_CANCELLED = 'cancelled'
STATUS_ERROR = 'error'

MODEL_NAME = f'{content_kind.MODEL_REPO}/{content_kind.MODEL_VARIANT}'



#: Настройка стартового авто-прогона. Дефолт `True` — как у `sfw_auto_classify`:
#: библиотека размечена один раз, а дальше `COUNT` пустой очереди стоит один
#: запрос и модель не импортируется вовсе.
AUTO_SETTING = 'content_kind_auto'

# Один прогон на процесс: и стартовый авто-запуск, и кнопка идут через `start`.
_lock = asyncio.Lock()
_cancel = False
_task: asyncio.Task | None = None
# Отмена не должна быть отменяема: иначе авто-старт следующей загрузки страницы
# поднимает работу обратно и кнопка «Отменить» ничего не отменяет.
_cancel_happened = False
_last_decision = ''

#: Причины, при которых НЕ имеет смысла идти по следующей строке: модель не
#: поднимается вообще. Отличать их от `model_error:*` обязательно — иначе прогон
#: на 2891 файл повторит неудачную загрузку/сессию 2891 раз.
_MODEL_LEVEL_REASONS = frozenset({
    'dependency_missing', 'model_download_failed', 'session_failed',
})


def _fresh_progress() -> dict:
    return {
        'status': STATUS_IDLE,
        'task_id': '',
        'trigger': '',          # startup | manual | download
        'index': 0,
        'total': 0,
        'classified': 0,
        'skipped': 0,
        'errors': 0,
        'counts': {kind: 0 for kind in (content_kind.KIND_ART, content_kind.KIND_REAL, 'unknown')},
        'ms_per_file': 0.0,
        'eta_seconds': 0,
        'elapsed_seconds': 0.0,
        'last_path': '',
        'error': '',
        'started_at': None,
        'finished_at': None,
    }


_progress: dict = _fresh_progress()


def get_status() -> dict:
    """Снапшот прогресса. Копия, а не сама dict — читатель не должен мутировать."""
    snapshot = dict(_progress)
    snapshot['counts'] = dict(_progress['counts'])
    return snapshot


def cancel_commands() -> bool:
    """Пользователь уже отменял прогон в этом процессе (авто-старт запрещён)."""
    return _cancel_happened


def last_decision() -> str:
    """Результат последнего `maybe_autostart` — для лога и тестов."""
    return _last_decision


def request_cancel() -> bool:
    """Попросить прогон остановиться. False — если останавливать нечего."""
    global _cancel, _cancel_happened
    if _progress['status'] != STATUS_RUNNING:
        return False
    _cancel = True
    _cancel_happened = True
    log.info('content_kind: cancel requested', index=_progress['index'], total=_progress['total'])
    return True


#: Ключи распределения: четыре значения колонки + «ещё не размечено».
DISTRIBUTION_KEYS: tuple[str, ...] = (*content_kind.DB_KINDS, 'unclassified')


async def count_pending(force: bool = False, limit: int = 0) -> int:
    """Сколько строк задача возьмёт. `NULL` — единственное «не смотрели»."""
    sql = "SELECT COUNT(*) FROM files WHERE type = 'image' AND COALESCE(path, '') <> ''"
    if not force:
        sql += ' AND content_kind IS NULL'
    async with get_async_session() as session:
        total = int((await session.execute(text(sql))).scalar_one())
    return min(total, limit) if limit > 0 else total


async def distribution() -> dict[str, int]:
    """Живое распределение `files.content_kind` — НЕ счётчики прогона.

    Та же причина, что у `sfw_classify.distribution`: `_progress` обнуляется на
    каждом старте и после рестарта процесса, а в базе при этом уже лежат тысячи
    значений. `NULL` попадает в `unclassified`, незнакомое значение — туда же:
    писать в колонку может только эта фича, но честнее показать чужое значение
    как «не размечено», чем молча потерять.
    """
    buckets = {name: 0 for name in DISTRIBUTION_KEYS}
    sql = (
        'SELECT content_kind, COUNT(*) FROM files '
        "WHERE type = 'image' AND COALESCE(path, '') <> '' GROUP BY 1"
    )
    async with get_async_session() as session:
        rows = (await session.execute(text(sql))).fetchall()
    for kind, count in rows:
        key = kind if kind in content_kind.DB_KINDS else 'unclassified'
        buckets[key] += int(count)
    return buckets


async def _load_rows(force: bool, limit: int) -> list[tuple[str, str, str]]:
    """(path, tags, source_site) — тег и источник решают ДО модели (см. `_run`)."""
    sql = ("SELECT path, COALESCE(tags, ''), COALESCE(source_site, '') FROM files "
           "WHERE type = 'image' AND COALESCE(path, '') <> ''")
    params: dict = {}
    if not force:
        sql += ' AND content_kind IS NULL'
    # ORDER BY path: прогон детерминирован, поэтому частичная запись + повтор
    # дают ровно «продолжить с места отмены», а не перемешанную выборку.
    sql += ' ORDER BY path'
    if limit > 0:
        sql += ' LIMIT :limit'
        params['limit'] = limit
    async with get_async_session() as session:
        rows = (await session.execute(text(sql), params)).fetchall()
    return [(row[0], row[1], row[2]) for row in rows]


def _finish(status: str, error: str = '') -> None:
    _progress['status'] = status
    _progress['finished_at'] = time.time()
    _progress['eta_seconds'] = 0
    if error:
        _progress['error'] = error


def _resolve_media(rel_path: str, media_settings: dict) -> str | None:
    """Разрешить путь файла для классификации.

    ``allow_restricted=True`` обязателен по той же причине, что в
    `sfw_classify._resolve_media`: `is_restricted_path` (`nhentai/`, `comics/`)
    — гейт ОТДАЧИ, а не гейт чтения внутри процесса. Без флага 488 живых строк
    в `Downloads/nHentai/…` навсегда остались бы «не найдено».
    """
    if not rel_path:
        return None
    return _safe_media_path(rel_path, media_settings, allow_restricted=True)


async def _run(rows: list[tuple[str, str, str]], emit=None) -> None:
    """Тело прогона. Пишет прогресс в `_progress`, вид — в БД по одному файлу."""
    global _cancel
    started = time.monotonic()
    media_settings = _state.settings
    try:
        async with get_async_session() as session:
            for index, (rel_path, tags, source_site) in enumerate(rows, 1):
                if _cancel:
                    log.info('content_kind: cancelled — work kept',
                             classified=_progress['classified'], total=_progress['total'])
                    _finish(STATUS_CANCELLED)
                    return
                abs_path = _resolve_media(rel_path, media_settings)
                if not abs_path or not os.path.isfile(abs_path):
                    _progress['skipped'] += 1
                    _progress['index'] = index
                    log.info('content_kind: skipped not_found', index=index, total=len(rows),
                             file=os.path.basename(rel_path))
                    if emit is not None:
                        emit({'type': 'progress', 'index': index, 'total': len(rows),
                              'status': 'skip', 'reason': 'not_found', 'path': rel_path})
                    continue
                # ── ТЕГИ → ИСТОЧНИК → МОДЕЛЬ (владелец, 2026-11-14) ─────────
                # Источник и тег решают БЕЗ модели: это и есть «add the source→
                # kind rule ahead of the model». Практическая сторона не менее
                # важна, чем логическая: модель — это 1 ГиБ весов, которые иначе
                # пришлось бы скачать и прогнать на 2832 файла ради вердикта,
                # уже известного из происхождения файла (`Downloads/Rule34/…`).
                # Тег сильнее источника («3d на realbooru всё равно art»),
                # поэтому первым спрашивается он.
                tag_verdict = content_kind.tag_kind(tags)
                verdict = tag_verdict or content_kind.source_kind(source_site)
                if verdict:
                    reason = ''
                    result: dict = {'kind': verdict, 'score': 1.0,
                                    'source': 'tag' if tag_verdict else 'source'}
                    elapsed_file = 0.0
                else:
                    file_started = time.perf_counter()
                    result = await asyncio.to_thread(content_kind.classify_file, abs_path)
                    elapsed_file = time.perf_counter() - file_started
                    verdict = result.get('kind')
                    reason = result.get('reason') or ''
                kind = verdict
                if not kind:
                    # Модель не поднимается вообще — это НЕ «строка не удалась», и
                    # идти по следующим 2800 строкам значит повторять загрузку
                    # модели каждый раз. Останавливаем прогон с честной причиной.
                    if reason in _MODEL_LEVEL_REASONS:
                        log.error('content_kind: model unusable — run aborted',
                                  reason=reason, index=index, total=len(rows))
                        _finish(STATUS_ERROR, error=reason)
                        return
                    if reason in ('too_large', 'not_found', 'not_image'):
                        # Строку НЕ трогаем: NULL означает «не смотрели», и
                        # `unknown` здесь соврал бы, что модель дала вердикт.
                        _progress['skipped'] += 1
                        _progress['index'] = index
                        log.info('content_kind: skipped', index=index, total=len(rows),
                                 reason=reason, file=os.path.basename(rel_path))
                        if emit is not None:
                            emit({'type': 'progress', 'index': index, 'total': len(rows),
                                  'status': 'skip', 'reason': reason, 'path': rel_path})
                        continue
                    # Битый файл: модель его ВИДЕЛА и не смогла. Это результат,
                    # поэтому пишем `unknown` (а не оставляем NULL).
                    kind = 'unknown'

                # ── Порог уверенности, и ЧЕСТНО о том, чего он не делает ────
                # Владелец просил «условие» после того, как под `Real` увидел
                # арты. Замер на его файлах (`scripts/content_kind_probe.py`)
                # показал, что порог эту болезнь НЕ лечит: 3D-рендеры, которые
                # модель называет фотографией, получают 0.900 / 0.910 / 0.973 /
                # 0.977 / 0.987 / 0.989, а настоящие фото — 0.958-0.985. Окна
                # между классами нет, и любой порог выше 0.90 выкинул бы живые
                # фотографии, оставив уверенную ложь.
                #
                # Поэтому порог стоит НИЗКО, там, где модель действительно
                # мечется (0.75): невнятный кадр становится `unknown` («смотрели
                # и не поняли»), а не выдаёт себя за ответ. Основной фикс того,
                # что он видел, — теги (`services.content_kind.effective_kind`):
                # они и переворачивают эти шесть строк в `art`.
                kind = content_kind.decide_kind(kind, result.get('score'))

                try:
                    await session.execute(
                        text('UPDATE files SET content_kind = :kind WHERE path = :path'),
                        {'kind': kind, 'path': rel_path},
                    )
                    await session.commit()
                except Exception as e:
                    # Одна строка не должна убивать прогон: коммит повторяем на следующей.
                    _progress['errors'] += 1
                    log.error('content_kind: write failed', file=os.path.basename(rel_path), error=e)
                    continue

                _progress['classified'] += 1
                _progress['index'] = index
                _progress['last_path'] = rel_path
                _progress['counts'][kind] = _progress['counts'].get(kind, 0) + 1
                if reason:
                    _progress['errors'] += 1
                elapsed_total = time.monotonic() - started
                done = _progress['classified']
                per_file_ms = (elapsed_total / done) * 1000 if done else 0.0
                _progress['elapsed_seconds'] = round(elapsed_total, 1)
                _progress['ms_per_file'] = round(per_file_ms, 1)
                _progress['eta_seconds'] = round((len(rows) - index) * per_file_ms / 1000)
                if emit is not None:
                    emit({'type': 'progress', 'index': index, 'total': len(rows), 'status': 'ok',
                          'path': rel_path, 'kind': kind, 'score': result.get('score'),
                          'ms': round(elapsed_file * 1000, 1)})
                if done % 25 == 0:
                    log.info('content_kind: progress', done=done, total=len(rows),
                             ms_per_file=_progress['ms_per_file'], eta_s=_progress['eta_seconds'])
        _finish(STATUS_DONE)
        log.info(
            'content_kind: done',
            classified=_progress['classified'], total=_progress['total'],
            art=_progress['counts'].get(content_kind.KIND_ART, 0),
            real=_progress['counts'].get(content_kind.KIND_REAL, 0),
            unknown=_progress['counts'].get('unknown', 0),
            errors=_progress['errors'], skipped=_progress['skipped'],
            elapsed_s=_progress['elapsed_seconds'],
        )
    except asyncio.CancelledError:
        # Штатное завершение процесса (lifespan отменяет _bg_tasks): записанное
        # остаётся, статус не должен врать «running» после рестарта в dev.
        _finish(STATUS_CANCELLED, error='shutdown')
        raise
    except Exception as e:
        log.error('content_kind: job failed', error=e)
        _finish(STATUS_ERROR, error=str(e))


async def start(*, limit: int = 0, force: bool = False, trigger: str = 'manual',
                emit=None) -> dict:
    """Запустить прогон. Возвращает `{'ok', 'task_id', 'total', …}` или причину отказа.

    Один прогон на процесс: второй вызывающий получает `already_running` и
    снапшот текущего прогресса (то есть «присоединяется» к уже идущей работе).
    """
    global _task, _cancel
    async with _lock:
        if _progress['status'] == STATUS_RUNNING:
            snapshot = get_status()
            snapshot.update({'ok': True, 'already_running': True,
                             'reason': 'content_kind_in_progress'})
            return snapshot
        availability = content_kind.status()
        if not availability['available']:
            return {'ok': False, 'error': 'tagger_not_installed',
                    'hint': content_kind.INSTALL_HINT,
                    'reason': availability['reason']}
        rows = await _load_rows(force=force, limit=limit)
        task_id = secrets.token_hex(8)
        # Ручной запуск после отмены обязан РАБОТАТЬ: `_cancel` — флаг ТЕКУЩЕГО
        # прогона, `_cancel_happened` — память процесса для авто-старта.
        _cancel = False
        _progress.clear()
        _progress.update(_fresh_progress())
        _progress.update({
            'status': STATUS_RUNNING,
            'task_id': task_id,
            'trigger': trigger,
            'total': len(rows),
            'started_at': time.time(),
        })
        log.info('content_kind: started', task_id=task_id, trigger=trigger,
                 total=len(rows), model=MODEL_NAME)
        _task = _state.spawn_task('content-kind', _run(rows, emit))
        return {'ok': True, 'task_id': task_id, 'total': len(rows), 'status': STATUS_RUNNING}


async def wait_completion() -> str:
    """Дождаться конца прогона (пайплайну нужно записать стадию). Возвращает статус."""
    task = _task
    if task is not None:
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            raise
        except Exception:
            # Тело задачи само логирует и ставит статус; ждущему достаточно его.
            pass
    return _progress['status']


async def maybe_autostart() -> str:
    """Триггер «сразу после старта/загрузки». Решение — строкой: `scheduled` / `skipped_*`.

    Порядок проверок дёшев и неслучаен: настройка → занятость → отмена → COUNT →
    наличие extra. COUNT идёт ДО проверки extra, поэтому на полностью
    размеченной библиотеке не импортируется ни onnxruntime, ни numpy, и в логе
    остаётся одна debug-строка.
    """
    global _last_decision
    if not _state.settings.get(AUTO_SETTING, True):
        _last_decision = 'disabled'
        log.debug('content_kind: skipped (disabled by settings)')
        return _last_decision
    if _progress['status'] == STATUS_RUNNING:
        _last_decision = 'already_running'
        log.debug('content_kind: skipped (already running)')
        return _last_decision
    if _cancel_happened:
        _last_decision = 'skipped_after_cancel'
        log.debug('content_kind: skipped (cancelled earlier in this process)')
        return _last_decision
    try:
        pending = await count_pending(force=False)
    except Exception as e:
        _last_decision = 'count_failed'
        log.warning('content_kind: skipped (count failed)', error=e)
        return _last_decision
    if pending <= 0:
        _last_decision = 'skipped_nothing_to_classify'
        log.debug('content_kind: skipped (nothing to classify)')
        return _last_decision
    if not content_kind.status()['available']:
        _last_decision = 'skipped_tagger_missing'
        log.debug('content_kind: skipped (tagger extra missing)')
        return _last_decision
    result = await start(limit=0, force=False, trigger='startup')
    if result.get('total'):
        _last_decision = 'scheduled'
        log.info('content_kind: scheduled', files=result['total'])
    else:
        _last_decision = 'skipped_nothing_to_classify'
        log.debug('content_kind: skipped (nothing to classify)')
    return _last_decision
