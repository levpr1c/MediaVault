"""TOTP replay guard — один код, один вход (`users.totp_last_step`).

Покрывает дыру, которой не было видно ни одному тесту: `verify(valid_window=1)`
принимает код ~90 секунд, и до этой правки НИЧЕГО не мешало предъявить тот же
код второй раз. Теперь принятый шаг RFC 6238 пишется в `users.totp_last_step`,
а проверка требует шаг СТРОГО больше сохранённого.

Часы подменяются через `totp_replay.current_step`, а не `time.time()`: шаг —
единственное, что читает гард, и подмена одного модуля не трогает ни structlog,
ни pyotp. Код для конкретного шага строится тем же pyotp (`TOTP.at`).
"""

import asyncio
import sqlite3
from datetime import UTC, datetime

import httpx
import pyotp
import pytest
from werkzeug.security import generate_password_hash

from app.services import totp_replay
from tests.conftest import _test_db_path

STEP = totp_replay.STEP_SECONDS


def _code_at(totp, step: int) -> str:
    """Код, который pyotp выдал бы на шаге `step` (тот же at(), что в verify)."""
    return totp.at(datetime.fromtimestamp(step * STEP, tz=UTC))


def _insert_2fa_user(username: str, password: str = 'pass123') -> dict:
    """Свежий юзер с включённым 2FA и ПУСТЫМ totp_last_step."""
    secret = pyotp.random_base32()
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'user'],
        )
        conn.execute(
            'UPDATE users SET totp_secret = ?, totp_enabled = 1, recovery_codes = NULL, '
            'totp_last_step = NULL WHERE username = ?',
            [secret, username],
        )
        conn.commit()
        uid = conn.execute('SELECT id FROM users WHERE username = ?', [username]).fetchone()[0]
    finally:
        conn.close()
    return {'id': uid, 'secret': secret, 'totp': pyotp.TOTP(secret), 'password': password}


def _stored_step(user_id: int) -> int | None:
    conn = sqlite3.connect(_test_db_path)
    try:
        return conn.execute('SELECT totp_last_step FROM users WHERE id = ?', [user_id]).fetchone()[0]
    finally:
        conn.close()


def _totp_enabled(user_id: int) -> int:
    conn = sqlite3.connect(_test_db_path)
    try:
        return conn.execute('SELECT totp_enabled FROM users WHERE id = ?', [user_id]).fetchone()[0]
    finally:
        conn.close()


def _login(client, user: dict):
    return client.post('/api/login', json={'username': 'totp_replay_user', 'password': user['password']})


def _pin_step(monkeypatch, step: int) -> None:
    monkeypatch.setattr(totp_replay, 'current_step', lambda now=None: step)


@pytest.fixture
def replay_user(client):
    return _insert_2fa_user('totp_replay_user')


# ── Replay внутри одного окна ────────────────────────────────────────────


def test_same_code_twice_second_rejected(client, replay_user, monkeypatch):
    _pin_step(monkeypatch, 1_000_000)
    code = _code_at(replay_user['totp'], 1_000_000)

    assert _login(client, replay_user).json()['twofa'] is True
    first = client.post('/api/auth/2fa/verify', json={'code': code})
    assert first.status_code == 200
    assert _stored_step(replay_user['id']) == 1_000_000

    client.post('/api/logout')
    assert _login(client, replay_user).json()['twofa'] is True
    second = client.post('/api/auth/2fa/verify', json={'code': code})
    # Тот же код, то же окно — отказ, и он НЕотличим от «неверного кода».
    assert second.status_code == 401
    assert second.json()['error'] == 'invalid_code'
    assert client.get('/api/auth_status').json()['authenticated'] is False
    # Сохранённый шаг не сдвинулся задним числом.
    assert _stored_step(replay_user['id']) == 1_000_000


def test_next_window_code_accepted(client, replay_user, monkeypatch):
    _pin_step(monkeypatch, 1_000_000)
    assert _login(client, replay_user).json()['twofa'] is True
    assert client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(replay_user['totp'], 1_000_000)}
    ).status_code == 200
    client.post('/api/logout')

    # Следующее окно: шаг +1 больше сохранённого → принимается.
    _pin_step(monkeypatch, 1_000_001)
    assert _login(client, replay_user).json()['twofa'] is True
    resp = client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(replay_user['totp'], 1_000_001)}
    )
    assert resp.status_code == 200
    assert _stored_step(replay_user['id']) == 1_000_001


