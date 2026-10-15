"""Audit регрессии: access-control / users / plugins / credentials (admin).

Каждый тест закрывает конкретный дефект, найденный аудитом:

A. ``GET /api/admin/plugin-credentials`` — мёртвый endpoint (класс «200, который
   ничего не делает»): читал ``info['credential_schema']``, а ``PluginManager.
   list_loaded()`` отдаёт только ``{name, metadata, methods}``, а поле в
   plugin.json называется ``credential_fields`` и лежит внутри ``metadata``.
B. ``GET /api/admin/plugins`` — ``status`` выводился из ``plugins_enabled``
   (конфиг), а не из ``app.state.plugins_loaded`` (реальность): плагин,
   отклонённый TOFU-хешем или с упавшим ``initialize()``, показывался как
   «loaded». Тот же класс — враньё пользователю.
C. Не-dict JSON body на ``POST /api/admin/access`` и ``…/{id}/role`` → 500
   вместо 400 (``.get`` по списку).
D. Не-строковый ``password`` на ``…/{id}/password`` → 500 вместо 400.
E. ``POST /api/admin/access/{id}/role`` без поля ``role`` молча демотировал
   цель до ``user`` (``data.get('role', 'user')``).
F. Само-демоция: админ мог снять роль admin С СЕБЯ.
G. Валидация имени плагина в toggle: ``re.match(r'…$')`` пропускает хвостовой
   перевод строки (``$`` матчится перед финальным ``\\n``).
H. ``has_permission`` — явный (валидный, непустой) набор прав НЕ был
   авторитетным: право, которого нет в словаре, молча доставалось из пресета
   роли. Админ, снявший галочку «search», не мог этого сделать — гейт всё
   равно давал ``search`` из пресета ``user``.
I. Внутренние строки ошибок утекали в клиент (``{'error': str(e)}``), что
   противоречит конвенции ``__init__.py:402`` и раскрывает имена таблиц.

Плюс позитивные тесты на то, что РАБОТАЕТ (create/delete/role/2FA/dashboard/
metrics/users list) — чтобы «зелёная» проверка не была единственным основанием.
"""

import json
import sqlite3
import sys

import pytest

from app import state as state_mod
from app.config import load_settings, save_settings
from app.routes.admin import KNOWN_PERMS, has_permission

_APP_CONFIG = sys.modules['app.config']


# ── Helpers ────────────────────────────────────────────────────────────────


@pytest.fixture
def settings_guard():
    """Save/restore settings.json + state.settings around a mutating test.

    ONE shared temp settings file for the whole suite; leaking `plugins_enabled`
    into a later test is exactly the order-dependent-failure trap.

    state.settings восстанавливается МУТАЦИЕЙ НА МЕСТЕ, а не переприсваиванием:
    модули делают `from ..state import settings` (напр. admin.py `_settings`),
    и перебинковка атрибута оставила бы у них отброшенный объект.
    """
    saved = load_settings()
    saved_state = dict(state_mod.settings)
    try:
        yield
    finally:
        save_settings(saved)
        state_mod.settings.clear()
        state_mod.settings.update(saved_state)


class _StubPluginManager:
    """Минимальный PluginManager: discover() + list_loaded() как в src/plugins."""

    def __init__(self, metas, loaded):
        self._metas = metas
        self._loaded = loaded

    def discover(self):
        return list(self._metas)

    def list_loaded(self):
        return list(self._loaded)


@pytest.fixture
def stub_plugins(app):
    """Install a stub PluginManager + plugins_loaded; restore afterwards."""
    saved_pm = app.state.plugin_manager
    saved_loaded = app.state.plugins_loaded

    def _install(metas, loaded):
        app.state.plugin_manager = _StubPluginManager(metas, loaded)
        app.state.plugins_loaded = {m['name']: object() for m in loaded}
        return app.state.plugin_manager

    try:
        yield _install
    finally:
        app.state.plugin_manager = saved_pm
        app.state.plugins_loaded = saved_loaded


