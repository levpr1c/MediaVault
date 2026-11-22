"""Мутации `users` в admin гасят серверные сессии ЦЕЛИ (и только их).

`require_admin` авторизует по `role` из СЕРВЕРНОЙ СЕССИИ (`auth.py:143`), а роль
кладёт туда снимок логина (`routes/auth.py:139`). Строка `sessions` живёт до
суток, а middleware продлевает TTL на активности (`session_server.py:461`),
поэтому демоция, сброс пароля/2FA или удаление аккаунта без уборки строк
оставляли бы прежние права (вплоть до admin) до конца TTL — в том числе
возможность создать себе замену через `POST /api/admin/access`.

Здесь пинится контракт `invalidate_user_sessions`: каждая из четырёх мутаций
удаляет строки ТОЛЬКО цели; сессии актора и постороннего пользователя остаются,
pending-2FA строки (`user_id IS NULL`) не затрагиваются.

База — общая temp-БД из conftest; живая БД не трогается. Чтения идут raw
sqlite3 по файлу движка, то есть видят ровно то, что приложение записало.
"""

import hashlib
import sqlite3

from fastapi.testclient import TestClient

from app.database import async_engine
from app.session_server import invalidate_user_sessions


def _db_path() -> str:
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


def _uniq(prefix: str) -> str:
    """Уникальное имя на весь сьют: одна temp-БД, коллизия выглядела бы багом."""
    _uniq.n += 1
    return f'{prefix}_{_uniq.n}'


_uniq.n = 0


