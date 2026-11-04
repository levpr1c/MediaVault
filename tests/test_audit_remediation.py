"""F-10: scan-progress SSE requires auth (realtime.py).

Анонимный доступ к /api/scan-progress (SSE) раскрывает активность
сканирования и создаёт per-client asyncio.Queue ресурсную поверхность.
Эндпоинт должен требовать аутентификацию; при отсутствии пользователей в БД
— open-access (как require_auth).

Примечание: аутентифицированный SSE-стрим (200 + event-stream) здесь НЕ
тестируется — TestClient буферизует бесконечный SSE-поток целиком и
зависает на чтении тела. F-10 gate для SSE доказывается тестом 401 ниже.

`WS /api/ws/scan` и его два теста удалены вместе с эндпоинтом: единственным
читателем был SSE, и WS-дублёр не имел ни одного вызывающего в шести SPA,
`static/legacy/**` и `templates/**`.
"""

# ── SSE: /api/scan-progress ────────────────────────────────────────────


def test_scan_progress_sse_requires_auth(client):
    """Анонимный GET /api/scan-progress → 401 (F-10)."""
    resp = client.get('/api/scan-progress')
    assert resp.status_code == 401
