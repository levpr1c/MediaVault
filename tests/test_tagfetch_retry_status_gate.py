"""Finding (coverage sweep, LOW): the retry status leaked another user's media path.

The scan said: «The retry status exposes another user's active media path to any
authenticated account.»

Every retry job carries `current` — the media-relative path it is working on —
and `GET /api/tagfetch/retry/status` returned the whole ring to any session
(`Depends(require_auth)`). The route that STARTS such a job is `require_admin`.

Fixed by gating the status read with the SAME permission as the launch, not by
adding an owner field to the job record: only an admin can open the window
(`POST /api/tagfetch/retry`), the only reader is the admin-facing job dock, and
the polling composable treats a non-OK answer as "no answer" (`useUntagged.ts`
`pollOnce`), so a non-admin's dock simply stays idle instead of erroring.

Pinned here: a session with the `user` role gets 403 and no path text; an admin
still gets the ring; an anonymous caller gets 401.
"""

import sqlite3

import pytest
from werkzeug.security import generate_password_hash

from app.config import _DB_PATH
from app.tasks.tagfetch_retry import register_retry_job, retry_jobs

_ENDPOINT = '/api/tagfetch/retry/status'
_SECRET_PATH = 'Downloads/Private/very-secret-image.png'


def _create_user(client, username: str, role: str, perms: dict[str, bool] | list[str]) -> None:
    resp = client.post('/api/admin/access', json={
        'username': username, 'password': 'pass1234', 'role': role,
    })
    # Idempotent: a parametrised test creates the same account on purpose, and
    # the temp DB outlives one test function.
    assert resp.status_code in (200, 400), resp.text
    users = client.get('/api/admin/access').json()['users']
    user = next(u for u in users if u['username'] == username)
    resp = client.post(f"/api/admin/access/{user['id']}/role", json={
        'role': role, 'permissions': perms,
    })
    assert resp.status_code == 200, resp.text


def _login_as(client, username: str, password: str = 'pass1234') -> None:
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True


@pytest.fixture
def running_job():
    """One queued job whose `current` path is the thing that must not leak."""
    before = dict(retry_jobs)
    retry_jobs.clear()
    job = register_retry_job('zz_owner_probe', 1, scope='paths')
    job['current'] = _SECRET_PATH
    try:
        yield job
    finally:
        retry_jobs.clear()
        retry_jobs.update(before)


def test_a_stranger_cannot_read_a_retry_job(auth_client, running_job):
    _create_user(auth_client, 'tfr_stranger', 'user', {'view': True, 'search': True})
    _login_as(auth_client, 'tfr_stranger')

    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 403, resp.text
    assert _SECRET_PATH not in resp.text, 'the active path must not reach a non-admin'


def test_an_admin_can_read_the_retry_ring(auth_client, running_job):
    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body['active'] is not None
    assert body['active']['current'] == _SECRET_PATH


def test_an_anonymous_caller_gets_401(client):
    resp = client.get(_ENDPOINT)
    assert resp.status_code == 401


def test_god_can_read_the_retry_ring(auth_client, running_job):
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            ['tfr_god', generate_password_hash('godpass123'), 'god'],
        )
        conn.commit()
    finally:
        conn.close()
    _login_as(auth_client, 'tfr_god', 'godpass123')

    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 200, resp.text
