"""TOTP 2FA (Phase D) — полный цикл setup/enable/verify/disable/recovery.

Покрывает D2-D5:
  - POST /api/auth/2fa/setup → {secret, otpauth_url, qr_svg}, секрет генерируется
    при первом запросе и хранится на юзере как pending (totp_enabled=0).
  - POST /api/auth/2fa/enable {code} → проверка TOTP, включение, recovery-коды
    возвращаются ОДИН раз.
  - Двухшаговый логин (D3): /api/login с включённым 2FA → {ok, twofa:true},
    сессия НЕ открывается; verify/recovery завершают вход.
  - Троттлинг (D4): /api/login ≥5 неудач → 429; verify/recovery ≥10 попыток → lock.
  - Recovery-коды (D5): 10 шт., одноразовые, сжигаются.
  - Disable: валидный TOTP (шаг, которого юзер ещё не тратил) ИЛИ recovery-код.
  - Admin reset-2fa (эскап-хатч lockout): сбрасывает и позволяет логин без кода.

Использует выделенных пользователей (2fa_user / 2fa_admin), чтобы не задеть
общие фикстуры auth_client/user_client и не поломать остальной suite.
"""

import sqlite3
from datetime import UTC, datetime

import pyotp
import pytest
from werkzeug.security import generate_password_hash

import app.routes.auth as routes_auth
from app.services import totp_replay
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


def _clear_2fa_budget(user_id: int) -> None:
    """Сбросить durable-бюджет второго фактора для аккаунта.

    Бюджет живёт в `sessions` под id `attempts:2fa:<user_id>` (см.
    `app/session_server.py`), поэтому он, как и `users.totp_last_step`,
    переживает тесты общей БД — фикстура обязана его гасить явно.
    """
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute('DELETE FROM sessions WHERE id = ?', [f'attempts:2fa:{user_id}'])
        conn.commit()
    finally:
        conn.close()


def _set_totp(user_id: int, secret: str, enabled: bool = False, recovery: str | None = None) -> None:
    conn = sqlite3.connect(_test_db_path)
    try:
        # totp_last_step сбрасывается вместе с секретом: фикстуры переиспользуют
        # одни и те же строки users в общей БД, и шаг, потраченный в предыдущем
        # тесте, иначе отклонил бы код текущего (replay guard).
        conn.execute(
            'UPDATE users SET totp_secret = ?, totp_enabled = ?, recovery_codes = ?, '
            'totp_last_step = NULL WHERE id = ?',
            [secret, 1 if enabled else 0, recovery, user_id],
        )
        conn.commit()
    finally:
        conn.close()
    _clear_2fa_budget(user_id)


@pytest.fixture(autouse=True)
def _clean_throttle_state():
    """Общий 'testclient' IP и общая БД: без сброса бюджеты течут между тестами."""
    for book in (routes_auth.totp_failures, routes_auth.login_failures,
                 routes_auth.ip_login_failures):
        book.clear()
    yield
    for book in (routes_auth.totp_failures, routes_auth.login_failures,
                 routes_auth.ip_login_failures):
        book.clear()


def _get_user(user_id: int) -> tuple:
    conn = sqlite3.connect(_test_db_path)
    try:
        return conn.execute(
            'SELECT totp_secret, totp_enabled, recovery_codes FROM users WHERE id = ?',
            [user_id],
        ).fetchone()
    finally:
        conn.close()


@pytest.fixture
def twofa_user(client):
    """Выделенный юзер с включённым 2FA (секрет + recovery-коды уже на месте)."""
    uid = _insert_user('2fa_user', 'pass123')
    secret = pyotp.random_base32()
    codes = ['AAAA1111BBBB2222', 'CCCC3333DDDD4444']
    recovery_json = '["' + generate_password_hash(codes[0]) + '","' + generate_password_hash(codes[1]) + '"]'
    _set_totp(uid, secret, enabled=True, recovery=recovery_json)
    return {'id': uid, 'secret': secret, 'codes': codes}


@pytest.fixture
def twofa_admin(client):
    """Выделенный админ с включённым 2FA."""
    uid = _insert_user('2fa_admin', 'admin123', role='admin')
    secret = pyotp.random_base32()
    codes = ['EEEE5555FFFF6666']
    recovery_json = '["' + generate_password_hash(codes[0]) + '"]'
    _set_totp(uid, secret, enabled=True, recovery=recovery_json)
    return {'id': uid, 'secret': secret, 'codes': codes}


def _login(client, username: str, password: str):
    return client.post('/api/login', json={'username': username, 'password': password})


