"""W5-7 download matrix: device preset + server roles keys + server-download gate.

Truth table (demo 4, .lavish/gallery-w5-chrome.html):
- user + presetON -> device only (server fetch 403)
- moderator/admin/god -> + server fetch (200 / not-403)
- presetOFF -> device hidden (frontend); server by role only
- /api/media stays require_auth (D1: viewing pipe, no download gate)

Keys (settings.json only, no migration):
- download_device_preset: {user, moderator, admin, god} -> bool (default all True)
- download_server_roles: [moderator, admin, god] (default)

Gate: require_server_download() = role in download_server_roles AND
has_permission(role, perms, 'download'); god bypasses both.
"""

import json

import pytest

from app.config import DEFAULT_DEVICE_DOWNLOAD_PRESET, DEFAULT_SERVER_DOWNLOAD_ROLES, load_settings
from app.routes.admin import can_server_download, has_permission

# ── Helpers (test_permissions.py idiom) ──────────────────────────────────


def _create_user(auth_client, username: str, role: str, password: str = 'pass1234') -> dict:
    resp = auth_client.post('/api/admin/access', json={
        'username': username, 'password': password, 'role': role,
    })
    assert resp.status_code == 200, resp.text
    users = auth_client.get('/api/admin/access').json()['users']
    return next(u for u in users if u['username'] == username)


def _login_as(auth_client, username: str, password: str = 'pass1234'):
    auth_client.post('/api/logout')
    resp = auth_client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True
    return auth_client


@pytest.fixture
def _restore_server_roles(auth_client):
    """Snapshot download_server_roles; restore after the test (shared temp settings)."""
    before = auth_client.get('/api/settings').json().get('download_server_roles')
    yield before
    auth_client.post('/api/logout')
    resp = auth_client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    assert resp.status_code == 200, resp.text
    auth_client.post('/api/settings', json={'download_server_roles': before})


# ── Settings keys: defaults ──────────────────────────────────────────────


def test_device_preset_defaults_all_on():
    assert DEFAULT_DEVICE_DOWNLOAD_PRESET == {
        'user': True, 'moderator': True, 'admin': True, 'god': True,
    }
    assert load_settings()['download_device_preset'] == DEFAULT_DEVICE_DOWNLOAD_PRESET


def test_server_roles_defaults():
    assert DEFAULT_SERVER_DOWNLOAD_ROLES == ['moderator', 'admin', 'god']
    assert load_settings()['download_server_roles'] == DEFAULT_SERVER_DOWNLOAD_ROLES


# ── Pure gate helper ─────────────────────────────────────────────────────


def test_can_server_download_matrix():
    assert can_server_download('god', None) is True
    assert can_server_download('god', json.dumps({'download': False})) is True
    assert can_server_download('admin', None) is True
    assert can_server_download('moderator', None) is True
    assert can_server_download('user', None) is False
    # Explicit per-user download:true does NOT grant server fetch (role list wins).
    assert can_server_download('user', json.dumps({'download': True})) is False
    # Explicit download:false blocks a listed role.
    assert can_server_download('moderator', json.dumps({'download': False})) is False
    # Unknown role falls back to user preset -> denied.
    assert can_server_download('stranger', None) is False


# ── HTTP: user denied, moderator/admin allowed ───────────────────────────


def test_user_server_fetch_403(user_client):
    resp = user_client.get('/api/content-mgmt/search/check-manga-dir?gid=1')
    assert resp.status_code == 403
    resp = user_client.post('/api/content-mgmt/search/download-async', json={})
    assert resp.status_code == 403
    resp = user_client.post('/api/content-mgmt/search/download-manga', json={})
    assert resp.status_code == 403


def test_moderator_server_fetch_allowed(auth_client):
    _create_user(auth_client, 'modw57', 'moderator')
    _login_as(auth_client, 'modw57')
    resp = auth_client.get('/api/content-mgmt/search/check-manga-dir?gid=1')
    assert resp.status_code == 200
    # Empty payload -> route reached, 400 validation (NOT 403).
    resp = auth_client.post('/api/content-mgmt/search/download-async', json={})
    assert resp.status_code == 400


def test_admin_server_fetch_allowed(auth_client):
    resp = auth_client.get('/api/content-mgmt/search/check-manga-dir?gid=1')
    assert resp.status_code == 200


def test_server_roles_flip_denies_moderator(auth_client, _restore_server_roles):
    resp = auth_client.post('/api/settings', json={'download_server_roles': ['admin', 'god']})
    assert resp.status_code == 200
    got = auth_client.get('/api/settings').json().get('download_server_roles')
    assert got == ['admin', 'god']
    _create_user(auth_client, 'modw57flip', 'moderator')
    _login_as(auth_client, 'modw57flip')
    resp = auth_client.get('/api/content-mgmt/search/check-manga-dir?gid=1')
    assert resp.status_code == 403


# ── D1: /api/media stays require_auth (viewing pipe open for user) ───────


def test_device_pipe_open_for_user(user_client):
    # No path -> 404 from the handler (auth gate passed, NOT 401/403).
    resp = user_client.get('/api/media')
    assert resp.status_code == 404


def test_device_pipe_anon_401(client):
    resp = client.get('/api/media')
    assert resp.status_code == 401


# ── Keys are admin-only on POST ──────────────────────────────────────────


def test_download_keys_admin_only(auth_client, user_client):
    before = auth_client.get('/api/settings').json().get('download_server_roles')
    resp = user_client.post('/api/settings', json={'download_server_roles': ['user']})
    assert resp.status_code == 200
    after = auth_client.get('/api/settings').json().get('download_server_roles')
    assert after == before
    assert has_permission('user', None, 'download') is False
