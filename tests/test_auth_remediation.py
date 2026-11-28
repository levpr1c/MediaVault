"""Audit remediation (F-5/F-16/F-22): login rate-limit PoC, change_username uniqueness, open-access gate.

Покрывает:
  - F-5 (MEDIUM): /api/login троттлинг — 5 неверных паролей → 401, 6-я → 429
    (семантика D4 из test_auth_2fa.py; сброс счётчика при успешном входе).
  - F-16 (LOW): change_username без UNIQUE-проверки — дубликат имени давал 500
    (IntegrityError от UNIQUE-констрейнта) вместо 409. Теперь 409 + имя не меняется.
  - F-22 (INFO): zero-user open-access gate — синтетический admin до первого /setup.
    ⚠ С 2026-11-29 правило СУЖЕНО (см. блок «Bootstrap window» ниже): синтетический
    админ выдаётся не всем, а только доказанному установщику.

Блок «Bootstrap window и окно без пользователей» (2026-11-29, семь находок
codex-security по зоне auth) закрывает:
  1. синтетический admin больше не достаётся сетевому клиенту;
  2. отказ БД («пользователей нет») больше не выдаёт admin — состояние
     `unknown` и ответ 503;
  3. прокси на этой же машине больше не выглядит локальным клиентом;
  4. смена пароля обновляет токен своей сессии (старая cookie мертва);
  5. код подтверждения регистрации 2FA нельзя переиграть на входе;
  6. включение 2FA гасит чужие сессии;
  7. кросс-сайтовый POST /api/login отвергается; logout честно сообщает
     об отказе БД.
"""

import sqlite3

import pyotp
import pytest
from starlette.testclient import TestClient
from werkzeug.security import generate_password_hash

import app.routes.auth as routes_auth
from app.auth import _invalidate_users_cache
from app.csrf import CSRF_COOKIE, CSRF_HEADER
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


# ── Finding B: pending 2FA logins die with a password change ─────────────
#
# codex-security 2026-11-28 (MEDIUM): `invalidate_user_sessions` deleted only
# rows with `sessions.user_id = X`. A pending second-factor login stores the
# user id ONLY in `data.pending_2fa_user_id` and leaves the column NULL, so the
# pending row survived a password change/reset and could still complete the
# second factor after access was meant to be revoked.

PASSWORD = 'pass1234'  # 8 chars: /api/set_password's floor


def _set_totp(uid: int, secret: str) -> None:
    """Enable 2FA for `uid` and clear the replay step + durable budget."""
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute(
            'UPDATE users SET totp_secret = ?, totp_enabled = 1, recovery_codes = NULL, '
            'totp_last_step = NULL, password_hash = ? WHERE id = ?',
            [secret, generate_password_hash(PASSWORD), uid],
        )
        conn.execute('DELETE FROM sessions WHERE id = ?', [f'attempts:2fa:{uid}'])
        conn.commit()
    finally:
        conn.close()


def _session_state(uid: int) -> tuple[int, int]:
    """(pending-2FA rows for uid, durable 2FA budget row for uid)."""
    conn = sqlite3.connect(_test_db_path)
    try:
        pending = conn.execute(
            "SELECT COUNT(*) FROM sessions WHERE user_id IS NULL AND "
            "CAST(json_extract(data, '$.pending_2fa_user_id') AS INTEGER) = ?",
            [uid],
        ).fetchone()[0]
        budget = conn.execute(
            'SELECT COUNT(*) FROM sessions WHERE id = ?', [f'attempts:2fa:{uid}']
        ).fetchone()[0]
        return pending, budget
    finally:
        conn.close()


def _clear_sessions_of(uid: int) -> None:
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute(
            "DELETE FROM sessions WHERE user_id = ? OR "
            "(user_id IS NULL AND CAST(json_extract(data, '$.pending_2fa_user_id') AS INTEGER) = ?)",
            [uid, uid],
        )
        conn.execute('DELETE FROM sessions WHERE id = ?', [f'attempts:2fa:{uid}'])
        conn.commit()
    finally:
        conn.close()


def _csrf_client(app) -> TestClient:
    """A separate browser with the signed CSRF cookie + header (mutating /api/)."""
    c = TestClient(app)
    c.get('/api/auth_status')
    token = c.cookies.get(CSRF_COOKIE)
    if token:
        c.headers[CSRF_HEADER] = token
    return c


