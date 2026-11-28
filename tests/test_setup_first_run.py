"""First-run `/setup`: создание единственного god-аккаунта на пустой БД.

Регрессия, которую закрывает этот файл (живой отчёт владельца, 2026-11-28):
новая БД + полный рескан библиотеки держали write-лок SQLite, `POST /setup`
ждал 30 с и падал `500 sqlite3.OperationalError: database is locked` на
`INSERT INTO users`. Админа пришлось вставлять руками.

Контракт, который проверяется:

* пустая БД → `GET /setup` 200 с формой, `POST /setup` создаёт РОВНО ОДНОГО
  god-пользователя и отвечает redirect-контрактом (`{'ok': True,
  'redirect': '/login'}` — сессия создаётся логином, а не setup'ом);
* повторный `POST` при существующем пользователе → ни второй строки, ни 500,
  а 303 на `/login` («уже настроено», не ошибка) — и сквозь middleware, и
  сквозь сам хендлер (залогиненный god);
* занятая БД → либо 200 после снятия лока, либо честный 503 `database_busy`
  с человеческим текстом; никогда 500 и никогда traceback в теле;
* невалидный ввод → 400, не 500;
* cross-site `POST /setup` → 403 `csrf_failed` (Origin/Sec-Fetch-Site guard).

Изоляция: conftest сидит на ОБЩЕЙ БД с seed-админом, поэтому users
обнуляются на время теста (DELETE + VACUUM, без DROP TABLE — правило проекта)
и возвращаются в teardown; settings.json снимается/возвращается, как в
`test_setup.py`.
"""

import asyncio
import contextlib
import json
import os
import sqlite3
import threading

import pytest
from werkzeug.security import generate_password_hash

from app import state as _app_state
from app.auth import _invalidate_users_cache
from app.config import _DB_PATH, SETTINGS_FILE
from app.services import setup_ops


@pytest.fixture(autouse=True)
def _empty_users_and_restore_settings():
    """Пустая `users` на время теста + восстановление строк и settings.json.

    `/setup` работает только при нуле пользователей, а conftest seed-ит admin.
    `_invalidate_users_cache()` обязателен: `_has_users()` кэшируется на уровне
    модуля.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        rows = conn.execute(
            'SELECT username, password_hash, role, permissions, created_at FROM users'
        ).fetchall()
        conn.execute('DELETE FROM users')
        conn.commit()
        conn.execute('VACUUM')
    finally:
        conn.close()
    _invalidate_users_cache()

    orig_state = _app_state.settings
    orig_file = None
    with contextlib.suppress(FileNotFoundError), open(SETTINGS_FILE) as f:
        orig_file = f.read()
    yield
    _app_state.settings = orig_state
    if orig_file is None:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(SETTINGS_FILE)
    else:
        with open(SETTINGS_FILE, 'w') as f:
            f.write(orig_file)

    conn = sqlite3.connect(_DB_PATH)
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


def _setup(client, **overrides):
    payload = {
        'username': 'god',
        'password': 'godpass1',
        'deployment': 'personal',
        'media_dir': '',
        'credentials': {},
        **overrides,
    }
    return client.post('/setup', json=payload)


def _users():
    """[(username, role, permissions_json)] — что реально лежит в таблице."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute('SELECT username, role, permissions FROM users').fetchall()
    finally:
        conn.close()


def _hold_write_lock():
    """Держит write-лок SQLite из ВТОРОГО соединения (как это делает скан).

    `BEGIN IMMEDIATE` берёт write-лок сразу, не дожидаясь первой записи, и
    висит до `ROLLBACK`. `check_same_thread=False` — лок снимает `Timer`.
    `timeout` НЕ ноль: сессионная/метрик-запись на старте conftest'а держит лок
    несколько миллисекунд, и мгновенная сдача делала бы тест случайным.
    """
    locker = sqlite3.connect(_DB_PATH, timeout=5, check_same_thread=False)
    locker.execute('BEGIN IMMEDIATE')
    return locker


def _release(locker):
    with contextlib.suppress(Exception):
        locker.execute('ROLLBACK')
    with contextlib.suppress(Exception):
        locker.close()


# ── Пустая БД: форма, создание, redirect ────────────────────────────────


