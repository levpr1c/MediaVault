"""Server-side sessions (pass 1c-1): opaque cookie token + `sessions` row.

Pins the transport swap away from the signed client-side cookie:
  1. login puts an opaque 43-char token in `session=` (no JSON, no signature
     separator) and creates exactly one row keyed by the token's SHA-256;
  2. the ROW is what a freshly created app object reads, so a restart does not
     log anybody out (nothing about the session is in the cookie but the token);
  3. logout deletes the row and expires the cookie;
  4. an expired row is treated as anonymous and swept on the next request;
  5. completing 2FA rotates the session id and kills the previous row
     (session fixation);
  6. an anonymous request writes nothing.

The DB under test is the shared temp DB from conftest; the live DB is never
touched. Reads go through raw sqlite3 against the engine's own file, so the
assertions see exactly what the app persisted.
"""

import hashlib
import sqlite3
import string
from datetime import UTC, datetime

import pyotp
from fastapi.testclient import TestClient
from werkzeug.security import generate_password_hash

import app.state as _app_state
from app import create_app
from app.auth import _invalidate_users_cache
from app.services import totp_replay

_LOGIN = {'username': 'admin', 'password': 'admin123'}
_STEP = totp_replay.STEP_SECONDS


def _db_path() -> str:
    from app.database import async_engine

    return async_engine.url.database


def _query(sql: str, params: tuple = ()) -> list[tuple]:
    conn = sqlite3.connect(_db_path())
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def _execute(sql: str, params: tuple = ()) -> None:
    conn = sqlite3.connect(_db_path())
    try:
        conn.execute(sql, params)
        conn.commit()
    finally:
        conn.close()


def _row_id(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def _row_for(token: str) -> tuple | None:
    rows = _query(
        'SELECT id, user_id, data, created_at, last_seen, expires_at '
        'FROM sessions WHERE id = ?',
        (_row_id(token),),
    )
    return rows[0] if rows else None


def _add_user(username: str, password: str) -> None:
    conn = sqlite3.connect(_db_path())
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'user'],
        )
        conn.commit()
    finally:
        conn.close()
    _invalidate_users_cache()


# ── 1. Login: opaque token + row ────────────────────────────────────────


def test_login_sets_opaque_token_and_creates_row(client):
    resp = client.post('/api/login', json=_LOGIN)
    assert resp.status_code == 200
    assert resp.json().get('ok') is True

    token = client.cookies.get('session')
    assert token, 'login must set the session cookie'
    assert len(token) == 43, f'token_urlsafe(32) is 43 chars, got {len(token)}: {token!r}'
    assert set(token) <= set(string.ascii_letters + string.digits + '-_')
    # Nothing of the old signed-cookie payload survives: no JSON, no signature dot.
    assert 'authenticated' not in token
    assert '.' not in token

    row = _row_for(token)
    assert row is not None, 'the token must map to a sessions row (by its SHA-256)'
    assert row[0] == _row_id(token)
    assert row[1] is not None, 'user_id is denormalised into the row'
    assert '"authenticated"' in row[2] and 'admin' in row[2]

    # The raw token is never stored — only its digest.
    assert _query('SELECT COUNT(*) FROM sessions WHERE id = ?', (token,))[0][0] == 0


def test_login_cookie_flags(client):
    resp = client.post('/api/login', json=_LOGIN)
    cookie = resp.headers.get('set-cookie', '').lower()
    assert 'session=' in cookie
    assert 'httponly' in cookie, 'the token must not be readable from JS'
    assert 'samesite=lax' in cookie
    assert 'path=/' in cookie
    assert 'max-age=86400' in cookie


# ── 2. Survives a new app object ────────────────────────────────────────


def test_session_survives_new_app_object(client, app):
    assert client.post('/api/login', json=_LOGIN).status_code == 200
    token = client.cookies.get('session')
    assert _row_for(token) is not None

    original_settings = _app_state.settings
    try:
        fresh = create_app(settings=dict(app.state.settings))
        other = TestClient(fresh)
        try:
            status = other.get('/api/auth_status', cookies={'session': token}).json()
        finally:
            other.close()
    finally:
        _app_state.settings = original_settings

    assert status['authenticated'] is True
    assert status['username'] == 'admin'
    # Same single row: the restart reused the session instead of minting one.
    assert _query('SELECT COUNT(*) FROM sessions WHERE id = ?', (_row_id(token),))[0][0] == 1


