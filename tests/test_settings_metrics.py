"""Tests for T10: metrics_* fields in POST /api/settings.

Covers:
(a) admin POST {metrics_token, metrics_snapshot_interval_sec} → GET returns them;
(b) interval clamp: POST 10 → stored 30;
(c) non-admin POST → 403 (contract preserved);
(d) existing fields still round-trip (regression: theme=light).
"""

import contextlib
import os
import sqlite3

from werkzeug.security import generate_password_hash

from app.config import _DB_PATH, SETTINGS_FILE


def _unlink_settings() -> None:
    """Удалить settings.json — изоляция от тестов, пишущих в файл (T5 learnings)."""
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SETTINGS_FILE)


def test_metrics_fields_roundtrip(auth_client):
    """(a) admin POST двух metrics_* полей → GET /api/settings возвращает их."""
    _unlink_settings()
    resp = auth_client.post(
        '/api/settings',
        json={'metrics_token': 'tok', 'metrics_snapshot_interval_sec': 60},
    )
    assert resp.status_code == 200

    get_resp = auth_client.get('/api/settings')
    assert get_resp.status_code == 200
    s = get_resp.json()
    assert s['metrics_token'] == 'tok'
    assert s['metrics_snapshot_interval_sec'] == 60


def test_interval_clamped_to_minimum(auth_client):
    """(b) интервал ниже минимума (10) → сохранённое значение 30."""
    _unlink_settings()
    resp = auth_client.post('/api/settings', json={'metrics_snapshot_interval_sec': 10})
    assert resp.status_code == 200

    s = auth_client.get('/api/settings').json()
    assert s['metrics_snapshot_interval_sec'] == 30


def test_non_admin_post_forbidden(client):
    """(c) POST /api/settings под залогиненным не-админом → 403 (контракт не ослаблен)."""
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

    post_resp = client.post('/api/settings', json={'metrics_token': 'tok'})
    assert post_resp.status_code == 403
    assert post_resp.json()['error'] == 'forbidden'


def test_existing_fields_still_roundtrip(auth_client):
    """(d) регрессия: существующее поле theme продолжает сохраняться."""
    _unlink_settings()
    resp = auth_client.post('/api/settings', json={'theme': 'light'})
    assert resp.status_code == 200

    s = auth_client.get('/api/settings').json()
    assert s['theme'] == 'light'
