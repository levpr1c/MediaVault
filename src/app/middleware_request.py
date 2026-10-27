"""Контекст HTTP-запроса: ``request_id`` и одна строка ``http.request``.

Чистый ASGI, как и ``_SecurityHeadersMiddleware``: заголовок ``X-Request-ID``
должен попасть и на HTML, и на JSON, и на редирект, и на ответ об ошибке.
``request_id`` кладётся в contextvars, поэтому любая строка лога, написанная
внутри обработчика, несёт тот же идентификатор без протягивания параметров.

Один запрос — ровно одна строка ``http.request``. Статика (``/static/...``)
логируется на DEBUG: иначе каждая страница даёт десяток строк про шрифты.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

import structlog

from .logging_setup import get_logger

log = get_logger(__name__)

#: Что считаем шумом: отдаётся браузеру десятками на каждую страницу.
_QUIET_PREFIXES = ('/static/', '/favicon')

_HEADER_NAME = 'x-request-id'
_MAX_HEADER_LEN = 64


def _client_request_id(scope: dict[str, Any]) -> str | None:
    """Взять ``X-Request-ID`` клиента, если он безопасен для лога.

    Значение уходит в каждую строку лога, поэтому переводы строк и прочая
    пунктуация отбрасываются: иначе один заголовок подделывает чужую запись.
    """
    for key, value in scope.get('headers') or ():
        if key.lower() != _HEADER_NAME.encode('ascii'):
            continue
        try:
            text = value.decode('latin-1').strip()
        except Exception:  # noqa: BLE001 — битый заголовок просто игнорируем
            return None
        if not text or len(text) > _MAX_HEADER_LEN:
            return None
        if not all(char.isalnum() or char in '-_.' for char in text):
            return None
        return text
    return None


def _is_quiet(path: str) -> bool:
    return path.startswith(_QUIET_PREFIXES)


class RequestContextMiddleware:
    """Привязать ``request_id``, вернуть ``X-Request-ID`` и залогировать запрос."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return

        method = scope.get('method', '')
        path = scope.get('path', '')

        request_id = _client_request_id(scope) or uuid.uuid4().hex[:16]
        scope.setdefault('state', {})['request_id'] = request_id

        tokens = structlog.contextvars.bind_contextvars(request_id=request_id)
        started = time.perf_counter()
        status_box: dict[str, int | None] = {'status': None}

        async def send_wrapper(message: dict[str, Any]) -> None:
            if message['type'] == 'http.response.start':
                status_box['status'] = message['status']
                headers = list(message.get('headers') or [])
                if not any(key.lower() == _HEADER_NAME.encode('ascii') for key, _ in headers):
                    headers.append((_HEADER_NAME.encode('ascii'), request_id.encode('latin-1')))
                    message['headers'] = headers
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            extra = dict((scope.get('state') or {}).get('log_extra') or {})
            self._emit('error', method, path, 500, started, exc_info=True, **extra)
            raise
        else:
            status = status_box['status']
            if status is not None:
                extra = dict((scope.get('state') or {}).get('log_extra') or {})
                self._emit(self._level_for(status), method, path, status, started, **extra)
        finally:
            structlog.contextvars.reset_contextvars(**tokens)

    @staticmethod
    def _level_for(status: int) -> str:
        if status >= 500:
            return 'error'
        if status >= 400:
            return 'warning'
        return 'info'

    @staticmethod
    def _emit(level: str, method: str, path: str, status: int, started: float, **extra: Any) -> None:
        if _is_quiet(path):
            level = 'debug'
        duration_ms = round((time.perf_counter() - started) * 1000, 1)
        getattr(log, level)(
            'http.request',
            method=method,
            path=path,
            status=status,
            duration_ms=duration_ms,
            **extra,
        )