def _code_at(totp, step: int) -> str:
    """Код, который pyotp выдал бы на шаге `step` (тот же at(), что в verify)."""
    return totp.at(datetime.fromtimestamp(step * totp_replay.STEP_SECONDS, tz=UTC))


def _pin_step(monkeypatch, step: int) -> None:
    monkeypatch.setattr(totp_replay, 'current_step', lambda now=None: step)


# ── Setup / Enable ────────────────────────────────────────────────────────


def test_setup_returns_secret_and_qr(client):
    uid = _insert_user('2fa_setup_user', 'pass123')
    client.post('/api/login', json={'username': '2fa_setup_user', 'password': 'pass123'})
    resp = client.post('/api/auth/2fa/setup')
    assert resp.status_code == 200
    data = resp.json()
    assert data['secret']
    assert data['otpauth_url'].startswith('otpauth://totp/')
    assert '<svg' in data['qr_svg']
    # Секрет сохранён на юзере как pending (totp_enabled=0)
    row = _get_user(uid)
    assert row[0] == data['secret']
    assert row[1] == 0


def test_setup_is_not_reachable_by_get(client):
    """2FA setup WRITES (mints + persists a pending secret), so it may not be a GET.

    A cross-site top-level navigation (``<a>``/``<img>``) carries the session
    cookie on GET; when this handler was a GET, such a request rotated the
    user's TOTP secret and locked them out of their own codes. Method is now
    POST, so GET must not reach it at all — and the secret on the row must be
    the one the POST returned, not a fresh one a GET generated.
    """
    uid = _insert_user('2fa_setup_getguard', 'pass123')
    client.post('/api/login', json={'username': '2fa_setup_getguard', 'password': 'pass123'})
    secret = client.post('/api/auth/2fa/setup').json()['secret']
    assert client.get('/api/auth/2fa/setup').status_code == 405
    assert _get_user(uid)[0] == secret


def test_setup_is_stable_across_requests(client):
    _insert_user('2fa_setup_stable', 'pass123')
    client.post('/api/login', json={'username': '2fa_setup_stable', 'password': 'pass123'})
    first = client.post('/api/auth/2fa/setup').json()['secret']
    second = client.post('/api/auth/2fa/setup').json()['secret']
    assert first == second


def test_status_reports_disabled_then_enabled(client):
    _insert_user('2fa_status_user', 'pass123')
    client.post('/api/login', json={'username': '2fa_status_user', 'password': 'pass123'})
    assert client.get('/api/auth/2fa/status').json() == {'enabled': False}
    secret = client.post('/api/auth/2fa/setup').json()['secret']
    client.post('/api/auth/2fa/enable', json={'code': pyotp.TOTP(secret).now()})
    assert client.get('/api/auth/2fa/status').json() == {'enabled': True}


def test_status_requires_auth(client):
    resp = client.get('/api/auth/2fa/status')
    assert resp.status_code in (401, 403)


def test_enable_verifies_totp_and_returns_recovery_codes(client):
    uid = _insert_user('2fa_enable_user', 'pass123')
    client.post('/api/login', json={'username': '2fa_enable_user', 'password': 'pass123'})
    secret = client.post('/api/auth/2fa/setup').json()['secret']
    totp = pyotp.TOTP(secret)
    resp = client.post('/api/auth/2fa/enable', json={'code': totp.now()})
    assert resp.status_code == 200
    data = resp.json()
    assert data['ok'] is True
    assert len(data['recovery_codes']) == 10
    row = _get_user(uid)
    assert row[1] == 1  # totp_enabled
    assert row[2]  # recovery_codes сохранены


def test_enable_wrong_code_401(client):
    _insert_user('2fa_enable_wrong', 'pass123')
    client.post('/api/login', json={'username': '2fa_enable_wrong', 'password': 'pass123'})
    client.post('/api/auth/2fa/setup')
    resp = client.post('/api/auth/2fa/enable', json={'code': '000000'})
    assert resp.status_code == 401
    assert resp.json()['error'] == 'invalid_code'


def test_enable_requires_setup_first(client):
    _insert_user('2fa_enable_nosetup', 'pass123')
    client.post('/api/login', json={'username': '2fa_enable_nosetup', 'password': 'pass123'})
    resp = client.post('/api/auth/2fa/enable', json={'code': '123456'})
    assert resp.status_code == 400
    assert resp.json()['error'] == 'setup_required'


# ── Two-step login (D3) ───────────────────────────────────────────────────


