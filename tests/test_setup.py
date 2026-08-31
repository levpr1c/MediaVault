"""D5: first-run /setup page — god account creation + deployment/media_dir/API keys.

Контракт D5 (план post-b-fixes-permissions-setup, todo D5):
- пользователей нет → ВСЕ страницы (кроме /setup, /api/*, /static/*, /metrics,
  /thumbs/*) уходят на /setup (303); /login тоже;
- POST /setup создаёт ЕДИНСТВЕННЫЙ god-аккаунт (D7: god не назначается через
  admin API), сохраняет deployment/media_dir/credentials в settings.json;
- после setup gate _has_users() закрывается: /setup → 303 /login, остальное →
  /login; повторный POST /setup → 404.

Изоляция: conftest сидит на ОБЩЕЙ БД с seed-админом. Здесь — снимок users до
теста, DELETE FROM (без DROP TABLE, правило проекта) + VACUUM, в teardown
возвращаем пользователей как было и снимаем/возвращаем настройки (паттерн
test_account._restore_app_settings).
"""

import contextlib
import json
import os
import sqlite3

import pytest

from app import state as _app_state
from app.auth import _invalidate_users_cache
from app.config import _DB_PATH, SETTINGS_FILE


@pytest.fixture(autouse=True)
def _empty_users_and_restore_settings():
    """Обнуляем users + снимаем настройки перед тестом, восстанавливаем после.

    /setup работает только при нуле пользователей, а conftest seed-ит admin.
    _invalidate_users_cache() обязателен: _has_users() кэшируется на уровне модуля.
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
    follow = overrides.pop('follow_redirects', None)
    payload = {
        'username': 'god',
        'password': 'godpass1',
        'deployment': 'personal',
        'media_dir': '',
        'credentials': {},
        **overrides,
    }
    kwargs = {'json': payload}
    if follow is not None:
        kwargs['follow_redirects'] = follow
    return client.post('/setup', **kwargs)


def test_setup_page_renders_when_no_users(client):
    resp = client.get('/setup')
    assert resp.status_code == 200
    # Standalone portal bundle (E1): контейнер #mv-setup + собранный portal.js.
    assert 'id="mv-setup"' in resp.text
    assert '/static/dist/portal/assets/portal.js' in resp.text
    # Легаси больше не подключается: ни base.css, ни data-i18n.
    assert '/static/css/base.css' not in resp.text
    assert 'data-i18n=' not in resp.text


def test_no_users_redirects_everywhere_to_setup(client):
    # TestClient follows redirects by default — disable to assert the 303 itself.
    for path in ('/', '/login', '/mediavault/', '/settings', '/comics'):
        resp = client.get(path, follow_redirects=False)
        assert resp.status_code == 303, path
        assert resp.headers['location'] == '/setup', path
    resp = client.get('/setup')
    assert resp.status_code == 200
    resp = client.get('/api/auth_status')
    assert resp.status_code != 303
    assert resp.status_code in (200, 401)


def test_setup_creates_god_and_closes_gate(client):
    resp = _setup(client, media_dir='/tmp/mv-setup-media')
    assert resp.status_code == 200
    assert resp.json() == {'ok': True, 'redirect': '/login'}

    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute(
            'SELECT role, permissions FROM users WHERE username = ?', ('god',)
        ).fetchone()
    finally:
        conn.close()
    assert row is not None
    assert row[0] == 'god'
    assert json.loads(row[1])['admin'] is True

    with open(SETTINGS_FILE) as f:
        saved = json.load(f)
    assert saved['deployment'] == 'personal'
    assert saved['media_dir'] == '/tmp/mv-setup-media'

    resp = client.get('/setup', follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'
    resp = client.get('/', follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'


def test_god_account_can_login_and_reach_admin_api(client):
    assert _setup(client).status_code == 200
    resp = client.post('/api/login', json={'username': 'god', 'password': 'godpass1'})
    assert resp.status_code == 200
    assert resp.json().get('ok') is True
    resp = client.get('/api/settings')
    assert resp.status_code == 200


def test_second_setup_post_rejected(client):
    assert _setup(client).status_code == 200
    # Middleware gate: once users exist, /setup (GET и POST) → 303 /login.
    # 404 'already_setup' в хендлере — defense-in-depth, сквозь middleware недостижим.
    resp = _setup(client, username='god2', password='pass2', follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'


def test_setup_invalid_input_rejected(client):
    resp = _setup(client, password='abc')
    assert resp.status_code == 400
    assert resp.json() == {'error': 'invalid_input'}
    resp = client.post('/setup', json={})
    assert resp.status_code == 400


def test_setup_persists_credentials_and_expands_media_dir(client):
    resp = _setup(
        client,
        deployment='public',
        media_dir='~/mv-setup',
        credentials={
            'rule34': {'uid': 'u1', 'key': 'k1', 'junk': 'x'},
            'joyreactor': {'username': 'jr'},
            'danbooru': {'login': '', 'key': 'dk'},
        },
    )
    assert resp.status_code == 200
    with open(SETTINGS_FILE) as f:
        saved = json.load(f)
    assert saved['deployment'] == 'public'
    assert saved['media_dir'] == os.path.expanduser('~/mv-setup')
    assert saved['credentials']['rule34'] == {'uid': 'u1', 'key': 'k1'}
    assert saved['credentials']['joyreactor'] == {'username': 'jr'}
    assert saved['credentials']['danbooru'] == {'key': 'dk'}
    assert 'junk' not in saved['credentials']['rule34']


def test_setup_accepts_theme_effects_level_and_sets_lang_cookie(client):
    """B1: POST /setup аддитивно принимает theme/effects_level/lang.

    Уровень зажимается в 0..3; lang ('ru') → Set-Cookie mediavault_lang
    на JSONResponse-ответе; theme/effects_level попадают в settings.json.
    """
    resp = _setup(client, theme='light', effects_level=7, lang='ru')
    assert resp.status_code == 200
    assert resp.json() == {'ok': True, 'redirect': '/login'}
    set_cookie = resp.headers.get('set-cookie', '')
    assert 'mediavault_lang=ru' in set_cookie
    assert 'Max-Age=31536000' in set_cookie

    with open(SETTINGS_FILE) as f:
        saved = json.load(f)
    assert saved['theme'] == 'light'
    assert saved['effects_level'] == 3  # 7 зажат в 3


def test_setup_clamps_effects_level_and_rejects_bad_lang(client):
    """B1: effects_level=0 сохраняется; невалидный lang не ставит cookie."""
    resp = _setup(client, effects_level=0, lang='de')
    assert resp.status_code == 200
    set_cookie = resp.headers.get('set-cookie', '')
    assert 'mediavault_lang' not in set_cookie
    with open(SETTINGS_FILE) as f:
        saved = json.load(f)
    assert saved['effects_level'] == 0