def _get_user(client, user_id):
    users = client.get('/api/admin/access').json()['users']
    return next(u for u in users if u['id'] == user_id)


def _uniq(prefix: str) -> str:
    """Suite-wide unique username.

    ONE shared temp DB: a fixed username collides the moment a test runs twice
    (parametrised bodies, a retry, a second agent's file) and the failure then
    looks like a product bug.
    """
    _uniq.n += 1
    return f'{prefix}_{_uniq.n}'


_uniq.n = 0


def _create_user(client, username, role='user', password='pass1234'):
    resp = client.post('/api/admin/access', json={
        'username': username, 'password': password, 'role': role,
    })
    assert resp.status_code == 200, resp.text
    return _get_user(client, _row_id(username))


def _row_id(username):
    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        row = conn.execute('SELECT id FROM users WHERE username = ?', [username,]).fetchone()
        return int(row[0])
    finally:
        conn.close()


# ── A. GET /api/admin/plugin-credentials — читает несуществующий ключ ──────


def test_plugin_credentials_reads_credential_fields_from_metadata(auth_client, stub_plugins):
    """credential_fields лежит в metadata плагина — endpoint обязан его отдавать.

    RED-баг: admin.py читал `info.get('credential_schema')`, которого в
    list_loaded() нет НИКОГДА, поэтому ответ всегда был `{'credentials': {}}`.
    """
    stub_plugins([], [{
        'name': 'joyreactor',
        'metadata': {
            'name': 'joyreactor',
            'credential_fields': {
                'username': {'type': 'string', 'title': 'Логин', 'default': ''},
                'password': {'type': 'string', 'title': 'Пароль', 'format': 'password', 'default': ''},
            },
        },
        'methods': ['search'],
    }])

    resp = auth_client.get('/api/admin/plugin-credentials')
    assert resp.status_code == 200, resp.text
    creds = resp.json()['credentials']
    assert creds, 'endpoint вернул пустую карту — schema не прочитана'
    assert creds['joyreactor']['username']['title'] == 'Логин'
    assert creds['joyreactor']['password']['format'] == 'password'


def test_plugin_credentials_plugin_without_fields_is_omitted(auth_client, stub_plugins):
    """Плагин без credential_fields не должен попадать в ответ."""
    stub_plugins([], [
        {'name': 'naked', 'metadata': {'name': 'naked'}, 'methods': []},
    ])
    resp = auth_client.get('/api/admin/plugin-credentials')
    assert resp.status_code == 200, resp.text
    assert resp.json()['credentials'] == {}


# ── B. GET /api/admin/plugins — status обязан отражать РЕАЛЬНОСТЬ ──────────


def test_plugins_status_is_not_loaded_when_not_actually_loaded(auth_client, stub_plugins, settings_guard):
    """Включён в настройках, но не загружен → status НЕ 'loaded' (нет вранья).

    RED-баг: status выводился из plugins_enabled, поэтому любой гал��ик в
    админке показывал «loaded» до рестарта и даже после отказа TOFU-хеша.
    """
    s = load_settings()
    s['plugins_enabled'] = {'phantom': True}
    save_settings(s)

    stub_plugins([{'name': 'phantom', 'version': '1.0.0'}], [])

    resp = auth_client.get('/api/admin/plugins')
    assert resp.status_code == 200, resp.text
    plugin = resp.json()['plugins'][0]
    assert plugin['enabled'] is True, 'должен оставаться включённым в конфиге'
    assert plugin['status'] != 'loaded', (
        f"status='loaded' для неисполненного плагина — враньё (got {plugin['status']!r})"
    )


