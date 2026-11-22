"""Фоновая задача: проставить рейтинг (SFW/NSFW) каждому изображению.

Один файл за раз, в рабочем потоке (`asyncio.to_thread`): целевая машина —
4-ядерный AMD A8-8650B БЕЗ AVX2, где инференс занимает секунды на кадр, поэтому
параллельные воркеры добавили бы только RSS и конкуренцию за кэш, не пропускную
способность. Пока поток считает, loop свободен — сервер продолжает отвечать.

Политика частичной записи: `UPDATE files SET …` + `commit` делается ПОСЛЕ
КАЖДОГО файла. Отменённый на 1500-м из 2952 прогона оставляет 1500 готовых
рейтингов, а не ноль — и следующий запуск продолжает с того места, потому что по
умолчанию берёт только строки с пустым `content_rating`.

── ДВЕ МОДЕЛИ, РАЗВИЛКА ПО СТРОКЕ (владелец, 2026-11-16) ────────────────────

Рейтинг рисуют ДВЕ модели, и выбор между ними — не настройка, а свойство строки:

* ``content_kind = 'real'`` (фотография) → старый путь целиком
  (`services/sfw_classify.classify_file`): реестр тегов → WD-теггер
  (`wd-vit-tagger-v3`). На фотографиях он был сильнее, и владелец сказал эту
  половину не трогать;
* всё остальное (арт, комиксы, ``unknown``, пустой `content_kind`) →
  `services/rating_model.classify_file`: `deepghs/anime_rating` (3 класса) плюс
  принуждение NudeNet 320n. Замер на корпусе владельца: 0.838 против 0.751 у
  WD, 24 мс/файл против секунд.

Реестр тегов (`services/nsfw_tags`) остаётся СИЛЬНЕЕ модели и на новом пути: это
решение владельца от 2026-11-14 («registry of nsfw tags checked BEFORE the
model»), и смена модели его не отменяла. Тег ставил тот, кто выложил файл.

── ЧЕТЫРЕ КОЛОНКИ ПИШУТСЯ ВМЕСТЕ ────────────────────────────────────────────

``content_rating`` — выведенное 4-классовое значение (словарь источников),
``content_rating3`` — СЫРОЙ ответ 3-классовой модели, ``content_rating_score`` /
``content_rating_gap`` — уверенность (см. миграцию `e7c41b9d5a23`). Один `UPDATE`
на файл, всегда все четыре: частичная запись оставила бы в строке рейтинг одной
модели с уверенностью другой.

`content_rating3` бывает NULL и у размеченной строки: WD-путь не отвечает
3-классовым словарём, поэтому он пишет NULL — и это честнее, чем перевести
``explicit`` обратно в ``r18`` и сделать вид, что так и было.

Пере-прогон перезаписывает всё: модель сменилась, и старый вердикт не священ.
Пустой `content_rating` при этом остаётся сигналом «нет вердикта»: низкий зазор
(`unknown`) пишется как '' + NULL, поэтому строка остаётся в очереди — следующий
прогон имеет право решить иначе, а не считать её размеченной навсегда.

Реестр — модульные синглтоны, как у `tasks/scan.py` (`_scan_progress` /
`_scan_in_progress`): читатели (`routes/admin.py`) импортируют функции, третий
global-словарь в `state.py` не нужен.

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
from ..services import nsfw_tags, rating_model, sfw_classify

log = get_logger(__name__)

STATUS_IDLE = 'idle'
STATUS_RUNNING = 'running'
STATUS_DONE = 'done'
STATUS_CANCELLED = 'cancelled'
STATUS_ERROR = 'error'

#: WD-теггер — путь строк `content_kind='real'` (и тег-режим без extra).
MODEL_NAME = sfw_classify.MODEL_REPO
#: Классификатор арта — путь всех остальных строк.
MODEL_NAME_ART = f'{rating_model.MODEL_REPO}/{rating_model.MODEL_VARIANT}'

# Один прогон на процесс: и стартовый авто-запуск, и кнопка идут через `start`.
_lock = asyncio.Lock()
_cancel = False
_task: asyncio.Task | None = None
# Отмена не должна быть отменяема: иначе авто-старт следующей загрузки страницы
# (readiness-проба, рестарт в dev) поднимает работу обратно и кнопка «Отменить»
# ничего не отменяет. Флаг живёт до перезапуска процесса.
_cancel_happened = False
_last_decision = ''


def _fresh_progress() -> dict:
    return {
        'status': STATUS_IDLE,
        'task_id': '',
        'trigger': '',          # startup | manual
        'mode': '',             # auto | model | tags
        'source': '',           # model | tags — чем РЕАЛЬНО считался прогон
        'index': 0,
        'total': 0,
        'classified': 0,
        'skipped': 0,
        'errors': 0,
        'counts': {name: 0 for name in sfw_classify.RATING_CLASSES},
        'sources': {sfw_classify.SOURCE_MODEL: 0, sfw_classify.SOURCE_TAGS: 0},
        # Сырой ответ 3-классовой модели: по нему видно, что она вообще сказала,
        # независимо от того, как это отобразилось в 4 класса.
        'raw3': {name: 0 for name in rating_model.RATING3_LABELS},
        # Две модели — две строки: сколько файлов ушло WD-путём и сколько новым.
        'paths': {MODEL_NAME: 0, MODEL_NAME_ART: 0},
        'unknown': 0,           # зазор top-1/top-2 < 0.15 → метки нет
        'forced': 0,            # NudeNet принудил r18
        'photo_weakness': 0,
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
    for key in ('counts', 'sources', 'raw3', 'paths'):
        snapshot[key] = dict(_progress[key])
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
    log.info('sfw_classify: cancel requested', index=_progress['index'], total=_progress['total'])
    return True


async def count_pending(force: bool = False, limit: int = 0) -> int:
    """Сколько строк задача возьмёт. Пустой `content_rating` в живой БД — '' (не NULL)."""
    sql = "SELECT COUNT(*) FROM files WHERE type = 'image' AND COALESCE(path, '') <> ''"
    if not force:
        sql += " AND COALESCE(content_rating, '') = ''"
    async with get_async_session() as session:
        total = int((await session.execute(text(sql))).scalar_one())
    return min(total, limit) if limit > 0 else total


#: Ключи распределения: четыре класса модели + всё, что ещё не размечено.
DISTRIBUTION_KEYS: tuple[str, ...] = (*sfw_classify.RATING_CLASSES, 'unrated')


async def distribution() -> dict[str, int]:
    """Живое распределение `files.content_rating` — НЕ счётчики прогона.

    Это единственная честная цифра «что стоит в БД прямо сейчас»: `_progress`
    обнуляется при каждом старте (и при рестарте процесса), поэтому панель,
    читающая только его, показывает нули после перезапуска — а после перезапуска
    в базе уже лежат тысячи рейтингов. Считаем ровно ту популяцию, которую
    берёт сама задача: `type = 'image'` с непустым путём, поэтому сумма
    `distribution` равна `(pending + уже размеченные)` этой же выборки.

    Пустой `content_rating` и любое незнакомое значение попадают в `unrated`
    (в живой БД незнакомых нет — колонку пишет только эта фича).
    """
    buckets = {name: 0 for name in DISTRIBUTION_KEYS}
    sql = (
        "SELECT COALESCE(content_rating, ''), COUNT(*) FROM files "
        "WHERE type = 'image' AND COALESCE(path, '') <> '' GROUP BY 1"
    )
    async with get_async_session() as session:
        rows = (await session.execute(text(sql))).fetchall()
    for rating, count in rows:
        key = rating if rating in sfw_classify.RATING_CLASSES else 'unrated'
        buckets[key] += int(count)
    return buckets


async def _load_rows(force: bool, limit: int) -> list[tuple[str, str, str, str]]:
    """Строки прогона: путь, теги, вид (art/real/comic/unknown/'').

    `content_kind` читается ВМЕСТЕ с очередью, а не отдельным запросом на файл:
    от него зависит, какая модель считает строку (см. шапку модуля).
    """
    sql = (
        "SELECT path, COALESCE(tags, ''), COALESCE(content_kind, '') FROM files "
        "WHERE type = 'image' AND COALESCE(path, '') <> ''"
    )
    params: dict = {}
    if not force:
        sql += " AND COALESCE(content_rating, '') = ''"
    # ORDER BY path: прогон детерминирован, а частичная запись + повтор дают ровно
    # «продолжить с места отмены», а не перемешанную выборку.
    sql += ' ORDER BY path'
    if limit > 0:
        sql += ' LIMIT :limit'
        params['limit'] = limit
    async with get_async_session() as session:
        rows = (await session.execute(text(sql), params)).fetchall()
        overrides = dict()
        try:
            for path, rating in (await session.execute(
                    text('SELECT path, rating FROM rating_override'))).fetchall():
                if rating in sfw_classify.RATING_CLASSES:
                    overrides[path] = rating
        except Exception as e:
            # Таблицы нет (старая база) — работаем без исключений, это не ошибка.
            log.warning('sfw_classify: rating_override unavailable', error=e)
    return [(row[0], row[1], row[2], overrides.get(row[0], '')) for row in rows]


def _finish(status: str, error: str = '') -> None:
    _progress['status'] = status
    _progress['finished_at'] = time.time()
    _progress['eta_seconds'] = 0
    if error:
        _progress['error'] = error


def _resolve_media(rel_path: str, media_settings: dict) -> str | None:
    """Разрешить путь файла для классификации.

    ``allow_restricted=True`` здесь ОБЯЗАТЕЛЕН и не является ослаблением
    границы. `is_restricted_path` (`nhentai/`, `comics/`) — это гейт ОТДАЧИ:
    он отвечает на вопрос «кому можно ПОКАЗАТЬ файл», а не «можно ли его
    прочитать внутри процесса». Все HTTP-маршруты (`routes/media.py`,
    `routes/comics/`, `routes/samples.py`) уже зовут `_safe_media_path` с
    `allow_restricted=True`; без флага оставались ровно фоновые задачи.

    Цена ошибки была измерена на живой библиотеке: 488 из 491 строк без
    рейтинга лежат в `Downloads/nHentai/...` — файлы есть на диске, но
    классификатор получал `None`, писал `skipped not_found` и НИКОГДА не
    заполнял `content_rating`. Отчёт при этом выглядел как «готово,
    491 пропущен».
    """
    if not rel_path:
        return None
    return _safe_media_path(rel_path, media_settings, allow_restricted=True)


async def _classify_row(abs_path: str, tags: str, kind: str, use_model: bool,
                        override: str = '') -> tuple[dict, str]:
    """Одна строка → (сырой результат, какая модель её считала). Никогда не бросает.

    Развилка ровно одна: `content_kind='real'` уходит в WD-путь, всё остальное —
    в новую модель. Реестр тегов проверяется ДО модели на обоих путях (у WD он
    внутри `sfw_classify.classify_file`), потому что это отдельное решение
    владельца, а не свойство модели.
    """
    if override:
        # ── РЕШЕНИЕ ВЛАДЕЛЬЦА (таблица `rating_override`) ─────────────────────
        # Первое, что спрашивается: путь есть в таблице → его вердикт и есть
        # ответ, дальше не идём. Причина существования таблицы — четыре файла
        # из `services/nsfw_tags` (2026-11-22), на которых правила дают
        # противоположный владельцу ответ: модель и детектор там молчат, а он
        # видит порно (или наоборот). Сигнала, различающего их, в корпусе нет.
        return {
            'rating': override,
            'score': 1.0,
            'source': sfw_classify.SOURCE_OVERRIDE,
            'reason': sfw_classify.REASON_OVERRIDE,
        }, 'override'
    if not use_model:
        # Тег-режим без extra: модели не было вовсе, поэтому и в `paths` пусто.
        return sfw_classify.classify_tags(tags), ''
    if kind == 'real':
        result = await asyncio.to_thread(sfw_classify.classify_file, abs_path, tags)
        return result, MODEL_NAME
    registry = nsfw_tags.rating_for_tags(tags)
    if registry:
        # ── ШАГ ПРОВЕРКИ (владелец, 2026-11-22, уточнён в тот же день) ────────
        # Дословно: «прооверка по реестру, если тегов нету → проверка нейронкой
        # safe/15 ок показываем; если же модель говорит 18+, то 18+; если же тег
        # 18+ ЕСТЬ, то ВСЁ РАВНО ИДЁТ ДОП ПРОВЕРКА НЕЙРОНКОЙ».
        #
        # То есть реестр больше НЕ решает в одиночку ни для одного тега: он даёт
        # вердикт, который нейронка (модель + детектор) подтверждает или снимает.
        # Исключений нет. Первая версия этого шага пропускала теги «сквозь
        # одежду» без проверки — механизм прожил один прогон и удалён: на 39
        # разных файлах один тег глушил проверку там, где она была нужна
        # (`Rule34/38371a09…`, где модель на 83.5% говорит safe).
        verified = await asyncio.to_thread(
            rating_model.classify_file, abs_path,
            not nsfw_tags.has_through_clothing(tags))
        label = verified.get('label')
        forced = bool((verified.get('region') or {}).get('hit'))
        if label == 'r18' or forced:
            # Реестр подтверждён — второй подписью модели или детектора.
            return {
                'rating': registry,
                'rating3': label if label in rating_model.RATING3_LABELS else None,
                'score': verified.get('score'),
                'gap': verified.get('gap'),
                'source': sfw_classify.SOURCE_TAGS,
                'reason': sfw_classify.REASON_REGISTRY_CONFIRMED,
            }, MODEL_NAME_ART
        if label in ('safe', 'r15'):
            # Реестр опровергнут: ни модель, ни детектор обнажённости не видят.
            return {
                'rating': rating_model.to_rating(label),
                'rating3': label,
                'score': verified.get('score'),
                'gap': verified.get('gap'),
                'source': sfw_classify.SOURCE_MODEL,
                'reason': sfw_classify.REASON_REGISTRY_OVERRULED,
            }, MODEL_NAME_ART
        # Модель не решилась — реестр сильнее нерешительности, как и раньше.
        return {
            'rating': registry,
            'score': 1.0,
            'source': sfw_classify.SOURCE_TAGS,
            'reason': sfw_classify.REASON_REGISTRY,
        }, MODEL_NAME_ART
    result = await asyncio.to_thread(
        rating_model.classify_file, abs_path,
        not nsfw_tags.has_through_clothing(tags))
    result['rating'] = rating_model.to_rating(result.get('label'))
    result['rating3'] = result.get('label')
    result['source'] = sfw_classify.SOURCE_MODEL
    return result, MODEL_NAME_ART


def _gap_of(result: dict) -> float | None:
    """Зазор top-1/top-2: у новой модели он уже посчитан, у WD — из `scores`."""
    gap = result.get('gap')
    if gap is not None:
        return float(gap)
    scores = result.get('scores') or {}
    if len(scores) > 1:
        ordered = sorted((float(v) for v in scores.values()), reverse=True)
        return round(ordered[0] - ordered[1], 4)
    return None


async def _run(rows: list[tuple[str, str, str]], use_model: bool, emit=None) -> None:
    """Тело прогона. Пишет прогресс в `_progress`, рейтинг — в БД по одному файлу."""
    global _cancel
    started = time.monotonic()
    media_settings = _state.settings
    try:
        async with get_async_session() as session:
            for index, (rel_path, tags, kind, override) in enumerate(rows, 1):
                if _cancel:
                    log.info('sfw_classify: cancelled — work kept', classified=_progress['classified'],
                             total=_progress['total'])
                    _finish(STATUS_CANCELLED)
                    return
                abs_path = _resolve_media(rel_path, media_settings)
                if not abs_path or not os.path.isfile(abs_path):
                    _progress['skipped'] += 1
                    _progress['index'] = index
                    log.info('sfw_classify: skipped not_found', index=index, total=len(rows),
                             file=os.path.basename(rel_path))
                    if emit is not None:
                        emit({'type': 'progress', 'index': index, 'total': len(rows),
                              'status': 'skip', 'reason': 'not_found', 'path': rel_path})
                    continue
                file_started = time.perf_counter()
                result, model_used = await _classify_row(abs_path, tags, kind, use_model, override)
                elapsed_file = time.perf_counter() - file_started
                rating = result.get('rating') if result.get('rating') in sfw_classify.RATING_CLASSES else ''
                raw3 = result.get('rating3')
                if raw3 not in rating_model.RATING3_LABELS:
                    raw3 = None
                reason = str(result.get('reason') or '')
                # «Смотрели и не поняли» — это вердикт, его пишем (пустой рейтинг +
                # NULL в сыром). «Не смотрели» (too_large, модель не поднялась) —
                # наоборот, строку не трогаем: иначе сбой модели выглядел бы как
                # «здесь нечего показывать», а следующий прогон не вернулся бы.
                if not rating and reason != rating_model.REASON_UNKNOWN:
                    if reason == 'too_large':
                        _progress['skipped'] += 1
                        log.info('sfw_classify: skipped too_large', index=index,
                                 total=len(rows), file=os.path.basename(rel_path))
                        if emit is not None:
                            emit({'type': 'progress', 'index': index, 'total': len(rows),
                                  'status': 'skip', 'reason': 'too_large', 'path': rel_path})
                        continue
                    _progress['errors'] += 1
                    log.warning('sfw_classify: unusable rating', file=os.path.basename(rel_path),
                                rating=result.get('rating'), reason=reason)
                    continue
                try:
                    # Четыре колонки ОДНИМ UPDATE: рейтинг одной модели рядом с
                    # уверенностью другой — это тихая ложь в строке.
                    await session.execute(
                        text(
                            'UPDATE files SET content_rating = :rating,'
                            ' content_rating3 = :raw3, content_rating_score = :score,'
                            ' content_rating_gap = :gap WHERE path = :path'
                        ),
                        {
                            'rating': rating,
                            'raw3': raw3,
                            'score': result.get('score') if result.get('score') is not None else None,
                            'gap': _gap_of(result),
                            'path': rel_path,
                        },
                    )
                    await session.commit()
                except Exception as e:
                    # Одна строка не должна убивать прогон: коммит повторяем на следующей.
                    _progress['errors'] += 1
                    log.error('sfw_classify: write failed', file=os.path.basename(rel_path), error=e)
                    continue

                _progress['classified'] += 1
                _progress['index'] = index
                _progress['last_path'] = rel_path
                if model_used:
                    _progress['paths'][model_used] = _progress['paths'].get(model_used, 0) + 1
                if rating:
                    _progress['counts'][rating] = _progress['counts'].get(rating, 0) + 1
                else:
                    _progress['unknown'] += 1
                if raw3:
                    _progress['raw3'][raw3] = _progress['raw3'].get(raw3, 0) + 1
                if reason == rating_model.REASON_NUDENET:
                    _progress['forced'] += 1
                source = result.get('source') or ''
                if source in _progress['sources']:
                    _progress['sources'][source] += 1
                if result.get('photo_weakness'):
                    _progress['photo_weakness'] += 1
                elapsed_total = time.monotonic() - started
                done = _progress['classified']
                per_file_ms = (elapsed_total / done) * 1000 if done else 0.0
                _progress['elapsed_seconds'] = round(elapsed_total, 1)
                _progress['ms_per_file'] = round(per_file_ms, 1)
                _progress['eta_seconds'] = round((len(rows) - index) * per_file_ms / 1000)
                if emit is not None:
                    emit({'type': 'progress', 'index': index, 'total': len(rows), 'status': 'ok',
                          'path': rel_path, 'rating': rating, 'raw3': raw3,
                          'score': result.get('score'), 'source': source,
                          'ms': round(elapsed_file * 1000, 1)})
                if done % 25 == 0:
                    log.info('sfw_classify: progress', done=done, total=len(rows),
                             ms_per_file=_progress['ms_per_file'], eta_s=_progress['eta_seconds'])
        _finish(STATUS_DONE)
        log.info(
            'sfw_classify: done',
            classified=_progress['classified'], total=_progress['total'],
            general=_progress['counts'].get('general', 0),
            sensitive=_progress['counts'].get('sensitive', 0),
            questionable=_progress['counts'].get('questionable', 0),
            explicit=_progress['counts'].get('explicit', 0),
            unknown=_progress['unknown'], forced_nudenet=_progress['forced'],
            wd_rows=_progress['paths'].get(MODEL_NAME, 0),
            art_rows=_progress['paths'].get(MODEL_NAME_ART, 0),
            model=_progress['sources'].get(sfw_classify.SOURCE_MODEL, 0),
            tags=_progress['sources'].get(sfw_classify.SOURCE_TAGS, 0),
            errors=_progress['errors'], skipped=_progress['skipped'],
            elapsed_s=_progress['elapsed_seconds'],
        )
    except asyncio.CancelledError:
        # Штатное завершение процесса (lifespan отменяет _bg_tasks): записанное
        # остаётся, статус не должен врать «running» после рестарта в dev.
        _finish(STATUS_CANCELLED, error='shutdown')
        raise
    except Exception as e:
        log.error('sfw_classify: job failed', error=e)
        _finish(STATUS_ERROR, error=str(e))


async def start(*, limit: int = 0, mode: str = 'auto', force: bool = False,
                trigger: str = 'manual', emit=None) -> dict:
    """Запустить прогон. Возвращает `{'ok', 'task_id', 'total', …}` или причину отказа.

    Один прогон на процесс: второй вызывающий получает `skipped` и снапшот
    текущего прогресса (то есть «присоединяется» к уже идущей работе, а не
    запускает вторую).
    """
    global _task, _cancel
    async with _lock:
        if _progress['status'] == STATUS_RUNNING:
            # `already_running`, а НЕ `skipped`: у прогресса уже есть ключ
            # `skipped` (счётчик пропущенных файлов), и одно имя с двумя
            # смыслами гарантированно путает читателя.
            snapshot = get_status()
            snapshot.update({'ok': True, 'already_running': True,
                             'reason': 'sfw_classify_in_progress'})
            return snapshot
        if mode not in ('auto', 'model', 'tags'):
            mode = 'auto'
        availability = sfw_classify.tagger_status()
        if mode == 'model' and not availability['available']:
            return {'ok': False, 'error': 'tagger_not_installed', 'hint': sfw_classify.INSTALL_HINT}
        use_model = bool(availability['available']) and mode in ('auto', 'model')
        rows = await _load_rows(force=force, limit=limit)
        task_id = secrets.token_hex(8)
        # Ручной запуск после отмены обязан РАБОТАТЬ: `_cancel` — флаг ТЕКУЩЕГО
        # прогона, а `_cancel_happened` — память процесса для авто-старта. Сброс
        # здесь — единственное место, где они намеренно расходятся.
        _cancel = False
        _progress.clear()
        _progress.update(_fresh_progress())
        _progress.update({
            'status': STATUS_RUNNING,
            'task_id': task_id,
            'trigger': trigger,
            'mode': mode,
            'source': sfw_classify.SOURCE_MODEL if use_model else sfw_classify.SOURCE_TAGS,
            'total': len(rows),
            'started_at': time.time(),
        })
        log.info('sfw_classify: started', task_id=task_id, trigger=trigger, mode=mode,
                 source=_progress['source'], total=len(rows), model=MODEL_NAME,
                 model_art=MODEL_NAME_ART, models='per-row by content_kind')
        _task = _state.spawn_task('sfw-classify', _run(rows, use_model, emit))
        return {'ok': True, 'task_id': task_id, 'total': len(rows), 'mode': mode,
                'source': _progress['source'], 'status': STATUS_RUNNING}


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
    """Стартовый триггер. Возвращает решение строкой: `scheduled` / `skipped_*`.

    Порядок проверок неслучаен и дёшев: настройка → занятость → отмена → COUNT →
    наличие extra. COUNT идёт ДО проверки extra, поэтому на полностью
    проклассифицированной библиотеке (`pending == 0`) не импортируется ни
    onnxruntime, ни numpy — и в логе остаётся одна debug-строка.
    """
    global _last_decision
    if not _state.settings.get('sfw_auto_classify', True):
        _last_decision = 'disabled'
        log.debug('sfw_classify: skipped (disabled by settings)')
        return _last_decision
    if _progress['status'] == STATUS_RUNNING:
        _last_decision = 'already_running'
        log.debug('sfw_classify: skipped (already running)')
        return _last_decision
    if _cancel_happened:
        _last_decision = 'skipped_after_cancel'
        log.debug('sfw_classify: skipped (cancelled earlier in this process)')
        return _last_decision
    try:
        pending = await count_pending(force=False)
    except Exception as e:
        _last_decision = 'count_failed'
        log.warning('sfw_classify: skipped (count failed)', error=e)
        return _last_decision
    if pending <= 0:
        _last_decision = 'skipped_nothing_to_classify'
        log.debug('sfw_classify: skipped (nothing to classify)')
        return _last_decision
    if not sfw_classify.tagger_status()['available']:
        _last_decision = 'skipped_tagger_missing'
        log.debug('sfw_classify: skipped (tagger extra missing)')
        return _last_decision
    result = await start(limit=0, mode='auto', force=False, trigger='startup')
    if result.get('total'):
        _last_decision = 'scheduled'
        log.info('sfw_classify: scheduled', files=result['total'])
    else:
        _last_decision = 'skipped_nothing_to_classify'
        log.debug('sfw_classify: skipped (nothing to classify)')
    return _last_decision
