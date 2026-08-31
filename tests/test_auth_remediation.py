"""Audit remediation (F-5/F-16/F-22): login rate-limit PoC, change_username uniqueness, open-access gate.

Покрывает:
  - F-5 (MEDIUM): /api/login троттлинг — 5 неверных паролей → 401, 6-я → 429
    (семантика D4 из test_auth_2fa.py; сброс счётчика при успешном входе).
  - F-16 (LOW): change_username без UNIQUE-проверки — дубликат имени давал 500
    (IntegrityError от UNIQUE-констрейнта) вместо 409. Теперь 409 + имя не меняется.
  - F-22 (INFO): zero-user open-access gate — синтетический admin до первого /setup.
    Комментарий в коде, поведение НЕ меняется: без юзеров require_auth авто-авторизует.
"""

import sqlite3

from werkzeug.security import generate_password_hash

from tests.conftest import _test_db_path


def _insert_user(username: str, password: str, role: str = 'user') -> int:
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), role],
        )
        conn.commit()
        row = conn.execute('SELECT id FROM users WHERE username = ?', [username]).fetchone()
        return row[0]
    finally:
        conn.close()


def _login(client, username: str, password: str):
    return client.post('/api/login', json={'username': username, 'password': password})


# ── F-5: login rate-limit PoC ────────────────────────────────────────────


def test_login_throttle_burst_returns_429(client):
    """F-5 PoC: burst неверных паролей → 5×401, затем 429 (D4-семантика)."""
    _insert_user('audit_throttle_burst', 'pass123')
    for _ in range(5):
        resp = _login(client, 'audit_throttle_burst', 'wrongpass')
        assert resp.status_code == 401
    # 6-я и 7-я попытки — троттлинг держится (не одноразовый 429)
    for _ in range(2):
        resp = _login(client, 'audit_throttle_burst', 'wrongpass')
        assert resp.status_code == 429
        assert resp.json()['error'] == 'too_many_attempts'


def test_login_throttle_resets_on_success(client):
    """F-5: успешный вход сбрасывает счётчик — снова 5×401, 6-я → 429."""
    _insert_user('audit_throttle_reset', 'pass123')
    for _ in range(4):
        _login(client, 'audit_throttle_reset', 'wrongpass')
    resp = _login(client, 'audit_throttle_reset', 'pass123')
    assert resp.status_code == 200
    for _ in range(5):
        resp = _login(client, 'audit_throttle_reset', 'wrongpass')
        assert resp.status_code == 401
    resp = _login(client, 'audit_throttle_reset', 'wrongpass')
    assert resp.status_code == 429


# ── F-16: change_username uniqueness ─────────────────────────────────────


def test_change_username_duplicate_409(client):
    """F-16: смена имени на СУЩЕСТВУЮЩЕЕ → 409 (не 500), имя не меняется."""
    _insert_user('audit_dup_target', 'pass123')
    _insert_user('audit_dup_src', 'pass123')
    _login(client, 'audit_dup_src', 'pass123')
    resp = client.post(
        '/api/account/change_username',
        json={'username': 'audit_dup_target', 'password': 'pass123'},
    )
    assert resp.status_code == 409
    assert resp.json()['error'] == 'username_taken'
    status = client.get('/api/auth_status').json()
    assert status['username'] == 'audit_dup_src'


def test_change_username_case_insensitive_duplicate_409(client):
    """F-16: 'AUDIT_CASE_TARGET' коллизирует с 'audit_case_target' (login lowercases) → 409."""
    _insert_user('audit_case_target', 'pass123')
    _insert_user('audit_case_src', 'pass123')
    _login(client, 'audit_case_src', 'pass123')
    resp = client.post(
        '/api/account/change_username',
        json={'username': 'AUDIT_CASE_TARGET', 'password': 'pass123'},
    )
    assert resp.status_code == 409
    assert resp.json()['error'] == 'username_taken'


def test_change_username_fresh_200(client):
    """F-16: смена имени на свободное → 200, сессия и DB обновлены."""
    _insert_user('audit_fresh_src', 'pass123')
    _login(client, 'audit_fresh_src', 'pass123')
    resp = client.post(
        '/api/account/change_username',
        json={'username': 'audit_fresh_renamed', 'password': 'pass123'},
    )
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    status = client.get('/api/auth_status').json()
    assert status['username'] == 'audit_fresh_renamed'


# ── F-22: zero-user open-access gate (comment-only, behavior unchanged) ──


def test_zero_user_gate_auto_auths(client, monkeypatch):
    """F-22: без юзеров require_auth авто-авторизует как admin (gate не сломан)."""
    import app.auth as auth_module
    import app.routes.auth as routes_auth

    async def _fake_has_users():
        return False

    def _fake_has_users_sync():
        return False

    monkeypatch.setattr(auth_module, '_has_users', _fake_has_users)
    monkeypatch.setattr(routes_auth, '_has_users_sync', _fake_has_users_sync)

    resp = client.get('/api/auth_status')
    assert resp.status_code == 200
    assert resp.json() == {'authenticated': True, 'password_set': False}