def test_pending_2fa_login_is_revoked_by_password_change(app):
    """Password change kills the pending 2FA row; the old cookie cannot finish.

    Two devices: A is fully logged in (A changes the password), B is parked at
    the second factor. Must hold:
      * B's pending row (user_id NULL, id only in `data`) is DELETED;
      * B's old cookie answers `no_pending_login`, i.e. the second factor
        cannot be completed with any code;
      * the durable replay budget `attempts:2fa:<uid>` SURVIVES — it is a
        separate NULL-user row with a scalar `data`, and clearing it would hand
        a fresh 10-try budget to the account on every password change;
      * a fresh login with the new password works (2FA itself not broken).

    Mutations: remove the pending-2FA clause from `invalidate_user_sessions` →
    `pending == 0` and the `no_pending_login` assertion both fail; add
    `OR id = 'attempts:2fa:<uid>'` (or match on any NULL-user row) → the
    `budget == 1` assertion fails.
    """
    uid = _insert_user('audit_pending_change', PASSWORD)
    _clear_sessions_of(uid)
    secret = pyotp.random_base32()
    _set_totp(uid, secret)

    device_a = _csrf_client(app)
    device_b = _csrf_client(app)
    try:
        # A: password step + valid TOTP → authenticated.
        assert _login(device_a, 'audit_pending_change', PASSWORD).json() == {'ok': True, 'twofa': True}
        resp = device_a.post('/api/auth/2fa/verify', json={'code': pyotp.TOTP(secret).now()})
        assert resp.status_code == 200, resp.text

        # B: password step, parked at the second factor; one wrong code so the
        # durable per-account budget row provably exists.
        assert _login(device_b, 'audit_pending_change', PASSWORD).json() == {'ok': True, 'twofa': True}
        assert device_b.post('/api/auth/2fa/verify', json={'code': '000000'}).status_code == 401
        assert _session_state(uid) == (1, 1), 'pending row + budget row before the change'

        # A changes the password (its own row must survive — keep_row_id).
        resp = device_a.post('/api/set_password', json={
            'current_password': PASSWORD, 'password': 'newpass123',
        })
        assert resp.status_code == 200, resp.text

        assert _session_state(uid) == (0, 1), 'pending row deleted, replay budget kept'
        # A stays logged in; B's pending session is gone, not merely code-less.
        assert device_a.get('/api/auth_status').json()['authenticated'] is True
        resp = device_b.post('/api/auth/2fa/verify', json={'code': pyotp.TOTP(secret).now()})
        assert resp.status_code == 401, resp.text
        assert resp.json()['error'] == 'no_pending_login'

        # The new password still starts a normal 2FA login (we did not break 2FA).
        assert _login(device_b, 'audit_pending_change', 'newpass123').json() == {'ok': True, 'twofa': True}
        assert _session_state(uid)[0] == 1
    finally:
        device_a.close()
        device_b.close()
        _clear_sessions_of(uid)


# ── Bootstrap window: окно нулевых пользователей (2026-11-29) ────────────
#
# Прежнее правило «ноль пользователей = открытый доступ» выдавало СИНТЕТИЧЕСКОГО
# АДМИНА каждому, кто дотянулся до API ещё не настроенного экземпляра. Теперь
# власть в этом окне есть только у доказанного установщика:
#
#   * предъявил токен установки (тот же, что у POST /setup), или
#   * пришёл по ПРЯМОМУ локальному соединению: сокет на loopback, НИ ОДНОГО
#     заголовка прокси и Host — loopback-литерал.
#
# Всё остальное получает 503 `setup_required`. Отказ БД — 503 `auth_unavailable`.

#: Эндпоинт под `Depends(require_auth)` — самый дешёвый способ потрогать гейт.
_GATED = '/api/credential_status'

#: Реальный loopback-пир (не 'testclient'): Granian/Uvicorn всегда пишут
#: настоящий адрес, и подделать его извне нельзя.
_LOOPBACK = ('127.0.0.1', 51234)
#: LAN-клиент (телефон владельца).
_LAN = ('192.168.0.50', 51234)


def _users_snapshot() -> list[tuple]:
    conn = sqlite3.connect(_test_db_path)
    try:
        return conn.execute(
            'SELECT username, password_hash, role, permissions, created_at FROM users'
        ).fetchall()
    finally:
        conn.close()


@pytest.fixture
def zero_users():
    """Ноль пользователей на время теста; общая БД восстанавливается.

    `/setup` и гейт нулевых пользователей работают только при пустой таблице
    `users`, а conftest seed-ит admin. DELETE + restore (без DROP TABLE —
    правило проекта). `_invalidate_users_cache()` обязателен: кэш живёт на
    уровне модуля.
    """
    rows = _users_snapshot()
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute('DELETE FROM users')
        conn.commit()
    finally:
        conn.close()
    _invalidate_users_cache()
    yield
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute('DELETE FROM users')
        conn.executemany(
            'INSERT INTO users (username, password_hash, role, permissions, created_at) '
            'VALUES (?, ?, ?, ?, ?)',
            rows,
        )
        conn.commit()
    finally:
        conn.close()
    _invalidate_users_cache()


