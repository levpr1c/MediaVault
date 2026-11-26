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

import pytest
from starlette.testclient import TestClient
from werkzeug.security import generate_password_hash

import app.routes.auth as routes_auth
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


# ── F-5b: per-IP budget across DISTINCT usernames ────────────────────────
#
# `_throttle_key` = username|ip, поэтому перебор РАЗНЫХ имён с одного адреса
# получал свежие 5 попыток на каждое имя. Ниже — второй бюджет, на IP.


@pytest.fixture(autouse=True)
def _clean_login_throttles():
    """Сбросить оба in-memory бюджета до и после каждого теста файла.

    Общая БД и общий 'testclient' IP: без этого 30 неудач одного теста
    выглядели бы как чужие промахи для следующего.
    """
    routes_auth.login_failures.clear()
    routes_auth.ip_login_failures.clear()
    yield
    routes_auth.login_failures.clear()
    routes_auth.ip_login_failures.clear()


def test_login_ip_budget_covers_distinct_usernames(client):
    """30 разных имён с одного IP: 31-я попытка → 429, а не новый бюджет.

    Сломанный вариант (только `username|ip`) отдаёт на 31-й попытке 401:
    каждое имя — отдельный счётчик, и IP не видит всей картины.
    """
    for i in range(routes_auth.LOGIN_IP_MAX_FAILURES):
        resp = _login(client, f'audit_stuff_{i}', 'wrongpass')
        assert resp.status_code == 401, (i, resp.text)
    resp = _login(client, 'audit_stuff_last', 'wrongpass')
    assert resp.status_code == 429
    assert resp.json()['error'] == 'too_many_attempts'
    # 429 держится и для имени, которое до этого не пробовали.
    assert _login(client, 'audit_stuff_never_seen', 'wrongpass').status_code == 429


def test_login_ip_budget_blocks_even_a_correct_password(client, monkeypatch):
    """IP-бюджет проверяется ДО проверки пароля: вход тоже под замком."""
    monkeypatch.setattr(routes_auth, 'LOGIN_IP_MAX_FAILURES', 2)
    for i in range(2):
        _login(client, f'audit_ipblock_{i}', 'wrongpass')
    _insert_user('audit_ipblock_target', 'pass123')
    resp = _login(client, 'audit_ipblock_target', 'pass123')
    assert resp.status_code == 429


def test_login_ip_budget_does_not_reset_on_success(client, monkeypatch):
    """Успех НЕ обнуляет IP-бюджет — иначе владелец одного аккаунта снимал бы его сам."""
    monkeypatch.setattr(routes_auth, 'LOGIN_IP_MAX_FAILURES', 3)
    _insert_user('audit_ipreset_user', 'pass123')
    for i in range(2):
        _login(client, f'audit_ipreset_{i}', 'wrongpass')
    # Бюджет ещё не исчерпан: успех возможен и проходит.
    assert _login(client, 'audit_ipreset_user', 'pass123').status_code == 200
    client.post('/api/logout')
    # Бюджет не пополнился: следующий промах — 3-й — закрывает IP.
    assert _login(client, 'audit_ipreset_last', 'wrongpass').status_code == 401
    assert _login(client, 'audit_ipreset_user', 'pass123').status_code == 429


def test_per_account_budget_is_still_per_ip(app, client):
    """Чужие промахи с ДРУГОГО IP не запирают законного пользователя."""
    _insert_user('audit_nat_user', 'pass123')
    for _ in range(5):
        assert _login(client, 'audit_nat_user', 'wrongpass').status_code == 401
    assert _login(client, 'audit_nat_user', 'wrongpass').status_code == 429

    elsewhere = TestClient(app, client=('10.9.8.7', 43210))
    try:
        resp = _login(elsewhere, 'audit_nat_user', 'pass123')
        assert resp.status_code == 200, resp.text
    finally:
        elsewhere.close()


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