def test_login_with_2fa_returns_twofa_flag_and_no_session(client, twofa_user):
    resp = _login(client, '2fa_user', 'pass123')
    assert resp.status_code == 200
    data = resp.json()
    assert data['ok'] is True
    assert data['twofa'] is True
    # Сессия НЕ открыта — auth_status не authenticated
    status = client.get('/api/auth_status').json()
    assert status['authenticated'] is False


def test_verify_completes_login(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    totp = pyotp.TOTP(twofa_user['secret'])
    resp = client.post('/api/auth/2fa/verify', json={'code': totp.now()})
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    status = client.get('/api/auth_status').json()
    assert status['authenticated'] is True
    assert status['username'] == '2fa_user'


def test_verify_wrong_code_401(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    resp = client.post('/api/auth/2fa/verify', json={'code': '000000'})
    assert resp.status_code == 401
    assert resp.json()['error'] == 'invalid_code'
    status = client.get('/api/auth_status').json()
    assert status['authenticated'] is False


def test_verify_without_pending_login_401(client):
    resp = client.post('/api/auth/2fa/verify', json={'code': '123456'})
    assert resp.status_code == 401
    assert resp.json()['error'] == 'no_pending_login'


def test_verify_10_attempts_locks(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    for _ in range(10):
        resp = client.post('/api/auth/2fa/verify', json={'code': '000000'})
        assert resp.status_code == 401
    # 11-я попытка → lock (429), pending сброшен
    resp = client.post('/api/auth/2fa/verify', json={'code': '000000'})
    assert resp.status_code == 429
    assert resp.json()['error'] == 'too_many_attempts'
    # После lock — повторный логин нужен
    resp = client.post('/api/auth/2fa/verify', json={'code': '000000'})
    assert resp.status_code == 401
    assert resp.json()['error'] == 'no_pending_login'


# ── Recovery codes (D5) ───────────────────────────────────────────────────


def test_recovery_login_burns_code(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    code = twofa_user['codes'][0]
    resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': code})
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    status = client.get('/api/auth_status').json()
    assert status['authenticated'] is True
    # Код сожжён — повторное использование не работает
    client.post('/api/logout')
    _login(client, '2fa_user', 'pass123')
    resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': code})
    assert resp.status_code == 401


def test_recovery_wrong_code_401(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': 'WRONGCODE123456'})
    assert resp.status_code == 401


def test_recovery_10_attempts_locks(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    for _ in range(10):
        resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': 'WRONGCODE123456'})
        assert resp.status_code == 401
    resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': 'WRONGCODE123456'})
    assert resp.status_code == 429


# ── Disable (D2) ──────────────────────────────────────────────────────────


def test_disable_with_totp(client, twofa_user, monkeypatch):
    secret = twofa_user['secret']
    totp = pyotp.TOTP(secret)
    _pin_step(monkeypatch, 3_000_000)
    _login(client, '2fa_user', 'pass123')
    assert client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(totp, 3_000_000)}
    ).status_code == 200
    # Шаг, потраченный на вход, disable больше не принимает (replay guard):
    # отключение требует СВЕЖЕГО кода, то есть следующего окна.
    _pin_step(monkeypatch, 3_000_001)
    resp = client.post('/api/auth/2fa/disable', json={'code': _code_at(totp, 3_000_001)})
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    row = _get_user(twofa_user['id'])
    assert row[1] == 0
    assert row[0] is None
    assert row[2] is None


def test_disable_with_wrong_code_401(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    client.post('/api/auth/2fa/verify', json={'code': pyotp.TOTP(twofa_user['secret']).now()})
    resp = client.post('/api/auth/2fa/disable', json={'code': '000000'})
    assert resp.status_code == 401


def test_disable_via_recovery_code(client, twofa_user):
    _login(client, '2fa_user', 'pass123')
    client.post('/api/auth/2fa/verify', json={'code': pyotp.TOTP(twofa_user['secret']).now()})
    resp = client.post('/api/auth/2fa/disable', json={'code': twofa_user['codes'][0]})
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    row = _get_user(twofa_user['id'])
    assert row[1] == 0


# ── Admin reset-2fa (эскап-хатч lockout) ─────────────────────────────────


def test_admin_reset_2fa_clears_and_allows_login_without_code(client, twofa_admin):
    # Логинимся как 2fa_admin (2FA включён) → twofa:true
    resp = _login(client, '2fa_admin', 'admin123')
    assert resp.json()['twofa'] is True
    # Админ-сброс (другой админ — auth_client admin/admin123)
    client.post('/api/logout')
    client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    resp = client.post(f"/api/admin/users/{twofa_admin['id']}/reset-2fa")
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    row = _get_user(twofa_admin['id'])
    assert row[1] == 0
    assert row[0] is None
    assert row[2] is None
    # Теперь логин без кода работает
    client.post('/api/logout')
    resp = _login(client, '2fa_admin', 'admin123')
    assert resp.status_code == 200
    assert resp.json()['ok'] is True
    assert 'twofa' not in resp.json()


def test_admin_reset_2fa_unknown_user_404(client):
    client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    resp = client.post('/api/admin/users/999999/reset-2fa')
    assert resp.status_code == 404


# ── Throttling (D4) ───────────────────────────────────────────────────────


def test_login_throttle_after_5_failures(client):
    _insert_user('2fa_throttle_user', 'pass123')
    for _ in range(5):
        resp = _login(client, '2fa_throttle_user', 'wrongpass')
        assert resp.status_code == 401
    resp = _login(client, '2fa_throttle_user', 'wrongpass')
    assert resp.status_code == 429
    assert resp.json()['error'] == 'too_many_attempts'


def test_login_throttle_resets_on_success(client):
    _insert_user('2fa_throttle_reset', 'pass123')
    for _ in range(4):
        _login(client, '2fa_throttle_reset', 'wrongpass')
    # Успешный вход сбрасывает счётчик
    resp = _login(client, '2fa_throttle_reset', 'pass123')
    assert resp.status_code == 200
    # Снова можно ошибаться: 5 неудач → 401, 6-я → 429
    for _ in range(5):
        resp = _login(client, '2fa_throttle_reset', 'wrongpass')
        assert resp.status_code == 401
    resp = _login(client, '2fa_throttle_reset', 'wrongpass')
    assert resp.status_code == 429


# ── Бюджет второго фактора — на АККАУНТ, не на сессию ────────────────────


def test_verify_budget_survives_a_new_challenge(client, twofa_user):
    """Перезапуск челленджа (новый логин паролем) НЕ выдаёт свежие 10 попыток.

    Сломанный вариант хранит счётчик в `data` pending-сессии: `_login` создаёт
    новую сессию, счётчик начинается с нуля, и валидный код проходит (200).
    """
    _login(client, '2fa_user', 'pass123')
    for _ in range(10):
        assert client.post('/api/auth/2fa/verify', json={'code': '000000'}).status_code == 401
    assert client.post('/api/auth/2fa/verify', json={'code': '000000'}).status_code == 429

    client.post('/api/logout')
    assert _login(client, '2fa_user', 'pass123').json()['twofa'] is True
    # Даже ВАЛИДНЫЙ код теперь 429 — бюджет принадлежит аккаунту.
    resp = client.post(
        '/api/auth/2fa/verify', json={'code': pyotp.TOTP(twofa_user['secret']).now()}
    )
    assert resp.status_code == 429, resp.text
    assert resp.json()['error'] == 'too_many_attempts'
    assert client.get('/api/auth_status').json()['authenticated'] is False


def test_recovery_uses_the_same_account_budget(client, twofa_user):
    """Recovery-код и TOTP делят один durable бюджет; новый челлендж его не сбрасывает."""
    _login(client, '2fa_user', 'pass123')
    for _ in range(10):
        resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': 'WRONGCODE123456'})
        assert resp.status_code == 401, resp.text

    client.post('/api/logout')
    assert _login(client, '2fa_user', 'pass123').json()['twofa'] is True
    resp = client.post('/api/auth/2fa/recovery', json={'recovery_code': twofa_user['codes'][0]})
    assert resp.status_code == 429, resp.text
    assert resp.json()['error'] == 'too_many_attempts'
    # Код не сожжён: вход не состоялся.
    assert client.get('/api/auth_status').json()['authenticated'] is False


def test_successful_second_factor_clears_the_account_budget(client, twofa_user):
    """Успешный второй фактор — явный сброс: следующий челлендж снова даёт 10 попыток."""
    totp = pyotp.TOTP(twofa_user['secret'])
    _login(client, '2fa_user', 'pass123')
    for _ in range(9):
        assert client.post('/api/auth/2fa/verify', json={'code': '000000'}).status_code == 401
    assert client.post('/api/auth/2fa/verify', json={'code': totp.now()}).status_code == 200

    client.post('/api/logout')
    assert _login(client, '2fa_user', 'pass123').json()['twofa'] is True
    # Бюджет обнулён: 10 промахов снова 401, 11-й — 429.
    # (Без сброса 10-я попытка была бы уже 429.)
    for i in range(10):
        resp = client.post('/api/auth/2fa/verify', json={'code': '000000'})
        assert resp.status_code == 401, (i, resp.text)
    assert client.post('/api/auth/2fa/verify', json={'code': '000000'}).status_code == 429