def test_plugins_status_loaded_only_when_in_plugins_loaded(auth_client, stub_plugins, settings_guard):
    """Реально загруженный плагин → status 'loaded'."""
    s = load_settings()
    s['plugins_enabled'] = {'realplug': True}
    save_settings(s)

    stub_plugins(
        [{'name': 'realplug', 'version': '2.0.0'}],
        [{'name': 'realplug', 'metadata': {'name': 'realplug'}, 'methods': ['search']}],
    )

    resp = auth_client.get('/api/admin/plugins')
    plugin = resp.json()['plugins'][0]
    assert plugin['status'] == 'loaded'
    assert plugin['enabled'] is True


def test_plugins_disabled_stays_disabled(auth_client, stub_plugins, settings_guard):
    """Выключенный плагин → status 'disabled', enabled False."""
    s = load_settings()
    s['plugins_enabled'] = {}
    save_settings(s)
    stub_plugins([{'name': 'offplug', 'version': '1.0.0'}], [])

    plugin = auth_client.get('/api/admin/plugins').json()['plugins'][0]
    assert plugin['status'] == 'disabled'
    assert plugin['enabled'] is False


# ── G. Валидация имени плагина в toggle ────────────────────────────────────


def test_toggle_rejects_name_with_trailing_newline(auth_client, settings_guard):
    """`$` в re.match матчится перед финальным \\n — имя с переводом строки проходило.

    RED-баг: `re.match(r'^[a-zA-Z0-9_-]+$', name)` принял 'evil\\n' и записал
    такой ключ в plugins_enabled.
    """
    resp = auth_client.post('/api/admin/plugins/evil%0A/toggle')
    assert resp.status_code == 400, resp.text
    assert resp.json().get('error') == 'invalid_plugin_name'
    assert 'evil\n' not in load_settings().get('plugins_enabled', {})


def test_toggle_accepts_plain_name(auth_client, settings_guard):
    """Нормальное имя по-прежнему принимается и реально пишется в settings."""
    resp = auth_client.post('/api/admin/plugins/demo_plugin-1/toggle')
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body['enabled'] is True
    assert load_settings()['plugins_enabled'].get('demo_plugin-1') is True

    resp = auth_client.post('/api/admin/plugins/demo_plugin-1/toggle')
    assert resp.status_code == 200
    assert resp.json()['enabled'] is False
    assert load_settings()['plugins_enabled'].get('demo_plugin-1') is False


# ── C/D/E. Валидация тела запроса на users CRUD ────────────────────────────


@pytest.mark.parametrize('payload', ['[1,2]', '"hello"', '42', 'null'])
def test_create_user_non_object_body_returns_400(auth_client, payload):
    """Не-dict JSON body → 400, не 500 (``.get`` по списку/строке падал).

    RED-баг: `data.get('username', ...)` выполнялось на любом типе без проверки,
    хотя POST /api/admin/role-presets такую проверку имел.
    """
    resp = auth_client.post(
        '/api/admin/access',
        content=payload,
        headers={'content-type': 'application/json'},
    )
    assert resp.status_code == 400, f'body={payload!r} -> {resp.status_code} {resp.text}'
    assert 'error' in resp.json()


def test_create_user_malformed_json_returns_400(auth_client):
    """Битый JSON → 400, не 500 (json() бросает ДО try)."""
    resp = auth_client.post(
        '/api/admin/access',
        content='{not json',
        headers={'content-type': 'application/json'},
    )
    assert resp.status_code == 400, f'{resp.status_code} {resp.text}'


def test_set_role_non_object_body_returns_400(auth_client):
    """POST role с не-dict телом → 400, не 500."""
    u = _create_user(auth_client, _uniq('nonobj_role'))
    resp = auth_client.post(
        f'/api/admin/access/{u["id"]}/role',
        content='[1,2]',
        headers={'content-type': 'application/json'},
    )
    assert resp.status_code == 400, f'{resp.status_code} {resp.text}'
    assert _get_user(auth_client, u['id'])['role'] == 'user'


