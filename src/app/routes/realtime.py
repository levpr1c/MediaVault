"""Realtime endpoints: scan-progress streaming (SSE + WebSocket).

Экспорт: realtime_router

FastAPI StreamingResponse с Server-Sent Events для live-обновлений
прогресса сканирования. WebSocket endpoint для альтернативного
клиента. Поддерживает множественные подключения — каждый клиент
получает свой progress stream через asyncio.Queue.
"""

import asyncio
import contextlib
import json
from collections.abc import AsyncGenerator

from fastapi import APIRouter, Depends, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse

from ..auth import _has_users, require_auth
from ..helpers import log_error, log_info
from ..state import spawn_task

realtime_router = APIRouter()

# ── Scan Progress Broadcaster ──────────────────────────────
# Singleton: опрашивает _scan_progress из tasks/scan.py,
# рассылает обновления всем подключённым клиентам.


class _ScanProgressBroadcaster:
    """Бродкастер: polling dict → broadcast в asyncio.Queue клиентов.

    Каждый SSE-клиент создаёт свою Queue. При отключении —
    queue удаляется из множества.
    """

    def __init__(self) -> None:
        self._clients: set[asyncio.Queue] = set()
        self._last_snapshot: dict = {}
        self._poll_interval: float = 0.5
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None

    async def _get_progress(self) -> dict:
        """Читает текущий прогресс из tasks/scan.py (async-safe)."""
        try:
            from ..tasks import scan as scan_module
            async with scan_module._scan_progress_lock:
                return {k: scan_module._scan_progress[k] for k in scan_module._scan_progress}
        except Exception as e:
            log_error('realtime: failed to read scan progress: %s', e)
            return {'status': 'error', 'error': 'internal_error'}

    async def _broadcast_loop(self) -> None:
        """Фоновая петля: опрашивает прогресс и шлёт всем клиентам."""
        while True:
            try:
                snapshot = await self._get_progress()
                if snapshot != self._last_snapshot:
                    self._last_snapshot = snapshot
                    dead: list[asyncio.Queue] = []
                    async with self._lock:
                        for q in self._clients:
                            try:
                                q.put_nowait(snapshot)
                            except asyncio.QueueFull:
                                dead.append(q)
                        for q in dead:
                            self._clients.discard(q)
            except asyncio.CancelledError:
                break
            except Exception as e:
                log_error('realtime: broadcast error: %s', e)
            await asyncio.sleep(self._poll_interval)

    def ensure_running(self) -> None:
        """Запускает фоновую петлю (вызывается при первом подключении)."""
        if self._task is not None and not self._task.done():
            return
        try:
            self._task = spawn_task('realtime-scan-progress-broadcast', self._broadcast_loop())
            log_info('realtime: scan-progress broadcast loop started')
        except RuntimeError:
            pass

    async def subscribe(self) -> asyncio.Queue:
        """Подписывает нового клиента, возвращает его Queue."""
        q: asyncio.Queue = asyncio.Queue(maxsize=50)
        async with self._lock:
            self._clients.add(q)
        # При первом клиенте — запускаем polling loop
        self.ensure_running()
        return q

    async def unsubscribe(self, q: asyncio.Queue) -> None:
        """Отписывает клиента."""
        async with self._lock:
            self._clients.discard(q)


_broadcaster = _ScanProgressBroadcaster()


# ── SSE Helpers ────────────────────────────────────────────


def _format_sse(data: dict) -> str:
    """Форматирует dict в SSE-сообщение: data: {...}\n\n"""
    return f'data: {json.dumps(data, ensure_ascii=False)}\n\n'


# ── SSE Endpoint ───────────────────────────────────────────


async def _scan_progress_stream(request: Request) -> AsyncGenerator[str, None]:
    """Async generator: stream scan progress to client.

    Каждый клиент получает свою Queue. При отключении —
    queue удаляется из множества. При пустом queue —
    heartbeat каждые 15s чтобы соединение не рвалось.
    """
    q = await _broadcaster.subscribe()
    try:
        # Отправляем текущий статус сразу при подключении
        current = await _broadcaster._get_progress()
        yield _format_sse(current)

        while True:
            # Проверяем, отключился ли клиент
            if await request.is_disconnected():
                break

            try:
                # Ждём обновления или heartbeat timeout
                progress = await asyncio.wait_for(q.get(), timeout=15.0)
                yield _format_sse(progress)
            except TimeoutError:
                # Heartbeat — keeps connection alive through proxies
                yield ': heartbeat\n\n'
    except asyncio.CancelledError:
        pass
    except Exception as e:
        log_error('realtime: stream error: %s', e)
        yield _format_sse({'status': 'error', 'error': 'internal_error'})
    finally:
        await _broadcaster.unsubscribe(q)


@realtime_router.get('/scan-progress')
async def api_scan_progress_sse(request: Request, user: dict = Depends(require_auth)):
    """SSE endpoint: live scan progress stream.

    Auth: Depends(require_auth) — анонимные запросы получают 401
    (F-10: scan-activity disclosure + per-client asyncio.Queue surface).

    Response headers:
        Cache-Control: no-cache
        Connection: keep-alive
        Content-Type: text/event-stream
        X-Accel-Buffering: no  (for nginx proxy)

    Usage (JS):
        const es = new EventSource('/api/scan-progress');
        es.onmessage = (e) => { const data = JSON.parse(e.data); ... };
    """
    return StreamingResponse(
        _scan_progress_stream(request),
        media_type='text/event-stream',
        headers={
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
        },
    )


# ── WebSocket Endpoint ────────────────────────────────────


@realtime_router.websocket('/ws/scan')
async def websocket_scan_progress(websocket: WebSocket) -> None:
    """WebSocket endpoint: live scan progress stream.

    Auth: проверка сессионной cookie ДО accept() — неаутентифицированные
    подключения отклоняются (F-10). При отсутствии пользователей в БД —
    open-access (как require_auth).

    Альтернатива SSE — отправляет тот же прогресс через WebSocket.
    Формат сообщений идентичен SSE: JSON dict.

    Usage (JS):
        const ws = new WebSocket(`ws://${location.host}/api/ws/scan`);
        ws.onmessage = (e) => { const data = JSON.parse(e.data); ... };
    """
    # ── Auth gate (F-10): reject unauthenticated handshakes ─────────────
    if await _has_users() and not websocket.session.get('authenticated'):
        log_info('realtime: rejecting unauthenticated ws/scan connection')
        await websocket.close(code=1008)  # policy violation — handshake denied
        return

    await websocket.accept()
    q = await _broadcaster.subscribe()
    try:
        # Отправляем текущий статус сразу при подключении
        current = await _broadcaster._get_progress()
        await websocket.send_json(current)

        while True:
            try:
                progress = await asyncio.wait_for(q.get(), timeout=15.0)
                await websocket.send_json(progress)
            except TimeoutError:
                # Heartbeat — keeps connection alive
                await websocket.send_json({'status': 'ping'})
    except WebSocketDisconnect:
        pass
    except asyncio.CancelledError:
        pass
    except Exception as e:
        log_error('realtime: websocket error: %s', e)
        with contextlib.suppress(Exception):
            await websocket.close()
    finally:
        await _broadcaster.unsubscribe(q)