def test_empty_db_renders_form_and_creates_exactly_one_god(client):
    resp = client.get('/setup')
    assert resp.status_code == 200
    assert 'id="mv-setup"' in resp.text

    resp = _setup(client)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'redirect': '/login'}

    users = _users()
    assert len(users) == 1, users
    username, role, permissions = users[0]
    assert username == 'god'
    assert role == 'god'
    assert json.loads(permissions)['admin'] is True

    # gate закрылся: форма больше не отдаётся, а сам /setup уводит на логин.
    resp = client.get('/setup', follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'


# ── Двойное создание ────────────────────────────────────────────────────


def test_second_post_redirects_and_writes_no_second_row(client):
    assert _setup(client).status_code == 200

    # Путь A — как у второго клика/вкладки: сессии нет, middleware уводит.
    resp = client.post('/setup', json={'username': 'god2', 'password': 'pass2pass'},
                       follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'
    assert len(_users()) == 1

    # Путь B — хендлер напрямую: залогиненный god проходит middleware и
    # попадает в собственный guard «уже настроено». Тоже 303, не 404/500.
    assert client.post('/api/login', json={'username': 'god', 'password': 'godpass1'}).status_code == 200
    resp = client.post('/setup', json={'username': 'god3', 'password': 'pass3pass'},
                       follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'
    assert [u[0] for u in _users()] == ['god']


async def test_concurrent_creates_write_one_row_only():
    """Проверка-и-вставка — ОДИН statement, поэтому гонка не даёт двух админов.

    Мутация, на которой это падает: убрать `WHERE NOT EXISTS (SELECT 1 FROM
    users)` из INSERT в `setup_ops._insert_first_user` — тогда обе корутины
    вставляют по строке и здесь будет 2.
    """
    perms = json.dumps({'view': True})
    results = await asyncio.gather(
        setup_ops.create_first_god('god', generate_password_hash('godpass1'), perms),
        setup_ops.create_first_god('god2', generate_password_hash('pass2pass'), perms),
    )
    assert sorted(results) == [setup_ops.SETUP_STATUS_CREATED, setup_ops.SETUP_STATUS_EXISTS], results
    assert len(_users()) == 1


# ── Занятая БД ──────────────────────────────────────────────────────────


def test_locked_db_succeeds_once_the_lock_clears(client, monkeypatch):
    """Лок держится недолго → bounded retry дожидается и создаёт аккаунт.

    Мутация, на которой это падает: оставить одну попытку (`SETUP_ATTEMPTS`
    == 1 / убрать цикл) — первый же busy превращается в 503.
    """
    monkeypatch.setattr(setup_ops, 'SETUP_ATTEMPTS', 6)
    monkeypatch.setattr(setup_ops, 'SETUP_BUSY_TIMEOUT_MS', 250)
    monkeypatch.setattr(setup_ops, 'SETUP_BACKOFF_SECONDS', (0.1,))

    locker = _hold_write_lock()
    timer = threading.Timer(0.45, _release, args=(locker,))
    timer.start()
    try:
        resp = _setup(client)
    finally:
        timer.cancel()
        _release(locker)

    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'redirect': '/login'}
    assert [u[0] for u in _users()] == ['god']


def test_locked_db_answers_honest_503_and_writes_nothing(client, monkeypatch):
    """Лок на весь бюджет ретраев → 503 с человеческим текстом, users пуст.

    Мутация, на которой это падает: вернуть голый `await session.execute(...)`
    без retry-обработчика — вместо 503 будет 500 (OperationalError), то есть
    ровно тот баг, который чинится.
    """
    monkeypatch.setattr(setup_ops, 'SETUP_ATTEMPTS', 3)
    monkeypatch.setattr(setup_ops, 'SETUP_BUSY_TIMEOUT_MS', 150)
    monkeypatch.setattr(setup_ops, 'SETUP_BACKOFF_SECONDS', (0.05,))

    locker = _hold_write_lock()
    try:
        resp = _setup(client)
    finally:
        _release(locker)

    assert resp.status_code == 503, resp.text
    data = resp.json()
    assert data['error'] == 'database_busy'
    assert 'locked' in data['message'].lower()
    assert 'scan' in data['message'].lower()
    assert 'again' in data['message'].lower()
    assert data['retry_after'] == 30
    assert resp.headers.get('retry-after') == '30'

    body = resp.text
    assert 'Traceback' not in body
    assert 'sqlite3' not in body
    assert 'password_hash' not in body
    # Ответ говорит правду: аккаунта нет.
    assert _users() == []

    # …и после снятия лока тот же submit создаёт ровно одну строку.
    resp = _setup(client)
    assert resp.status_code == 200, resp.text
    assert [u[0] for u in _users()] == ['god']


# ── Валидация входа ─────────────────────────────────────────────────────


@pytest.mark.parametrize('payload', [
    {'username': 'god', 'password': 'short'},          # < 8 символов
    {'username': '', 'password': 'godpass1'},          # пустое имя
    {'username': '   ', 'password': 'godpass1'},       # только пробелы
    {'username': None, 'password': 'godpass1'},        # null не должен стать 'None'
    {'username': 'god', 'password': None},
    {},                                                # нет полей вообще
    ['not', 'an', 'object'],                           # JSON есть, объекта нет
])
def test_bad_input_is_4xx_never_500(client, payload):
    resp = client.post('/setup', json=payload)
    assert resp.status_code == 400, resp.text
    assert resp.json() == {'error': 'invalid_input'}
    assert 'Traceback' not in resp.text
    assert _users() == []


def test_malformed_json_body_is_400_not_500(client):
    resp = client.post('/setup', content=b'{not json',
                       headers={'Content-Type': 'application/json'})
    assert resp.status_code == 400, resp.text
    assert resp.json() == {'error': 'invalid_json'}
    assert 'Traceback' not in resp.text
    assert _users() == []


# ── Origin / Sec-Fetch-Site guard ───────────────────────────────────────


@pytest.mark.parametrize('headers', [
    {'Origin': 'http://evil.example'},
    {'Sec-Fetch-Site': 'cross-site'},
])
def test_cross_site_post_is_rejected(client, headers):
    """`csrf.py` BOOTSTRAP_PATHS: токена у setup быть не может, решает origin.

    Мутация, на которой это падает: убрать ветку `path in BOOTSTRAP_PATHS` из
    `CsrfMiddleware.__call__` — тогда чужая форма создаёт god-аккаунт.
    """
    resp = client.post('/setup', json={'username': 'god', 'password': 'godpass1'},
                       headers=headers)
    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'csrf_failed'}
    assert _users() == []


def test_same_origin_evidence_still_lets_the_form_through(client):
    """Негативный контроль к предыдущему тесту: свой origin — не отказ."""
    resp = client.post('/setup', json={'username': 'god', 'password': 'godpass1'},
                       headers={'Origin': 'http://testserver'})
    assert resp.status_code == 200, resp.text
    assert len(_users()) == 1