def test_set_role_missing_role_field_returns_400(auth_client):
    """Тело без поля role → 400 invalid_role, а НЕ тихая демоция до user.

    RED-баг: `data.get('role', 'user')` молча демотировал цель.
    """
    u = _create_user(auth_client, _uniq('norole'), role='moderator')
    resp = auth_client.post(f'/api/admin/access/{u["id"]}/role', json={'permissions': {'view': True}})
    assert resp.status_code == 400, resp.text
    assert resp.json().get('error') == 'invalid_role'
    assert _get_user(auth_client, u['id'])['role'] == 'moderator', 'роль не должна была измениться'


@pytest.mark.parametrize('bad', [12345678, None, ['x'], {'a': 1}])
def test_set_password_non_string_returns_400(auth_client, bad):
    """Не-строковый пароль → 400, не 500 (``len()`` по int падал)."""
    u = _create_user(auth_client, _uniq('pwshape'))
    resp = auth_client.post(f'/api/admin/access/{u["id"]}/password', json={'password': bad})
    assert resp.status_code == 400, f'{bad!r} -> {resp.status_code} {resp.text}'


def test_set_password_too_short_returns_400(auth_client):
    """Пароль < 8 символов → 400 password_too_short (регрессия-щит)."""
    u = _create_user(auth_client, _uniq('pwshort'))
    resp = auth_client.post(f'/api/admin/access/{u["id"]}/password', json={'password': 'short'})
    assert resp.status_code == 400
    assert resp.json().get('error') == 'password_too_short'


# ── F. Само-демоция админа ─────────────────────────────────────────────────


@pytest.fixture
def second_admin(auth_client):
    """Выделенный admin для тестов про само-демоцию.

    НЕ использовать общий `admin`: демоцияshared-аккаунта ломает весь
    последующий файл на общей временной БД (это и есть order-dependent trap).
    """
    name = _uniq('selfdemote')
    u = _create_user(auth_client, name, role='admin')
    auth_client.post('/api/logout')
    resp = auth_client.post('/api/login', json={'username': name, 'password': 'pass1234'})
    assert resp.status_code == 200, resp.text
    yield u
    auth_client.post('/api/logout')
    auth_client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})


def test_admin_cannot_demote_self(auth_client, second_admin):
    """Админ не может снять роль admin с себя — иначе он теряет управление.

    RED-баг: эндпоинт позволял `POST /api/admin/access/{own_id}/role
    {'role': 'user'}`, после чего сессия оставалась admin'ом только благодаря
    устаревшей cookie, а после её истечения аккаунт становился неуправляемым.
    """
    me = second_admin['id']
    resp = auth_client.post(f'/api/admin/access/{me}/role', json={'role': 'user'})
    assert resp.status_code == 400, resp.text
    assert resp.json().get('error') in ('cannot_change_own_role', 'cannot_demote_self')
    assert _get_user(auth_client, me)['role'] == 'admin'

    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        role = conn.execute('SELECT role FROM users WHERE id = ?', [me]).fetchone()[0]
    finally:
        conn.close()
    assert role == 'admin', 'демоция просочилась в БД'


def test_admin_can_still_change_own_permissions_without_demotion(auth_client, second_admin):
    """Смена СВОИХ прав без смены роли — по-прежнему разрешена."""
    me = second_admin['id']
    resp = auth_client.post(
        f'/api/admin/access/{me}/role',
        json={'role': 'admin', 'permissions': {'view': True, 'admin': True}},
    )
    assert resp.status_code == 200, resp.text
    assert json.loads(_get_user(auth_client, me)['permissions']) == {'view': True, 'admin': True}


def test_admin_can_still_demote_another_admin(auth_client):
    """Демоция ДРУГОГО админа — по-прежнему разрешена (self-guard не слишком широк)."""
    victim = _create_user(auth_client, _uniq('victim_admin'), role='admin')
    resp = auth_client.post(f'/api/admin/access/{victim["id"]}/role', json={'role': 'user'})
    assert resp.status_code == 200, resp.text
    assert _get_user(auth_client, victim['id'])['role'] == 'user'


