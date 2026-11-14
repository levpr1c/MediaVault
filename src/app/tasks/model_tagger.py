"""Фоновая задача: до-заполнить строки, у которых нет НАСТОЯЩИХ тегов, тегами модели.

Владелец (2026-11-14): «Files that still have no real tags get tags from the
model — also a separate button, never automatic». Поэтому здесь НЕТ
`maybe_autostart`: у задачи нет стартового хука вообще, и в пайплайне
(`tasks/pipeline`) она стоит в списке ручных стадий. Отсутствие функции — самый
дешёвый способ гарантировать «никогда автоматически»: вызывать нечего.

Кого берём: тот же набор, что у кнопки tagfetch-retry — «строка без настоящего
тега», и он НЕ переписан здесь заново, а взят у `services.tagfetch_ops
.list_untagged` (тот же предикат `_has_non_meta_tags`, что питает `fetched` в
пейлоаде галереи и фильтры tagged/untagged). Второй предикат «что считать
нетегированным» разошёлся бы с первым на первой же правке.

Куда пишем: таблица `file_model_tags` (path PK, tags CSV, model, updated_at),
НЕ `files.tags`. Причина в docstring миграции `b5f7c2d8a130`: `files.tags`
питает флаг `fetched` и предикаты tagged/untagged, и модельный тег внутри него
сделал бы «есть настоящие теги» ложью для каждой тронутой строки; плюс
происхождение потерялось бы — tagfetch сливает `files.tags` повторным прогоном.

Политика записи: `INSERT … ON CONFLICT(path) DO UPDATE` + `commit` ПОСЛЕ
КАЖДОГО файла (как в `tasks/sfw_classify` и `tasks/content_kind_job`): отмена на
1500-м из 2832 оставляет 1500 готовых строк, а не ноль. Пустой результат НЕ
пишется: «модель посмотрела и тегов не нашла» не должно навсегда выкидывать
строку из очереди (следующий прогон попробует снова).

Реестр — модульные синглтоны, как у соседних задач; третий global-словарь в
`state.py` не нужен.

Экспорт: start, get_status, request_cancel, count_pending, wait_completion,
         get_tags, rows_written, cancel_commands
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
from ..services import model_tagger

log = get_logger(__name__)

STATUS_IDLE = 'idle'
STATUS_RUNNING = 'running'
STATUS_DONE = 'done'
STATUS_CANCELLED = 'cancelled'
STATUS_ERROR = 'error'

MODEL_NAME = model_tagger.MODEL_NAME

_lock = asyncio.Lock()
_cancel = False
_task: asyncio.Task | None = None
_cancel_happened = False

#: Причины, при которых идти по следующей строке бессмысленно: модель не
#: поднимается вообще. Отличать от `model_error:*` обязательно, иначе прогон на
#: 2832 файла повторит неудачную загрузку 2832 раза.
_MODEL_LEVEL_REASONS = frozenset({
    'dependency_missing', 'model_download_failed', 'session_failed',
})


def _fresh_progress() -> dict:
    return {
        'status': STATUS_IDLE,
        'task_id': '',
        'trigger': '',          # manual | pipeline
        'index': 0,
        'total': 0,
        'tagged': 0,
        'skipped': 0,
        'errors': 0,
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
    return dict(_progress)


def cancel_commands() -> bool:
    """Пользователь уже отменял прогон в этом процессе."""
    return _cancel_happened


def request_cancel() -> bool:
    """Попросить прогон остановиться. False — если останавливать нечего."""
    global _cancel, _cancel_happened
    if _progress['status'] != STATUS_RUNNING:
        return False
    _cancel = True
    _cancel_happened = True
    log.info('model_tagger: cancel requested', index=_progress['index'], total=_progress['total'])
    return True


async def rows_written() -> int:
    """Сколько строк вообще лежит в `file_model_tags` (живая цифра, не прогресс)."""
    try:
        async with get_async_session() as session:
            return int((await session.execute(text('SELECT COUNT(*) FROM file_model_tags'))).scalar_one())
    except Exception as e:
        log.warning('model_tagger: rows_written failed', error=e)
        return 0


async def get_tags(rel_path: str) -> list[str]:
    """Теги модели для одной строки (CSV → список). Пусто — модель её не трогала."""
    async with get_async_session() as session:
        row = (await session.execute(
            text('SELECT tags FROM file_model_tags WHERE path = :path'), {'path': rel_path},
        )).fetchone()
    if not row or not row[0]:
        return []
    return [token.strip() for token in str(row[0]).split(',') if token.strip()]


async def _pending_paths(force: bool) -> list[str]:
    """Пути, которые задача возьмёт: «нет настоящих тегов» по каноническому предикату.

    `list_untagged` — единственный владелец вопроса «строка без настоящего
    тега»; здесь он зовётся с `state='all'` и `per_page=0` (fetch-all), а
    комиксы исключены: их страницы — это арт по определению, и теги модели им не
    нужны.
    """
    from ..services.tagfetch_ops import list_untagged

    listing = await list_untagged(state='all', folder=None, per_page=0, include_comics=False)
    paths = [str(item['path']) for item in listing.get('items', []) if item.get('path')]
    if not paths or force:
        return paths
    # SQLite не умеет IN по tuple через text() без expandable-бина; словарь
    # готовых строк на 2832 записи дешевле, чем второй диалект запроса.
    async with get_async_session() as session:
        done = {row[0] for row in (await session.execute(text('SELECT path FROM file_model_tags'))).fetchall()}
    return [path for path in paths if path not in done]


async def count_pending(force: bool = False) -> int:
    """Сколько строк задача возьмёт (для текста кнопки и статуса пайплайна)."""
    return len(await _pending_paths(force))


def _finish(status: str, error: str = '') -> None:
    _progress['status'] = status
    _progress['finished_at'] = time.time()
    _progress['eta_seconds'] = 0
    if error:
        _progress['error'] = error


def _resolve_media(rel_path: str, media_settings: dict) -> str | None:
    """Разрешить путь файла. `allow_restricted=True` — по той же причине, что в
    `sfw_classify._resolve_media`: гейт ограниченных путей — про ОТДАЧУ, а не про
    чтение внутри процесса."""
    if not rel_path:
        return None
    return _safe_media_path(rel_path, media_settings, allow_restricted=True)


async def _run(rows: list[str]) -> None:
    """Тело прогона: прогресс в `_progress`, теги — в `file_model_tags` по одному файлу."""
    global _cancel
    started = time.monotonic()
    media_settings = _state.settings
    try:
        async with get_async_session() as session:
            for index, rel_path in enumerate(rows, 1):
                if _cancel:
                    log.info('model_tagger: cancelled — work kept',
                             tagged=_progress['tagged'], total=_progress['total'])
                    _finish(STATUS_CANCELLED)
                    return
                abs_path = _resolve_media(rel_path, media_settings)
                if not abs_path or not os.path.isfile(abs_path):
                    _progress['skipped'] += 1
                    _progress['index'] = index
                    log.info('model_tagger: skipped not_found', index=index, total=len(rows),
                             file=os.path.basename(rel_path))
                    continue
                result = await asyncio.to_thread(model_tagger.suggest_tags, abs_path)
                tags = result.get('tags') or []
                reason = result.get('reason') or ''
                if not tags:
                    if reason in _MODEL_LEVEL_REASONS:
                        log.error('model_tagger: model unusable — run aborted',
                                  reason=reason, index=index, total=len(rows))
                        _finish(STATUS_ERROR, error=reason)
                        return
                    # Пустой ответ и `too_large` — не результат: строку не трогаем,
                    # следующий прогон попробует снова.
                    _progress['skipped'] += 1
                    _progress['index'] = index
                    log.info('model_tagger: skipped', index=index, total=len(rows),
                             reason=reason or 'no_tags', file=os.path.basename(rel_path))
                    continue
                try:
                    await session.execute(
                        text('INSERT INTO file_model_tags (path, tags, model, updated_at) '
                             'VALUES (:path, :tags, :model, :updated_at) '
                             'ON CONFLICT(path) DO UPDATE SET tags = excluded.tags, '
                             'model = excluded.model, updated_at = excluded.updated_at'),
                        {'path': rel_path, 'tags': ','.join(tags), 'model': MODEL_NAME,
                         'updated_at': int(time.time())},
                    )
                    await session.commit()
                except Exception as e:
                    # Одна строка не должна убивать прогон.
                    _progress['errors'] += 1
                    log.error('model_tagger: write failed', file=os.path.basename(rel_path), error=e)
                    continue
                _progress['tagged'] += 1
                _progress['index'] = index
                _progress['last_path'] = rel_path
                elapsed_total = time.monotonic() - started
                done = _progress['tagged']
                per_file_ms = (elapsed_total / done) * 1000 if done else 0.0
                _progress['elapsed_seconds'] = round(elapsed_total, 1)
                _progress['ms_per_file'] = round(per_file_ms, 1)
                _progress['eta_seconds'] = round((len(rows) - index) * per_file_ms / 1000)
                if done % 25 == 0:
                    log.info('model_tagger: progress', done=done, total=len(rows),
                             ms_per_file=_progress['ms_per_file'], eta_s=_progress['eta_seconds'])
        _finish(STATUS_DONE)
        log.info(
            'model_tagger: done',
            tagged=_progress['tagged'], total=_progress['total'],
            skipped=_progress['skipped'], errors=_progress['errors'],
            elapsed_s=_progress['elapsed_seconds'], model=MODEL_NAME,
        )
    except asyncio.CancelledError:
        # Штатное завершение процесса: записанное остаётся, статус не должен
        # врать «running» после рестарта.
        _finish(STATUS_CANCELLED, error='shutdown')
        raise
    except Exception as e:
        log.error('model_tagger: job failed', error=e)
        _finish(STATUS_ERROR, error=str(e))


async def start(*, limit: int = 0, force: bool = False, trigger: str = 'manual') -> dict:
    """Запустить прогон. Возвращает `{'ok', 'task_id', 'total', …}` или причину отказа.

    Один прогон на процесс: второй вызывающий получает `already_running` и
    снапшот прогресса.
    """
    global _task, _cancel
    async with _lock:
        if _progress['status'] == STATUS_RUNNING:
            snapshot = get_status()
            snapshot.update({'ok': True, 'already_running': True,
                             'reason': 'model_tagger_in_progress'})
            return snapshot
        availability = model_tagger.status()
        if not availability['available']:
            return {'ok': False, 'error': 'tagger_not_installed',
                    'hint': availability['hint'], 'reason': availability['reason']}
        rows = await _pending_paths(force=force)
        if limit > 0:
            rows = rows[:limit]
        task_id = secrets.token_hex(8)
        # Ручной запуск после отмены обязан РАБОТАТЬ: `_cancel` — флаг текущего
        # прогона, `_cancel_happened` — память процесса.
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
        log.info('model_tagger: started', task_id=task_id, trigger=trigger,
                 total=len(rows), model=MODEL_NAME)
        _task = _state.spawn_task('model-tagger', _run(rows))
        return {'ok': True, 'task_id': task_id, 'total': len(rows), 'status': STATUS_RUNNING}


async def wait_completion() -> str:
    """Дождаться конца прогона (пайплайну нужно записать стадию). `''` — нечего ждать."""
    task = _task
    if task is None:
        return _progress['status']
    try:
        await asyncio.shield(task)
    except asyncio.CancelledError:
        raise
    except Exception:
        # Тело задачи само логирует и ставит статус; ждущему достаточно статуса.
        pass
    return _progress['status']