def test_older_window_code_rejected_after_newer_used(client, replay_user, monkeypatch):
    """Шаг из прошлого окна — тоже «уже использованный» по определению гарда."""
    _pin_step(monkeypatch, 1_000_001)
    assert _login(client, replay_user).json()['twofa'] is True
    assert client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(replay_user['totp'], 1_000_001)}
    ).status_code == 200
    client.post('/api/logout')
    assert _login(client, replay_user).json()['twofa'] is True
    # valid_window=1 всё ещё допускает этот код по времени, но шаг <= сохранённого.
    resp = client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(replay_user['totp'], 1_000_000)}
    )
    assert resp.status_code == 401
    assert resp.json()['error'] == 'invalid_code'


def test_claim_is_atomic_under_concurrency(client, replay_user, monkeypatch):
    """Два одновременных предъявления одного кода → ровно один 200."""
    _pin_step(monkeypatch, 2_000_000)
    code = _code_at(replay_user['totp'], 2_000_000)
    assert _login(client, replay_user).json()['twofa'] is True
    token = client.cookies.get('session')
    assert token

    async def _race():
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(
            transport=transport, base_url='http://test', cookies={'session': token}
        ) as ac:
            return await asyncio.gather(
                ac.post('/api/auth/2fa/verify', json={'code': code}),
                ac.post('/api/auth/2fa/verify', json={'code': code}),
            )

    responses = asyncio.run(_race())
    statuses = sorted(r.status_code for r in responses)
    assert statuses == [200, 401], f'expected exactly one winner, got {statuses}'
    assert _stored_step(replay_user['id']) == 2_000_000


# ── Сброс шага: disable + повторная регистрация ──────────────────────────


def test_reenrol_claims_step_so_enrolment_code_cannot_log_in(client, replay_user, monkeypatch):
    """Disable гасит шаг, а повторная регистрация ЗАНИМАЕТ шаг регистрации.

    Код, потраченный на ВХОД, disable больше не принимает: иначе подсмотренный
    (или перехваченный) код отключал бы 2FA, то есть гард обходился бы через
    соседний эндпоинт. Сначала проверяем сам отказ, затем — свежий шаг.

    Enable теперь тоже занимает шаг (`CLAIM_TOTP_STEP_SQL`), а не обнуляет
    `totp_last_step`: иначе код, которым только что подтвердили регистрацию,
    снова становился годным для входа, и второй фактор обходился тем же
    секретом, который пользователь только что отсканировал.
    """
    _pin_step(monkeypatch, 1_000_000)
    assert _login(client, replay_user).json()['twofa'] is True
    used = _code_at(replay_user['totp'], 1_000_000)
    assert client.post('/api/auth/2fa/verify', json={'code': used}).status_code == 200
    assert _stored_step(replay_user['id']) == 1_000_000

    # Replay: тот же код — 401, 2FA остаётся включённой.
    assert client.post('/api/auth/2fa/disable', json={'code': used}).status_code == 401
    assert _totp_enabled(replay_user['id']) == 1
    assert _stored_step(replay_user['id']) == 1_000_000

    # Свежий шаг принимается и обнуляет сохранённый.
    _pin_step(monkeypatch, 1_000_001)
    fresh = _code_at(replay_user['totp'], 1_000_001)
    assert client.post('/api/auth/2fa/disable', json={'code': fresh}).status_code == 200
    assert _stored_step(replay_user['id']) is None, 'disable обязан сбросить шаг'

    # Повторная регистрация (новый секрет) + первый код.
    new_secret = client.post('/api/auth/2fa/setup').json()['secret']
    new_totp = pyotp.TOTP(new_secret)
    _pin_step(monkeypatch, 1_000_002)
    enrol_code = _code_at(new_totp, 1_000_002)
    enable = client.post('/api/auth/2fa/enable', json={'code': enrol_code})
    assert enable.status_code == 200
    # Enable ЗАНИМАЕТ шаг, а не обнуляет его: код регистрации уже потрачен.
    assert _stored_step(replay_user['id']) == 1_000_002, 'enable обязан занять шаг'

    # Код регистрации на входе — replay, а не второй вход.
    client.post('/api/logout')
    assert _login(client, replay_user).json()['twofa'] is True
    resp = client.post('/api/auth/2fa/verify', json={'code': enrol_code})
    assert resp.status_code == 401, 'код регистрации не должен пускать на вход'
    assert resp.json()['error'] == 'invalid_code'
    assert _totp_enabled(replay_user['id']) == 1

    # Следующий шаг принимается: регистрация не сломала вход насовсем.
    _pin_step(monkeypatch, 1_000_003)
    assert _login(client, replay_user).json()['twofa'] is True
    resp = client.post(
        '/api/auth/2fa/verify', json={'code': _code_at(new_totp, 1_000_003)}
    )
    assert resp.status_code == 200
    assert _stored_step(replay_user['id']) == 1_000_003
