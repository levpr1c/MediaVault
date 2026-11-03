"""Zero users = open admin API only on a `personal` deployment.

`personal` is the local single-user install: before /setup there is no account,
so the synthetic admin gate stays (byte-for-byte the old behaviour). `public` is
network-reachable, so the same gate would hand every anonymous caller admin —
there /api/* must answer 401 while pages keep redirecting to /setup.
"""

import pytest
from starlette.requests import Request

import app.auth as auth_mod


@pytest.fixture
def zero_users(monkeypatch):
    """Force the 'users table is empty' branch of every auth helper."""

    async def _no_users() -> bool:
        return False

    monkeypatch.setattr(auth_mod, '_has_users_cached', False)
    monkeypatch.setattr(auth_mod, '_has_users', _no_users)
    monkeypatch.setattr(auth_mod, '_has_users_sync', lambda: False)


@pytest.fixture
def deployment(monkeypatch):
    """Pin the deployment mode the auth predicate reads."""

    def _set(mode: str) -> None:
        monkeypatch.setattr(auth_mod, 'load_settings', lambda: {'deployment': mode})

    return _set


def _request(path: str = '/api/test', session: dict | None = None) -> Request:
    scope = {
        'type': 'http',
        'method': 'GET',
        'path': path,
        'query_string': b'',
        'headers': [],
        'session': session or {},
    }
    return Request(scope)


# ── personal: unchanged open access ─────────────────────────────────────


def test_zero_users_personal_api_stays_open(client, zero_users, deployment):
    deployment('personal')
    resp = client.get('/api/gallery', params={'page': 1})
    assert resp.status_code == 200, f'personal deployment must keep open access, got {resp.status_code}'


def test_zero_users_missing_deployment_defaults_to_personal(client, zero_users, monkeypatch):
    """No `deployment` key at all → personal, exactly like load_settings() default."""
    monkeypatch.setattr(auth_mod, 'load_settings', lambda: {})
    assert client.get('/api/gallery', params={'page': 1}).status_code == 200


def test_zero_users_personal_sync_helpers_pass(zero_users, deployment):
    """Personal keeps the old sync behaviour, unchanged by this pass.

    `_auth_required` passes on the zero-user gate. `_admin_required` still reads
    the SESSION role (the synthetic admin only exists in the async Depends), so
    it returns 403 — pre-existing, deliberately not touched here.
    """
    deployment('personal')
    assert auth_mod._auth_required(_request()) is None
    err = auth_mod._admin_required(_request())
    assert err is not None and err.status_code == 403


# ── public: no synthetic admin ──────────────────────────────────────────


def test_zero_users_public_api_denied(client, zero_users, deployment):
    deployment('public')
    resp = client.get('/api/gallery', params={'page': 1})
    assert resp.status_code == 401, f'public deployment must not auto-auth, got {resp.status_code}'
    assert 'auth_required' in resp.text


def test_zero_users_public_settings_api_denied(client, zero_users, deployment):
    """`/api/settings` gates through the sync helper — same denial."""
    deployment('public')
    resp = client.get('/api/settings')
    assert resp.status_code == 401


def test_zero_users_public_sync_helpers_deny(zero_users, deployment):
    deployment('public')
    err = auth_mod._auth_required(_request())
    assert err is not None and err.status_code == 401
    err_admin = auth_mod._admin_required(_request())
    assert err_admin is not None and err_admin.status_code == 401


def test_zero_users_public_pages_still_redirect_to_setup(client, zero_users, deployment, monkeypatch):
    """Pages are unchanged: auth_redirect middleware still sends them to /setup."""
    deployment('public')
    for path in ('/', '/settings'):
        resp = client.get(path, follow_redirects=False)
        assert resp.status_code == 303, path
        assert resp.headers['location'] == '/setup', path
