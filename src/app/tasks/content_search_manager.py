"""Менеджер фоновых задач загрузки контента.

Экспорт: start_background_task, download_tasks, download_tasks_lock.
"""

import asyncio
import secrets

from ..logging_setup import get_logger
from ..state import spawn_task

log = get_logger(__name__)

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
    log.info('[BgTask] start', task_id=task_id, type=task_type, fn=fn.__name__)

    async def _run():
        try:
            result = fn(*args, **kwargs)
            if asyncio.iscoroutine(result):
                result = await result
            if isinstance(result, tuple):
                result = result[0]
            async with download_tasks_lock:
                t = download_tasks[task_id]
                if isinstance(result, dict) and result.get('error'):
                    # `{'error': snake}` — the app-wide failure shape — is how a
                    # task reports a refusal it decided on itself (the SSRF gate
                    # answering `blocked_url`). It is a FAILED task with the
                    # reason in `message`, not a "completed" one whose payload
                    # happens to carry an error: the page polls status+message.
                    t['status'] = 'failed'
                    t['message'] = str(result['error'])
                else:
                    t['status'] = 'completed'
                    t['result_data'] = result if isinstance(result, dict) else None
            log.info('[BgTask] completed', task_id=task_id, type=task_type)
        except Exception as e:
            async with download_tasks_lock:
                t = download_tasks.get(task_id, {})
                t['status'] = 'failed'
                t['message'] = str(e)
            log.error('[BgTask] FAILED', task_id=task_id, type=task_type, error=e)

    spawn_task(f'bg-dl:{task_type}:{task_id}', _run())
    return task_id