# ── 3. Logout ───────────────────────────────────────────────────────────


def test_logout_deletes_row_and_expires_cookie(auth_client):
    token = auth_client.cookies.get('session')
    assert token and _row_for(token) is not None

    resp = auth_client.post('/api/logout')
    assert resp.status_code == 200
    assert _row_for(token) is None, 'logout must delete the server-side row'
    assert 'max-age=0' in resp.headers.get('set-cookie', '').lower()
    assert auth_client.get('/api/auth_status').json()['authenticated'] is False


# ── 4. Expiry ───────────────────────────────────────────────────────────


def test_expired_row_is_anonymous_and_swept(client):
    assert client.post('/api/login', json=_LOGIN).status_code == 200
    token = client.cookies.get('session')
    rid = _row_id(token)

    _execute(
        'UPDATE sessions SET expires_at = ? WHERE id = ?',
        ('2000-01-01T00:00:00+00:00', rid),
    )

    assert client.get('/api/auth_status').json()['authenticated'] is False
    assert _query('SELECT id FROM sessions WHERE id = ?', (rid,)) == [], (
        'an expired row must be deleted when it is encountered'
    )


def test_anonymous_request_writes_nothing(client):
    before = _query('SELECT COUNT(*) FROM sessions')[0][0]
    resp = client.get('/api/auth_status')
    assert resp.json()['authenticated'] is False
    assert _query('SELECT COUNT(*) FROM sessions')[0][0] == before


# ── 5. Id rotation on 2FA completion ────────────────────────────────────


def _code_at(totp, step: int) -> str:
    return totp.at(datetime.fromtimestamp(step * _STEP, tz=UTC))


def _pin_step(monkeypatch, step: int) -> None:
    monkeypatch.setattr(totp_replay, 'current_step', lambda now=None: step)


def test_2fa_completion_rotates_session_id(client, monkeypatch):
    _add_user('rotuser', 'rotpass123')
    creds = {'username': 'rotuser', 'password': 'rotpass123'}

    assert client.post('/api/login', json=creds).json().get('ok') is True
    secret = client.post('/api/auth/2fa/setup').json()['secret']
    totp = pyotp.TOTP(secret)
    # Enrolment CLAIMS its step, so the completion code must come from a LATER
    # step or the login is a replay of the code that was just shown on screen.
    _pin_step(monkeypatch, 3_000_000)
    enable = client.post('/api/auth/2fa/enable', json={'code': _code_at(totp, 3_000_000)})
    assert enable.status_code == 200, enable.text
    client.post('/api/logout')

    # Password accepted → pending-2FA session (user_id still NULL in the row).
    assert client.post('/api/login', json=creds).json().get('twofa') is True
    pending = client.cookies.get('session')
    assert _row_for(pending) is not None

    _pin_step(monkeypatch, 3_000_001)
    verify = client.post('/api/auth/2fa/verify', json={'code': _code_at(totp, 3_000_001)})
    assert verify.status_code == 200, verify.text

    final = client.cookies.get('session')
    assert final != pending, 'completing 2FA must issue a new session id'
    assert len(final) == 43
    assert _row_for(pending) is None, 'the pre-authentication row must be gone'
    assert _row_for(final) is not None
    assert client.get('/api/auth_status').json()['authenticated'] is True


# ── 6. The dict-alike itself ────────────────────────────────────────────


def test_server_session_is_a_dict_that_tracks_mutations():
    from app.session_server import ServerSession

    session = ServerSession({'authenticated': True, 'user_id': 7})
    assert isinstance(session, dict)
    assert not session.dirty

    # Reads must never dirty the session (a request that only reads stays read-only).
    assert session.get('user_id') == 7
    assert session['authenticated'] is True
    assert list(session.keys()) == ['authenticated', 'user_id']
    assert not session.dirty

    session['role'] = 'admin'
    assert session.dirty
    session.dirty = False
    assert session.pop('role') == 'admin'
    assert session.dirty
    session.dirty = False
    assert session.get('missing', 'fallback') == 'fallback'
    assert not session.dirty

    session.clear()
    assert session == {}
    assert session.dirty
    assert session.rotation_requested(), 'clear() (logout) must also rotate the id'
