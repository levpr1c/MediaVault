"""F-15 + F-33 remediation tests.

F-15 (LOW): admin user create/update password min length 4 → 8.
  - Validation applies ONLY when SETTING a new password (create/update user),
    NEVER at login — existing short-password users (e.g. fixture regular/pass123,
    inserted via direct SQL) must still log in.
F-33 (INFO): /api/admin/backends/status returns the real ApiRawBackend.is_available
  value instead of a hardwired no-op `true`.
"""

from app.config import load_settings, save_settings

# ── F-15: password min length 8 on admin create/update ──────────────────────


def test_admin_create_user_rejects_short_password(auth_client):
    """(F-15) create user with 7-char password → 400 invalid_input."""
    resp = auth_client.post('/api/admin/access', json={
        'username': 'f15_short', 'password': '1234567', 'role': 'user',
    })
    assert resp.status_code == 400
    assert resp.json() == {'error': 'invalid_input'}


def test_admin_create_user_accepts_8char_password(auth_client):
    """(F-15) create user with 8-char password → success + user exists."""
    resp = auth_client.post('/api/admin/access', json={
        'username': 'f15_ok', 'password': '12345678', 'role': 'user',
    })
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True}
    users = auth_client.get('/api/admin/access').json()['users']
    assert any(u['username'] == 'f15_ok' for u in users)


def test_admin_set_password_rejects_short(auth_client):
    """(F-15) set-password with 7-char → 400 password_too_short."""
    # create a user first (8-char password passes the create gate)
    auth_client.post('/api/admin/access', json={
        'username': 'f15_pw', 'password': '12345678', 'role': 'user',
    })
    users = auth_client.get('/api/admin/access').json()['users']
    uid = next(u['id'] for u in users if u['username'] == 'f15_pw')
    resp = auth_client.post(f'/api/admin/access/{uid}/password', json={
        'password': '1234567',
    })
    assert resp.status_code == 400
    assert resp.json() == {'error': 'password_too_short'}


def test_admin_set_password_accepts_8char(auth_client):
    """(F-15) set-password with 8-char → success."""
    auth_client.post('/api/admin/access', json={
        'username': 'f15_pw2', 'password': '12345678', 'role': 'user',
    })
    users = auth_client.get('/api/admin/access').json()['users']
    uid = next(u['id'] for u in users if u['username'] == 'f15_pw2')
    resp = auth_client.post(f'/api/admin/access/{uid}/password', json={
        'password': 'abcdefgh',
    })
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True}


def test_short_password_user_still_logs_in(user_client):
    """(F-15) existing short-password user (regular/pass123) still logs in.

    The user_client fixture inserts 'regular' via direct SQL (bypassing admin
    validation) and logs in with the 7-char 'pass123' — must stay green.
    """
    resp = user_client.get('/api/auth_status')
    assert resp.status_code == 200


# ── F-33: real backend availability ─────────────────────────────────────────


def _set_credentials(creds):
    s = load_settings()
    s['credentials'] = creds
    save_settings(s)


def test_backends_status_no_credentials_false(auth_client):
    """(F-33) no credentials configured → api_raw reports unavailable."""
    _set_credentials({})
    resp = auth_client.get('/api/admin/backends/status')
    assert resp.status_code == 200
    data = resp.json()
    # backward-compatible shape: {backend_name: bool}
    assert isinstance(data, dict)
    assert 'api_raw' in data
    assert data['api_raw'] is False


def test_backends_status_rule34_creds_true(auth_client):
    """(F-33) rule34 uid+key configured → api_raw reports available."""
    _set_credentials({'rule34': {'uid': 'u', 'key': 'k'}})
    resp = auth_client.get('/api/admin/backends/status')
    assert resp.status_code == 200
    data = resp.json()
    assert data['api_raw'] is True


def test_backends_status_danbooru_creds_true(auth_client):
    """(F-33) danbooru login+key configured → api_raw reports available."""
    _set_credentials({'danbooru': {'login': 'l', 'key': 'k'}})
    resp = auth_client.get('/api/admin/backends/status')
    assert resp.status_code == 200
    assert resp.json()['api_raw'] is True


def test_backends_status_partial_creds_false(auth_client):
    """(F-33) partial rule34 creds (uid only) → still unavailable."""
    _set_credentials({'rule34': {'uid': 'u'}})
    resp = auth_client.get('/api/admin/backends/status')
    assert resp.status_code == 200
    assert resp.json()['api_raw'] is False
