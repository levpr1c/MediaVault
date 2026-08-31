"""Менеджер фоновых задач загрузки контента.

Экспорт: start_background_task, download_tasks, download_tasks_lock.
"""

import asyncio
import secrets

from ..helpers import log_error, log_info
from ..state import spawn_task

download_tasks = {}
download_tasks_lock = asyncio.Lock()


def start_background_task(task_type, fn, *args, **kwargs):
    """Запускает background задачу. Возвращает task_id.

    Синхронная обёртка: вызывается из async-роутов без await (тесты
    подменяют её sync-функцией, возвращающей task_id). Регистрация — в
    потоке event loop, поэтому простая запись в dict безопасна; статус
    задачи обновляется из фоновой корутины под asyncio.Lock.
    """
    task_id = secrets.token_hex(8)
    download_tasks[task_id] = {
        'type': task_type, 'status': 'running',
        'progress': 0, 'total': 0, 'errors': 0,
        'message': '', 'result_data': None
    }
    log_info('[BgTask] start task_id=%s type=%s fn=%s', task_id, task_type, fn.__name__)

    async def _run():
        try:
            result = fn(*args, **kwargs)
            if asyncio.iscoroutine(result):
                result = await result
            if isinstance(result, tuple):
                result = result[0]
            async with download_tasks_lock:
                t = download_tasks[task_id]
                t['status'] = 'completed'
                t['result_data'] = result if isinstance(result, dict) else None
            log_info('[BgTask] completed task_id=%s type=%s', task_id, task_type)
        except Exception as e:
            async with download_tasks_lock:
                t = download_tasks.get(task_id, {})
                t['status'] = 'failed'
                t['message'] = str(e)
            log_error('[BgTask] FAILED task_id=%s type=%s: %s', task_id, task_type, e)

    spawn_task(f'bg-dl:{task_type}:{task_id}', _run())
    return task_id