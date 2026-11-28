"""Самопользовательские auth-мутации: чужие сессии при смене пароля, пол пароля, 2FA disable.

Три дыры одного файла (`routes/auth.py`), каждая проверяется на общей temp-БД:

* смена СВОЕГО пароля не гасила сессии: украденная cookie продолжала работать
  до конца TTL (сутки), хотя пароль уже сменили. Теперь строки цели удаляются,
  а своя сессия получает НОВЫЙ токен (`request.session.rotate()`): текущая
  вкладка остаётся залогиненной, но копия её прежней cookie мертва —
  `invalidate_user_sessions(keep_row_id=...)` + ротация;
* `POST /api/auth/2fa/disable` принимал код, которым только что вошли (replay),
  и не считал неудачи. Теперь шаг занимает тот же `CLAIM_TOTP_STEP_SQL`, что у
  входа, а после `VERIFY_MAX_ATTEMPTS` отказов эндпоинт отвечает 429;
* пол пароля был 4, тогда как `/setup` (routes/misc.py) и админский сброс
  (routes/admin.py) требуют 8.

Вторая сессия — второй `TestClient(app)`, как в
`test_admin_session_invalidation.py`: кука одна, поэтому «чужая вкладка» — это
второй логин, а не второй заголовок. Часы TOTP подменяются через
`totp_replay.current_step` (см. `test_auth_totp_replay.py`): иначе шаг мог бы
смениться между входом и disable.
"""

import hashlib
import sqlite3
from datetime import UTC, datetime

import pyotp
from fastapi.testclient import TestClient
from werkzeug.security import generate_password_hash

from app.routes.auth import VERIFY_MAX_ATTEMPTS
from app.services import totp_replay
from tests.conftest import _test_db_path

STEP = totp_replay.STEP_SECONDS


# ── Хелперы (стиль test_auth_2fa.py / test_auth_totp_replay.py) ───────────


def _query(sql: str, params: tuple = ()) -> list[tuple]:
    conn = sqlite3.connect(_test_db_path)
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def _insert_user(
    username: str,
    password: str,
    *,
    totp_secret: str | None = None,
    recovery: str | None = None,
) -> int:
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'user'],
        )
        if totp_secret is not None:
            # Секрет + сброс шага: строка `users` переживает тесты общей БД.
            conn.execute(
                'UPDATE users SET totp_secret = ?, totp_enabled = 1, recovery_codes = ?, '
                'totp_last_step = NULL WHERE username = ?',
                [totp_secret, recovery, username],
            )
        conn.commit()
        return conn.execute('SELECT id FROM users WHERE username = ?', [username]).fetchone()[0]
    finally:
        conn.close()