# ── H. has_permission: явный набор прав авторитетен ────────────────────────


def test_explicit_permissions_deny_by_omission():
    """Явный набор прав авторитетен: отсутствующее право = False.

    RED-баг: `has_permission` при промахе по словарю ПАДАЛ В ПРЕСЕТ роли, поэтому
    снять 'search' с user-роли было невозможно — гейт выдавал 'search' из
    пресета user. Тест test_permissions.py:296 это фиксировал как workaround.
    """
    stored = json.dumps({'view': True, 'comics': True})
    assert has_permission('user', stored, 'view') is True
    assert has_permission('user', stored, 'comics') is True
    # Права, которого НЕТ в явном наборе, пресет роли выдавать не должен.
    assert has_permission('user', stored, 'search') is False
    assert has_permission('user', stored, 'settings') is False


def test_explicit_permissions_restrict_admin_role_too():
    """То же для admin: явный набор без 'admin' = нет admin-права."""
    stored = json.dumps({'view': True})
    assert has_permission('admin', stored, 'admin') is False


def test_empty_or_invalid_permissions_still_fall_back_to_preset():
    """Пустой/битый набор → пресет (обратная совместимость, без неожиданных lockout)."""
    assert has_permission('user', None, 'view') is True
    assert has_permission('user', '{}', 'view') is True
    assert has_permission('user', 'not-json{{{', 'view') is True


def test_god_bypasses_explicit_permissions():
    """god остаётся неограниченным (обход в require_permission сохранён)."""
    assert has_permission('god', '{}', 'admin') is True
    assert has_permission('god', json.dumps({'view': False}), 'view') is True


# ── I. Ошибки не утекают внутренними строками ──────────────────────────────


def test_duplicate_username_returns_specific_user_exists_code(auth_client):
    """Дубликат имени → конкретный код user_exists (а не общий user_create_failed).

    Пинит предварительную проверку существования: без неё дубль проваливается
    в sqlite3.IntegrityError и клиент получает обезличенный код.
    """
    name = _uniq('dupe_specific')
    _create_user(auth_client, name)
    resp = auth_client.post('/api/admin/access', json={
        'username': name, 'password': 'pass1234', 'role': 'user',
    })
    assert resp.status_code == 400, resp.text
    assert resp.json()['error'] == 'user_exists'


def test_create_user_allows_reusing_a_freed_username(auth_client):
    """Освобождённое имя снова доступно (проверка не блокирует легитимный recreate)."""
    name = _uniq('freed')
    u = _create_user(auth_client, name)
    assert auth_client.delete(f'/api/admin/access/{u["id"]}').status_code == 200
    assert _create_user(auth_client, name)['id'] != u['id']


def test_duplicate_username_error_is_snake_case(auth_client):
    """Дубликат имени → 400 со snake_case-кодом, без str(sqlite3) в ответе.

    RED-баг: `except Exception as e: {'error': str(e)}` отдавал клиенту
    «UNIQUE constraint failed: users.username» — раскрытие схемы БД и
    нарушение конвенции `__init__.py:402`.
    """
    name = _uniq('dupe')
    _create_user(auth_client, name)
    resp = auth_client.post('/api/admin/access', json={
        'username': name, 'password': 'pass1234', 'role': 'user',
    })
    assert resp.status_code == 400, resp.text
    err = resp.json().get('error')
    assert isinstance(err, str)
    assert err == err.lower(), f'ошибка не snake_case: {err!r}'
    assert 'constraint' not in err.lower(), f'внутренняя строка утекла: {err!r}'
    assert 'users' not in err.lower(), f'имя таблицы утекло: {err!r}'


# ── Позитивные проверки: что РЕАЛЬНО работает ──────────────────────────────


