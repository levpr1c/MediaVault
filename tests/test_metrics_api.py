"""Tests for T8: /api/admin/metrics + /api/admin/metrics/history.

Covers:
(a) GET /api/admin/metrics (admin) → 200 + snapshot JSON с files_total;
(b) GET /api/admin/metrics/history?hours=24 → 200 + points == [] на пустой таблице;
(c) залогиненный не-админ → 403 на оба эндпоинта (контракт не ослаблен);
(d) аноним → 401 на оба эндпоинта;
(e) после _write_snapshot() history отдаёт точки с ts/name/value/labels.
"""

import sqlite3

from werkzeug.security import generate_password_hash

from app.config import _DB_PATH
from app.tasks import metrics_snapshot


def _clear_history() -> None:
    """Очистить metrics_history — изоляция от снапшот-тестов (T5)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM metrics_history')
        conn.commit()
    finally:
        conn.close()


def _login_as_regular(client) -> None:
    """Залогиниться как не-админ (user regular / pass123)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            "INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)",
            ['regular', generate_password_hash('pass123'), 'user'],
        )
        conn.commit()
    finally:
        conn.close()
    resp = client.post('/api/login', json={'username': 'regular', 'password': 'pass123'})
    assert resp.status_code == 200


def test_snapshot_admin_ok(auth_client):
    """(a) GET /api/admin/metrics под админом → 200 + snapshot-ключи.

    Включая аддитивные разбивки дашборда: логины по устройствам (auth_client
    логинится → desktop), загрузки по сайтам, бакеты латентности.
    """
    resp = auth_client.get('/api/admin/metrics')
    assert resp.status_code == 200
    data = resp.json()
    assert 'files_total' in data
    assert 'db_size_bytes' in data
    assert isinstance(data['files_total'], (int, float))
    assert isinstance(data['logins_by_device'], dict)
    assert data['logins_by_device'].get('desktop', 0) > 0
    assert isinstance(data['downloads_by_site'], dict)
    assert isinstance(data['latency_buckets'], list)


def test_history_empty_points(auth_client):
    """(b) history на пустой таблице → 200 + points == []."""
    _clear_history()
    resp = auth_client.get('/api/admin/metrics/history?hours=24')
    assert resp.status_code == 200
    data = resp.json()
    assert data['points'] == []


def test_non_admin_forbidden(client):
    """(c) залогиненный user → 403 на оба эндпоинта."""
    _login_as_regular(client)
    assert client.get('/api/admin/metrics').status_code == 403
    assert client.get('/api/admin/metrics/history?hours=24').status_code == 403


def test_anonymous_unauthorized(client):
    """(d) аноним (без сессии) → 401 на оба эндпоинта."""
    assert client.get('/api/admin/metrics').status_code == 401
    assert client.get('/api/admin/metrics/history?hours=24').status_code == 401


async def test_history_returns_points_after_snapshot(auth_client):
    """(e) после _write_snapshot() history отдаёт точки из metrics_history."""
    _clear_history()
    await metrics_snapshot._write_snapshot()

    resp = auth_client.get('/api/admin/metrics/history?hours=24')
    assert resp.status_code == 200
    data = resp.json()
    points = data['points']
    assert points, 'expected non-empty points after _write_snapshot()'
    names = {p['name'] for p in points}
    assert 'files_total' in names
    assert 'db_size_bytes' in names
    assert all('ts' in p and 'value' in p and 'labels' in p for p in points)