def test_zero_user_window_needs_installer_proof(app, zero_users):
    """Сетевой клиент в окне нулевых пользователей получает 503, а не admin.

    Мутация: убрать проверку `_installer_proven` из `require_auth` — ответ
    станет 200 (синтетический admin), и утверждение упадёт.
    """
    remote = TestClient(app, base_url='http://192.168.0.50:5050', client=_LAN)
    try:
        resp = remote.get(_GATED)
        assert resp.status_code == 503, resp.text
        assert resp.json() == {'error': 'setup_required'}
    finally:
        remote.close()


def test_zero_user_window_opens_for_the_installer_with_the_token(app, zero_users):
    """Токен установки — рабочий канал: с ним окно остаётся рабочим.

    Негативный контроль к предыдущему тесту: 503 — из-за отсутствия ТОКЕНА,
    а не из-за самого окна.
    """
    from app.services import setup_ops

    token = setup_ops.ensure_setup_token()
    remote = TestClient(app, base_url='http://192.168.0.50:5050', client=_LAN)
    try:
        resp = remote.get(_GATED, headers={'X-Setup-Token': token})
        assert resp.status_code == 200, resp.text
    finally:
        remote.close()


def test_loopback_peer_with_proxy_header_is_not_the_installer(app, zero_users):
    """Прокси на этой машине больше не выглядит «локальным клиентом».

    Мутация: убрать проверку заголовков прокси из `client_is_direct_local` —
    ответ снова 200.
    """
    proxied = TestClient(app, base_url='http://127.0.0.1:5050', client=_LOOPBACK)
    try:
        # Чистый loopback — прямая связь, установщик.
        assert proxied.get(_GATED).status_code == 200
        # Тот же сокет, но с признаками прокси: локальность пира ничего не значит.
        for header in ('X-Forwarded-For', 'X-Real-IP', 'Forwarded', 'X-Forwarded-Host'):
            resp = proxied.get(_GATED, headers={header: '203.0.113.7'})
            assert resp.status_code == 503, (header, resp.text)
            assert resp.json() == {'error': 'setup_required'}
    finally:
        proxied.close()


def test_loopback_peer_with_a_public_host_is_not_the_installer(app, zero_users):
    """Host — не loopback-литерал → клиент извне, даже если сокет локальный.

    Мутация: убрать проверку Host из `client_is_direct_local` — ответ 200.
    """
    via_proxy = TestClient(app, base_url='http://mediavault.lan:5050', client=_LOOPBACK)
    try:
        resp = via_proxy.get(_GATED)
        assert resp.status_code == 503, resp.text
        assert resp.json() == {'error': 'setup_required'}
    finally:
        via_proxy.close()


def test_db_failure_is_not_zero_users(app, zero_users, monkeypatch):
    """Отказ БД = «не знаю», а не «пользователей нет» → 503, никогда admin.

    Мутация: вернуть `except: return False` (bool-контракт) — состояние
    станет 'absent', клиент с токеном получил бы admin вместо 503.
    """
    import app.database as database

    class _Boom:
        async def __aenter__(self):
            raise RuntimeError('database is gone')

        async def __aexit__(self, *exc):
            return False

    monkeypatch.setattr(database, 'get_async_session', lambda: _Boom())

    resp = TestClient(app, base_url='http://192.168.0.50:5050', client=_LAN).get(_GATED)
    assert resp.status_code == 503, resp.text
    assert resp.json() == {'error': 'auth_unavailable'}


# ── Смена пароля обновляет токен своей сессии ─────────────────────────────


def test_password_change_rotates_the_session_token(app, client):
    """После смены пароля старая cookie мертва.

    Мутация: убрать `request.session.rotate()` из `api_set_password` — старая
    строка сессии переживёт смену, и replay старой cookie снова аутентифицирует.
    """
    uid = _insert_user('audit_rotate_user', 'pass1234')
    _clear_sessions_of(uid)
    assert _login(client, 'audit_rotate_user', 'pass1234').status_code == 200
    old_cookie = client.cookies.get('session')
    assert old_cookie

    resp = client.post('/api/set_password', json={
        'current_password': 'pass1234', 'password': 'newpass123',
    })
    assert resp.status_code == 200, resp.text
    new_cookie = client.cookies.get('session')
    assert new_cookie and new_cookie != old_cookie, 'the session token must be rotated'

    replay = TestClient(app)
    try:
        replay.cookies.set('session', old_cookie)
        assert replay.get('/api/auth_status').json()['authenticated'] is False
    finally:
        replay.close()
    # Новая cookie работает: пользователь не вылетел из своей вкладки.
    assert client.get('/api/auth_status').json()['authenticated'] is True


# ── 2FA: код регистрации не переигрывается, чужие сессии гаснут ─────────


def _set_totp_secret(uid: int, secret: str) -> None:
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute('UPDATE users SET totp_secret = ? WHERE id = ?', [secret, uid])
        conn.commit()
    finally:
        conn.close()


