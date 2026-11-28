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
from starlette.testclient import TestClient
from werkzeug.security import generate_password_hash

from app import logging_setup
from app import state as _app_state
from app.auth import _invalidate_users_cache
from app.config import _DB_DIR, _DB_PATH, SETTINGS_FILE
from app.services import setup_ops

#: Host the ASGI test transport uses; `_setup_client_is_local` treats it (like a
#: loopback browser) as the installer, so the pre-token tests below stay valid.
REMOTE_CLIENT = ('192.168.0.50', 50000)


def _token_path() -> str:
    return os.path.join(_DB_DIR, setup_ops.SETUP_TOKEN_FILENAME)


def _remote(app) -> TestClient:
    return TestClient(app, client=REMOTE_CLIENT)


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
    # The bootstrap secret is per-test: a leftover file would make the token
    # tests depend on execution order / a previous run.
    with contextlib.suppress(FileNotFoundError):
        os.unlink(_token_path())
    yield
    _app_state.settings = orig_state
    with contextlib.suppress(FileNotFoundError):
        os.unlink(_token_path())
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


# ── Setup token: remote callers must prove server-local knowledge ───────
#
# Finding A (HIGH, codex-security 2026-11-28): "the users table is empty" was
# the only gate on the one unauthenticated writer, so any LAN client could
# create the god account. These tests drive a NON-loopback client (the phone /
# a hostile LAN host); the loopback + TestClient paths keep the pre-token
# contract and are covered by every test above.


def test_setup_token_file_is_0600_and_logged_once(monkeypatch):
    """The secret is on disk with 0600 and printed once under `setup_token`.

    `setup_token` is deliberately absent from `logging_setup._SECRET_KEYS` —
    the log is the delivery channel, so redacting it would make setup
    impossible for the phone workflow. Mutation: drop the `log.info(...)` call
    (or log under the redacted key `token`) → `logged == [token]` fails.
    """
    calls: list[tuple[str, dict]] = []

    class _RecordingLog:
        def info(self, event, **kw):
            calls.append((event, kw))

        def warning(self, event, **kw):
            calls.append((event, kw))

    monkeypatch.setattr(setup_ops, 'log', _RecordingLog())
    token = setup_ops.ensure_setup_token()
    path = _token_path()

    mode = os.stat(path).st_mode & 0o777
    assert mode == 0o600, oct(mode)
    with open(path, encoding='ascii') as f:
        assert f.read().strip() == token
    assert len(token) >= setup_ops.SETUP_TOKEN_MIN_LEN

    logged = [kw['setup_token'] for _, kw in calls if kw.get('setup_token')]
    assert logged == [token]
    # Stable + silent on the second call: one token per installation window.
    assert setup_ops.ensure_setup_token() == token
    assert [kw['setup_token'] for _, kw in calls if kw.get('setup_token')] == [token]
    assert 'setup_token' not in logging_setup._SECRET_KEYS


def test_remote_setup_without_token_is_refused(app):
    """No token → the page is not served and no account is created.

    Mutation: remove the `if not _setup_client_is_local(...)` block from
    `setup_submit` → 200 + one row, both assertions fail.
    """
    remote = _remote(app)
    try:
        page = remote.get('/setup')
        assert page.status_code == 403, page.text
        assert 'id="mv-setup"' not in page.text
        token = setup_ops.ensure_setup_token()
        assert token not in page.text  # never echoed, not even in the error page

        resp = remote.post('/setup', json={'username': 'god', 'password': 'godpass1'})
        assert resp.status_code == 403, resp.text
        assert resp.json()['error'] == 'setup_token_required'
        assert 'Traceback' not in resp.text
        assert 'sqlite3' not in resp.text
        assert _users() == []
    finally:
        remote.close()


def test_remote_setup_with_wrong_token_is_refused(app):
    """A present-but-wrong token is an honest 403, distinct from "absent"."""
    setup_ops.ensure_setup_token()
    remote = _remote(app)
    try:
        resp = remote.post('/setup', json={
            'username': 'god', 'password': 'godpass1', 'setup_token': 'x' * 32,
        })
        assert resp.status_code == 403, resp.text
        assert resp.json()['error'] == 'setup_token_invalid'
        assert 'Traceback' not in resp.text
        assert _users() == []
    finally:
        remote.close()


