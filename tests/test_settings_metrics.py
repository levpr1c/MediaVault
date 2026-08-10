"""Tests for T10: metrics_* fields in POST /api/settings.

Covers:
(a) admin POST {metrics_token, metrics_snapshot_interval_sec} → GET returns them;
(b) interval clamp: POST 10 → stored 30;
(c) non-admin POST admin-only field → 200, field dropped (D6: косметика разрешена, admin-only отбрасывается);
(d) existing fields still round-trip (regression: theme=light).
"""

import contextlib
import os

from app.config import SETTINGS_FILE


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


def test_non_admin_post_forbidden(user_client):
    """(c) POST /api/settings под залогиненным не-админом → 200, admin-only поле (metrics_token) отброшено.

    D6: не-админ может менять косметику (_USER_EDITABLE_SETTINGS_KEYS),
    admin-only поля молча отбрасываются (раньше был 403).
    """
    _unlink_settings()
    resp = user_client.post('/api/settings', json={'metrics_token': 'tok'})
    assert resp.status_code == 200
    assert resp.json()['ok'] is True

    # admin-only поле не применилось
    s = user_client.get('/api/settings').json()
    assert s.get('metrics_token') != 'tok'


def test_existing_fields_still_roundtrip(auth_client):
    """(d) регрессия: существующее поле theme продолжает сохраняться."""
    _unlink_settings()
    resp = auth_client.post('/api/settings', json={'theme': 'light'})
    assert resp.status_code == 200

    s = auth_client.get('/api/settings').json()
    assert s['theme'] == 'light'
