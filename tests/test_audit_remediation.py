"""F-10: scan-progress SSE + scan WebSocket require auth (realtime.py).

Анонимный доступ к /api/scan-progress (SSE) и /api/ws/scan (WebSocket)
раскрывает активность сканирования и создаёт per-client asyncio.Queue
ресурсную поверхность. Оба эндпоинта должны требовать аутентификацию;
при отсутствии пользователей в БД — open-access (как require_auth).

Примечание: аутентифицированный SSE-стрим (200 + event-stream) здесь НЕ
тестируется — TestClient буферизует бесконечный SSE-поток целиком и
зависает на чтении тела. F-10 gate для SSE доказывается тестом 401 ниже;
аутентифицированный realtime-путь покрыт WS-тестом test_scan_ws_authenticated.
"""

import pytest
from starlette.websockets import WebSocketDisconnect

# ── SSE: /api/scan-progress ────────────────────────────────────────────


def test_scan_progress_sse_requires_auth(client):
    """Анонимный GET /api/scan-progress → 401 (F-10)."""
    resp = client.get('/api/scan-progress')
    assert resp.status_code == 401


# ── WebSocket: /api/ws/scan ────────────────────────────────────────────


def test_scan_ws_requires_auth(client):
    """Анонимный WS-коннект отклоняется на handshake (F-10)."""
    with pytest.raises(WebSocketDisconnect) as exc_info, client.websocket_connect('/api/ws/scan'):
        pass
    assert exc_info.value.code == 1008


def test_scan_ws_authenticated(auth_client):
    """Аутентифицированный WS получает текущий прогресс сразу."""
    with auth_client.websocket_connect('/api/ws/scan') as ws:
        data = ws.receive_json()
        assert isinstance(data, dict)
        assert 'status' in data