def _row_id(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def _session_ids(user_id: int) -> list[str]:
    return [r[0] for r in _query('SELECT id FROM sessions WHERE user_id = ?', (user_id,))]


def _create_user(admin_client, username: str, role: str = 'user', password: str = 'pass1234') -> dict:
    resp = admin_client.post('/api/admin/access', json={
        'username': username, 'password': password, 'role': role,
    })
    assert resp.status_code == 200, resp.text
    users = admin_client.get('/api/admin/access').json()['users']
    return next(u for u in users if u['username'] == username)


def _login(app, username: str, password: str) -> TestClient:
    """Отдельный клиент без lifespan (`app` уже поднят фикстурой) — вторая сессия.

    `/api/login` — путь-исключение CSRF, поэтому заголовок здесь не нужен;
    остальные запросы в тестах — GET.
    """
    other = TestClient(app)
    resp = other.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True, resp.text
    assert other.cookies.get('session'), 'логин должен выдать cookie сессии'
    return other


# ── Смена роли ────────────────────────────────────────────────────────────


def test_role_change_kills_target_sessions_only(auth_client, app):
    name = _uniq('victim_role')
    target = _create_user(auth_client, name, role='user')
    bystander = _create_user(auth_client, _uniq('bystander'), role='user')
    victim = _login(app, name, 'pass1234')
    loose = _login(app, bystander['username'], 'pass1234')
    try:
        assert _session_ids(target['id']), 'логин цели должен был создать строку сессии'
        admin_row = _row_id(auth_client.cookies.get('session'))
        assert _query('SELECT id FROM sessions WHERE id = ?', (admin_row,))

        resp = auth_client.post(f'/api/admin/access/{target["id"]}/role', json={'role': 'moderator'})
        assert resp.status_code == 200, resp.text

        assert _session_ids(target['id']) == [], 'сессии демотированной цели должны быть удалены'
        assert victim.get('/api/auth_status').json()['authenticated'] is False, (
            'старая cookie цели не должна давать доступ после смены роли'
        )
        assert _query('SELECT id FROM sessions WHERE id = ?', (admin_row,)), (
            'сессия актора не должна умирать от чужой смены роли'
        )
        assert _session_ids(bystander['id']), 'сессия постороннего пользователя не должна умирать'
        assert loose.get('/api/auth_status').json()['authenticated'] is True
    finally:
        victim.close()
        loose.close()


# ── Сброс пароля ──────────────────────────────────────────────────────────


def test_password_reset_kills_target_sessions(auth_client, app):
    name = _uniq('victim_pw')
    target = _create_user(auth_client, name, password='oldpass123')
    victim = _login(app, name, 'oldpass123')
    try:
        assert _session_ids(target['id'])
        admin_row = _row_id(auth_client.cookies.get('session'))

        resp = auth_client.post(
            f'/api/admin/access/{target["id"]}/password', json={'password': 'newpass123'},
        )
        assert resp.status_code == 200, resp.text

        assert _session_ids(target['id']) == [], 'сессии цели должны быть удалены при сбросе пароля'
        assert victim.get('/api/auth_status').json()['authenticated'] is False
        assert _query('SELECT id FROM sessions WHERE id = ?', (admin_row,))
    finally:
        victim.close()


# ── Сброс 2FA ─────────────────────────────────────────────────────────────


def test_2fa_reset_kills_target_sessions(auth_client, app):
    name = _uniq('victim_2fa')
    target = _create_user(auth_client, name)
    victim = _login(app, name, 'pass1234')
    try:
        # 2FA включаем ПОСЛЕ входа: иначе /api/login оставил бы pending-сессию
        # (user_id IS NULL), и проверять было бы нечего.
        _execute(
            'UPDATE users SET totp_enabled = 1, totp_secret = ?, recovery_codes = ? WHERE id = ?',
            ('JBSWY3DPEHPK3PXP', 'hashed-code', target['id']),
        )
        assert _session_ids(target['id'])
        admin_row = _row_id(auth_client.cookies.get('session'))

        resp = auth_client.post(f'/api/admin/users/{target["id"]}/reset-2fa')
        assert resp.status_code == 200, resp.text

        assert _session_ids(target['id']) == [], 'сессии цели должны быть удалены при сбросе 2FA'
        assert victim.get('/api/auth_status').json()['authenticated'] is False
        assert _query('SELECT id FROM sessions WHERE id = ?', (admin_row,))
    finally:
        victim.close()


# ── Удаление пользователя ─────────────────────────────────────────────────


def test_user_deletion_kills_target_sessions(auth_client, app):
    name = _uniq('victim_del')
    target = _create_user(auth_client, name)
    victim = _login(app, name, 'pass1234')
    try:
        assert _session_ids(target['id'])
        admin_row = _row_id(auth_client.cookies.get('session'))

        resp = auth_client.delete(f'/api/admin/access/{target["id"]}')
        assert resp.status_code == 200, resp.text

        assert _session_ids(target['id']) == [], 'сессии удалённого пользователя должны исчезнуть'
        assert victim.get('/api/auth_status').json()['authenticated'] is False
        assert _query('SELECT id FROM sessions WHERE id = ?', (admin_row,))
    finally:
        victim.close()


# ── Сам helper: счётчик, область действия, pending-2FA ────────────────────


async def test_invalidate_user_sessions_counts_and_skips_pending_rows():
    a_name, b_name = _uniq('inv_a'), _uniq('inv_b')
    _execute('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', (a_name, 'x', 'user'))
    _execute('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', (b_name, 'x', 'user'))
    a_id = _query('SELECT id FROM users WHERE username = ?', (a_name,))[0][0]
    b_id = _query('SELECT id FROM users WHERE username = ?', (b_name,))[0][0]
    now = '2026-01-01T00:00:00+00:00'
    rows = [
        ('inv-direct-a', a_id, '{}'),
        ('inv-direct-b', b_id, '{}'),
        ('inv-direct-pending', None, '{"pending_2fa_user_id": 1}'),
    ]
    for rid, uid, data in rows:
        _execute(
            'INSERT INTO sessions (id, user_id, data, created_at, last_seen, expires_at) '
            'VALUES (?, ?, ?, ?, ?, ?)',
            (rid, uid, data, now, now, now),
        )
    try:
        assert await invalidate_user_sessions(a_id) == 1
        assert _query('SELECT id FROM sessions WHERE id = ?', ('inv-direct-a',)) == []
        assert _query('SELECT id FROM sessions WHERE id = ?', ('inv-direct-b',)), (
            'строки другого пользователя не должны удаляться'
        )
        assert _query('SELECT id FROM sessions WHERE id = ?', ('inv-direct-pending',)), (
            'pending-2FA строка (user_id IS NULL) не принадлежит никому и должна остаться'
        )
    finally:
        for rid, _, _ in rows:
            _execute('DELETE FROM sessions WHERE id = ?', (rid,))
        _execute('DELETE FROM users WHERE id IN (?, ?)', (a_id, b_id))