def test_2fa_enrolment_code_cannot_be_replayed_at_login(app):
    """Код, которым подтвердили регистрацию, не вход.

    Мутация: вернуть `totp_last_step = NULL` (или убрать `CLAIM_TOTP_STEP_SQL`)
    в `api_2fa_enable` — тот же код примет вход.
    """
    uid = _insert_user('audit_totp_replay', 'pass1234')
    _clear_sessions_of(uid)
    secret = pyotp.random_base32()
    _set_totp_secret(uid, secret)

    enrol = _csrf_client(app)
    other = _csrf_client(app)
    try:
        assert _login(enrol, 'audit_totp_replay', 'pass1234').status_code == 200
        code = pyotp.TOTP(secret).now()
        resp = enrol.post('/api/auth/2fa/enable', json={'code': code})
        assert resp.status_code == 200, resp.text

        # Тот же код на входе — отказ.
        assert _login(other, 'audit_totp_replay', 'pass1234').json() == {'ok': True, 'twofa': True}
        resp = other.post('/api/auth/2fa/verify', json={'code': code})
        assert resp.status_code == 401, resp.text
        assert resp.json()['error'] == 'invalid_code'
    finally:
        enrol.close()
        other.close()
        _clear_sessions_of(uid)


def test_2fa_enable_revokes_other_sessions(app):
    """Включение 2FA гасит ЧУЖИЕ сессии; текущая (доказавшая пароль и код) — нет.

    Мутация: убрать `invalidate_user_sessions(...)` из `api_2fa_enable` —
    вторая сессия останется живой.
    """
    uid = _insert_user('audit_2fa_revoke', 'pass1234')
    _clear_sessions_of(uid)
    secret = pyotp.random_base32()
    _set_totp_secret(uid, secret)

    a = _csrf_client(app)
    b = _csrf_client(app)
    try:
        assert _login(a, 'audit_2fa_revoke', 'pass1234').status_code == 200
        assert _login(b, 'audit_2fa_revoke', 'pass1234').status_code == 200
        assert b.get('/api/auth_status').json()['authenticated'] is True

        resp = a.post('/api/auth/2fa/enable', json={'code': pyotp.TOTP(secret).now()})
        assert resp.status_code == 200, resp.text

        assert b.get('/api/auth_status').json()['authenticated'] is False
        assert a.get('/api/auth_status').json()['authenticated'] is True
    finally:
        a.close()
        b.close()
        _clear_sessions_of(uid)


# ── Login CSRF и честный logout ─────────────────────────────────────────


def test_cross_site_login_post_is_refused(app, client):
    """Кросс-сайтовый POST /api/login отвергается ДО разбора учётных данных.

    Мутация: убрать ветку `SAME_ORIGIN_PATHS` из `CsrfMiddleware.__call__` —
    чужая страница сможет залогинить жертву (login CSRF / session substitution).
    """
    resp = client.post(
        '/api/login',
        json={'username': 'admin', 'password': 'admin123'},
        headers={'Origin': 'https://evil.example', 'Sec-Fetch-Site': 'cross-site'},
    )
    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'csrf_failed'}
    # Сессия не выдана.
    assert client.get('/api/auth_status').json()['authenticated'] is False


def test_headerless_login_still_works(app, client):
    """Негативный контроль: curl/скрипт (без Origin и Sec-Fetch-Site) — можно.

    Иначе новое правило сломало бы API-клиентов и весь тестовый сьют.
    """
    resp = client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True


def test_logout_reports_a_failed_session_delete(app, client, monkeypatch):
    """Logout честен: отказ БД = 500, а не «вышли».

    Мутация: снова отдать `{'ok': True}` при исключении (или проглотить его) —
    тест упадёт, и клиент продолжил бы считать токен мёртвым.

    Cookie при этом гасится, но строка сессии ЖИВА: «токен мёртв» мы не
    обещаем.
    """
    import app.session_server as session_server

    uid = _insert_user('audit_logout_fail', 'pass1234')
    _clear_sessions_of(uid)
    assert _login(client, 'audit_logout_fail', 'pass1234').status_code == 200
    cookie = client.cookies.get('session')
    assert cookie

    async def _boom(row_id: str) -> None:
        raise RuntimeError('database is down')

    monkeypatch.setattr(session_server, '_delete_row', _boom)

    resp = client.post('/api/logout')
    assert resp.status_code == 500, resp.text
    assert resp.json() == {'error': 'logout_failed'}
    # Cookie погашена — но строка жива, и старый токен продолжает работать.
    assert not client.cookies.get('session')
    replay = TestClient(app)
    try:
        replay.cookies.set('session', cookie)
        assert replay.get('/api/auth_status').json()['authenticated'] is True
    finally:
        replay.close()
    _clear_sessions_of(uid)