def test_remote_setup_token_in_url_authorizes_the_wizard_post(app):
    """The real phone workflow: `?token=` → page + scoped cookie → plain POST.

    The wizard posts its own JSON body with no token field
    (`portal/setup/wizard.ts`), so the cookie set by `GET /setup?token=…` is
    what authorizes it. Mutation: do not set the cookie → the POST is 403 and
    no user exists.
    """
    token = setup_ops.ensure_setup_token()
    remote = _remote(app)
    try:
        page = remote.get(f'/setup?token={token}')
        assert page.status_code == 200, page.text
        assert 'id="mv-setup"' in page.text
        assert remote.cookies.get('setup_token') == token

        resp = remote.post('/setup', json={'username': 'god', 'password': 'godpass1'})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True, 'redirect': '/login'}
        users = _users()
        assert [u[0] for u in users] == ['god']
        assert users[0][1] == 'god'
        # One-shot: the bootstrap secret is gone once the account exists.
        assert not os.path.exists(_token_path())
    finally:
        remote.close()


def test_remote_setup_accepts_header_token_without_cookie(app):
    """Non-browser clients (curl/script) can send `X-Setup-Token` instead."""
    token = setup_ops.ensure_setup_token()
    remote = _remote(app)
    try:
        resp = remote.post(
            '/setup',
            json={'username': 'god', 'password': 'godpass1'},
            headers={'X-Setup-Token': token},
        )
        assert resp.status_code == 200, resp.text
        assert [u[0] for u in _users()] == ['god']
    finally:
        remote.close()


# ── 2026-11-29: «loopback» перестал означать «любой, кто с 127.0.0.1» ────
#
# Finding (HIGH, codex-security): `5699fd9` отдавал «установщика» любому, кто
# пришёл с адреса 127.0.0.1, — а прокси на этой же машине приводит ТАК И
# любого клиента извне. Теперь локальным считается только ПРЯМОЕ соединение:
# сокет на loopback, НИ ОДНОГО заголовка прокси (`X-Forwarded-For` /
# `X-Real-IP` / `Forwarded` / `X-Forwarded-Host`) и Host — loopback-литерал.
# Всё прочее обязано предъявить токен.

#: Настоящий loopback-пир (Granian/Uvicorn пишут реальный адрес; 'testclient'
#: — это in-process транспорт без сокета).
_LOOPBACK_PEER = ('127.0.0.1', 51234)


def _loopback(app, base_url: str = 'http://127.0.0.1:5050') -> TestClient:
    return TestClient(app, base_url=base_url, client=_LOOPBACK_PEER)


def test_direct_loopback_needs_no_token(app):
    """Прямая локальная связь (loopback-сокет + loopback Host) — установщик.

    Негативный контроль к двум следующим тестам: без прокси-заголовков и с
    loopback-Host локальность ДОКАЗАНА, токен не нужен.
    """
    setup_ops.ensure_setup_token()
    direct = _loopback(app)
    try:
        resp = direct.get('/setup')
        assert resp.status_code == 200, resp.text
        assert 'id="mv-setup"' in resp.text
    finally:
        direct.close()


@pytest.mark.parametrize('header', [
    'X-Forwarded-For', 'X-Real-IP', 'Forwarded', 'X-Forwarded-Host',
])
def test_loopback_peer_with_proxy_evidence_must_present_the_token(app, header):
    """Прокси на этой машине больше не выдаёт «установщика».

    Мутация: убрать заголовки прокси из `PROXY_EVIDENCE_HEADERS` (или проверку
    в `client_is_direct_local`) — страница отдастся, аккаунт создастся.
    """
    setup_ops.ensure_setup_token()
    proxied = _loopback(app)
    try:
        resp = proxied.get('/setup', headers={header: '203.0.113.7'})
        assert resp.status_code == 403, resp.text
        assert 'id="mv-setup"' not in resp.text

        resp = proxied.post(
            '/setup',
            json={'username': 'god', 'password': 'godpass1'},
            headers={header: '203.0.113.7'},
        )
        assert resp.status_code == 403, resp.text
        assert resp.json()['error'] == 'setup_token_required'
        assert _users() == []
    finally:
        proxied.close()


def test_loopback_peer_with_a_public_host_must_present_the_token(app):
    """Host не loopback-литерал → клиент извне, даже если сокет локальный.

    Так выглядит прокси, который переписал Host на публичное имя.

    Мутация: убрать проверку Host из `client_is_direct_local` — страница
    отдастся без токена.
    """
    setup_ops.ensure_setup_token()
    via_proxy = _loopback(app, base_url='http://mediavault.lan:5050')
    try:
        resp = via_proxy.get('/setup')
        assert resp.status_code == 403, resp.text
        assert 'id="mv-setup"' not in resp.text
        assert _users() == []
    finally:
        via_proxy.close()