def _row_id(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def _session_ids(user_id: int) -> list[str]:
    return [r[0] for r in _query('SELECT id FROM sessions WHERE user_id = ?', (user_id,))]


def _login(client, username: str, password: str):
    return client.post('/api/login', json={'username': username, 'password': password})


def _code_at(totp, step: int) -> str:
    return totp.at(datetime.fromtimestamp(step * STEP, tz=UTC))


def _pin_step(monkeypatch, step: int) -> None:
    monkeypatch.setattr(totp_replay, 'current_step', lambda now=None: step)


def _totp_row(username: str) -> tuple:
    return _query(
        'SELECT totp_enabled, totp_secret FROM users WHERE username = ?', (username,)
    )[0]


# ── A: смена пароля гасит чужие сессии, свою оставляет ────────────────────


def test_password_change_rotates_current_session_and_revokes_others(client, app):
    name = 'selfpw_revoke'
    uid = _insert_user(name, 'oldpass123')
    assert _login(client, name, 'oldpass123').status_code == 200
    old_token = client.cookies.get('session')
    assert old_token

    other = TestClient(app)
    try:
        assert _login(other, name, 'oldpass123').status_code == 200
        other_token = other.cookies.get('session')
        assert sorted(_session_ids(uid)) == sorted([_row_id(old_token), _row_id(other_token)])

        resp = client.post(
            '/api/set_password',
            json={'current_password': 'oldpass123', 'password': 'newpass456'},
        )
        assert resp.status_code == 200, resp.text

        # Своя вкладка жива, но с НОВЫМ токеном: смену пароля не должен
        # оплачивать разлогом тот, кто её и сделал.
        new_token = client.cookies.get('session')
        assert new_token and new_token != old_token, 'смена пароля обязана выдать новый токен'
        assert client.get('/api/auth_status').json()['authenticated'] is True

        # Копия старой cookie мертва: ровно ради этого случая пароль и меняют.
        stale = TestClient(app)
        try:
            stale.cookies.set('session', old_token)
            assert stale.get('/api/auth_status').json()['authenticated'] is False
        finally:
            stale.close()

        # Чужая сессия погашена, от текущей осталась ровно одна строка — новая.
        assert other.get('/api/auth_status').json()['authenticated'] is False
        assert _session_ids(uid) == [_row_id(new_token)], 'должна остаться только НОВАЯ строка'
    finally:
        other.close()


# ── C: пол пароля — 8, как у /setup и админского сброса ───────────────────


def test_set_password_floor_is_eight(client):
    name = 'selfpw_floor'
    _insert_user(name, 'oldpass123')
    assert _login(client, name, 'oldpass123').status_code == 200

    for short in ('1234', 'pass123'):  # 4 и 7 символов
        resp = client.post(
            '/api/set_password',
            json={'current_password': 'oldpass123', 'password': short},
        )
        assert resp.status_code == 400, resp.text
        assert resp.json()['error'] == 'password_too_short'

    # Пароль не изменился: старый всё ещё пускает.
    client.post('/api/logout')
    assert _login(client, name, 'oldpass123').status_code == 200

    resp = client.post(
        '/api/set_password',
        json={'current_password': 'oldpass123', 'password': '12345678'},
    )
    assert resp.status_code == 200, resp.text


# ── B: replay шага, уже потраченного на вход ──────────────────────────────


def test_disable_rejects_step_already_used_to_log_in(client, monkeypatch):
    name = 'self2fa_replay'
    secret = pyotp.random_base32()
    _insert_user(name, 'pass123', totp_secret=secret, recovery='[]')
    totp = pyotp.TOTP(secret)

    _pin_step(monkeypatch, 4_000_000)
    assert _login(client, name, 'pass123').json()['twofa'] is True
    used = _code_at(totp, 4_000_000)
    assert client.post('/api/auth/2fa/verify', json={'code': used}).status_code == 200

    # Тот же код в disable — неотличимый 401, 2FA остаётся включённой.
    resp = client.post('/api/auth/2fa/disable', json={'code': used})
    assert resp.status_code == 401
    assert resp.json()['error'] == 'invalid_code'
    enabled, stored_secret = _totp_row(name)
    assert enabled == 1 and stored_secret == secret


# ── B: бюджет попыток, общий для TOTP и recovery ──────────────────────────


def test_disable_attempt_limit_covers_recovery(client, monkeypatch):
    name = 'self2fa_limit'
    secret = pyotp.random_base32()
    _insert_user(name, 'pass123', totp_secret=secret, recovery='[]')
    totp = pyotp.TOTP(secret)

    _pin_step(monkeypatch, 5_000_000)
    assert _login(client, name, 'pass123').json()['twofa'] is True
    assert client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(totp, 5_000_000)}
    ).status_code == 200

    half = VERIFY_MAX_ATTEMPTS // 2
    for _ in range(half):
        resp = client.post('/api/auth/2fa/disable', json={'code': '000000'})
        assert resp.status_code == 401, resp.text
    # Recovery-путь идёт в ТОТ ЖЕ бюджет, а не в обход него.
    for _ in range(half):
        resp = client.post('/api/auth/2fa/disable', json={'code': 'WRONGCODE123456'})
        assert resp.status_code == 401, resp.text

    # Бюджет исчерпан: 429 даже свежим валидным кодом, и 2FA не отключена.
    _pin_step(monkeypatch, 5_000_001)
    resp = client.post(
        '/api/auth/2fa/disable', json={'code': _code_at(totp, 5_000_001)}
    )
    assert resp.status_code == 429
    assert resp.json()['error'] == 'too_many_attempts'
    assert _totp_row(name)[0] == 1