def test_create_user_persists_and_is_visible(auth_client):
    """POST /api/admin/access РЕАЛЬНО пишет в БД (а не возвращает ok в пустоту)."""
    name = _uniq('persisted')
    u = _create_user(auth_client, name, role='moderator')
    assert u['role'] == 'moderator'
    assert json.loads(u['permissions'])['tag'] is True

    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        row = conn.execute(
            'SELECT role, permissions FROM users WHERE username = ?', [name],
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, 'пользователь не попал в БД'
    assert row[0] == 'moderator'
    assert json.loads(row[1])['tag'] is True


def test_set_role_persists_to_db(auth_client):
    """POST role реально коммитит."""
    u = _create_user(auth_client, _uniq('role_commit'), role='user')
    resp = auth_client.post(f'/api/admin/access/{u["id"]}/role', json={'role': 'moderator'})
    assert resp.status_code == 200, resp.text

    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        role = conn.execute(
            'SELECT role FROM users WHERE id = ?', [u['id']],
        ).fetchone()[0]
    finally:
        conn.close()
    assert role == 'moderator'


def test_set_password_persists_and_old_password_stops_working(auth_client):
    """POST password реально меняет хеш (проверка через логин, не только 200)."""
    name = _uniq('pw_really')
    u = _create_user(auth_client, name, password='oldpass123')
    resp = auth_client.post(
        f'/api/admin/access/{u["id"]}/password', json={'password': 'newpass123'},
    )
    assert resp.status_code == 200, resp.text

    auth_client.post('/api/logout')
    assert auth_client.post('/api/login', json={'username': name, 'password': 'oldpass123'}).status_code == 401
    assert auth_client.post('/api/login', json={'username': name, 'password': 'newpass123'}).status_code == 200


def test_delete_user_really_removes_row(auth_client):
    """DELETE реально удаляет строку и освобождает username."""
    name = _uniq('to_be_deleted')
    u = _create_user(auth_client, name)
    resp = auth_client.delete(f'/api/admin/access/{u["id"]}')
    assert resp.status_code == 200, resp.text

    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        row = conn.execute('SELECT id FROM users WHERE id = ?', [u['id']],).fetchone()
    finally:
        conn.close()
    assert row is None, 'строка осталась в БД'

    again = _create_user(auth_client, name)
    assert again['id'] != u['id']


def test_delete_protects_admin_and_god(auth_client):
    """DELETE не даёт снести admin/god (легаси-поведение, регресс-щит)."""
    admin_id = _row_id('admin')
    assert auth_client.delete(f'/api/admin/access/{admin_id}').status_code == 400


def test_reset_2fa_really_clears_secret_and_codes(auth_client):
    """POST reset-2fa РЕАЛЬНО чистит totp_secret/recovery_codes (а не ok в пустоту)."""
    uid = _create_user(auth_client, _uniq('twofa'), role='user')['id']
    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        conn.execute(
            'UPDATE users SET totp_enabled = 1, totp_secret = ?, recovery_codes = ? '
            'WHERE id = ?',
            ['JBSWY3DPEHPK3PXP', 'hashed-code', uid],
        )
        conn.commit()
    finally:
        conn.close()

    resp = auth_client.post(f'/api/admin/users/{uid}/reset-2fa')
    assert resp.status_code == 200, resp.text

    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        row = conn.execute(
            'SELECT totp_enabled, totp_secret, recovery_codes FROM users WHERE id = ?', [uid],
        ).fetchone()
    finally:
        conn.close()
    assert row == (0, None, None), f'2FA не сброшена в БД: {row!r}'


def test_reset_2fa_on_god_refused(auth_client):
    """Сброс 2FA у god запрещён (регресс-щит)."""
    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        god_name = _uniq('god_2fa_owner')
        conn.execute(
            'INSERT INTO users (username, password_hash, role, totp_enabled, totp_secret) '
            'VALUES (?, ?, ?, 1, ?)',
            [god_name, 'x', 'god', 'JBSWY3DPEHPK3PXP'],
        )
        conn.commit()
        god_id = conn.execute('SELECT id FROM users WHERE username = ?', [god_name],).fetchone()[0]
    finally:
        conn.close()
    try:
        resp = auth_client.post(f'/api/admin/users/{god_id}/reset-2fa')
        assert resp.status_code == 400
        assert resp.json().get('error') == 'cannot_modify_god_account'
    finally:
        conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
        try:
            conn.execute('DELETE FROM users WHERE id = ?', [god_id])
            conn.commit()
        finally:
            conn.close()


def test_dashboard_and_metrics_and_users_list_work(auth_client):
    """GET dashboard/metrics/access отвечают 200 и с ожидаемыми ключами."""
    dash = auth_client.get('/api/admin/dashboard')
    assert dash.status_code == 200, dash.text
    for key in ('files_total', 'comics_total', 'db_size', 'files_by_type', 'sources'):
        assert key in dash.json(), key

    met = auth_client.get('/api/admin/metrics')
    assert met.status_code == 200, met.text
    assert isinstance(met.json(), dict)

    users = auth_client.get('/api/admin/access')
    assert users.status_code == 200, users.text
    assert any(u['username'] == 'admin' for u in users.json()['users'])


def test_backends_status_reports_every_backend(auth_client):
    """GET /api/admin/backends/status возвращает bool по каждому бэкенду."""
    resp = auth_client.get('/api/admin/backends/status')
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body, 'пустой ответ'
    assert all(isinstance(v, bool) for v in body.values()), body


# ── D. Аутентификация всех admin-эндпоинтов ────────────────────────────────


@pytest.mark.parametrize('method,path,payload', [
    ('POST', '/api/admin/access', {'username': 'x_unauth', 'password': 'pass1234', 'role': 'user'}),
    ('GET', '/api/admin/access', None),
    ('POST', '/api/admin/access/1/role', {'role': 'admin'}),
    ('POST', '/api/admin/access/1/password', {'password': 'pass1234'}),
    ('DELETE', '/api/admin/access/1', None),
    ('POST', '/api/admin/users/1/reset-2fa', None),
    ('POST', '/api/admin/role-presets', {'presets': {'user': []}}),
    ('GET', '/api/admin/role-presets', None),
    ('GET', '/api/admin/dashboard', None),
    ('GET', '/api/admin/metrics', None),
    ('GET', '/api/admin/backends/status', None),
    ('GET', '/api/admin/plugins', None),
    ('POST', '/api/admin/plugins/x/toggle', None),
    ('GET', '/api/admin/plugin-credentials', None),
])
def test_admin_endpoints_reject_anonymous(client, method, path, payload):
    """Ни один admin-эндпоинт не должен отвечать 2xx анонимно."""
    resp = getattr(client, method.lower())(path, json=payload) if payload is not None \
        else getattr(client, method.lower())(path)
    assert resp.status_code in (401, 403), f'{method} {path} -> {resp.status_code} {resp.text}'


@pytest.mark.parametrize('method,path,payload', [
    ('POST', '/api/admin/access', {'username': 'x_plain', 'password': 'pass1234', 'role': 'admin'}),
    ('DELETE', '/api/admin/access/1', None),
    ('GET', '/api/admin/plugins', None),
    ('GET', '/api/admin/plugin-credentials', None),
    ('GET', '/api/admin/backends/status', None),
])
def test_admin_endpoints_reject_non_admin_user(user_client, method, path, payload):
    """Обычный user (не admin) не должен проходить admin-гейт."""
    resp = getattr(user_client, method.lower())(path, json=payload) if payload is not None \
        else getattr(user_client, method.lower())(path)
    assert resp.status_code in (401, 403), f'{method} {path} -> {resp.status_code} {resp.text}'


def test_known_perms_unchanged():
    """НаборKNOWN_PERMS не сдвинут (регресс-щит для фикстур)."""
    assert list(KNOWN_PERMS) == [
        'view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin',
    ]
