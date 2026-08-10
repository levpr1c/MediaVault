"""D6: account endpoints (set_password / change_username) + settings access for user-role.

Контракт D6 (план post-b-fixes-permissions-setup, todo D6):
- смена имени/пароля доступна ВСЕМ ролям (не admin-only);
- /api/settings GET доступен user-роли (200, раньше 403);
- /api/settings POST: user может менять только косметику
  (_USER_EDITABLE_SETTINGS_KEYS в misc.py: theme/effects/three_bg/browser_cache);
  admin-only поля (media_dir, metrics_*, credentials...) молча отбрасываются.

Покрывает: (a) смена имени user-ролью; (b) смена пароля user-ролью + неверный
current_password → 403; (c) неавторизованный → 401; (d) user не меняет media_dir,
но меняет theme; (e) GET /api/settings для user-роли → 200.
"""

import contextlib
import os
import sqlite3

import pytest
from werkzeug.security import generate_password_hash

from app import state as _app_state
from app.config import _DB_PATH, SETTINGS_FILE


@pytest.fixture(autouse=True)
def _restore_app_settings():
    """Снимок/восстановление глобальных настроек (D6 learnings).

    test_account.py идёт ПЕРВЫМ по алфавиту. POST /api/settings внутри
    хендлера делает _state.settings = load_settings(), читая settings FILE
    (изначально отсутствует → defaults, media_dir=''), — это затирает
    in-memory media_dir из conftest, на который опираются comics/metrics/
    security-тесты ниже по алфавиту. Снимаем и возвращаем и память, и файл.
    """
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


def _insert_user(username: str, password: str, role: str) -> None:
    """INSERT OR IGNORE пользователя в общую тестовую БД (паттерн conftest/test_settings_metrics)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            "INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)",
            [username, generate_password_hash(password), role],
        )
        conn.commit()
    finally:
        conn.close()


def _login(client, username: str, password: str):
    resp = client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, f'{username} login failed: {resp.text}'
    return resp


def test_user_can_change_own_username(client):
    """(a) смена имени под user-ролью: POST /api/account/change_username → ok.

    Отдельный пользователь (не 'regular') — чтобы переименование не сломало
    другие тесты, логинящиеся как 'regular'.
    """
    _insert_user('acct_d6_user', 'pass123', 'user')
    _login(client, 'acct_d6_user', 'pass123')

    resp = client.post('/api/account/change_username', json={'username': 'acct_d6_renamed', 'password': 'pass123'})
    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    # сессия обновлена
    status = client.get('/api/auth_status').json()
    assert status['username'] == 'acct_d6_renamed'

    # вход под новым именем с тем же паролем работает (DB-персист)
    client.post('/api/logout')
    new_login = client.post('/api/login', json={'username': 'acct_d6_renamed', 'password': 'pass123'})
    assert new_login.status_code == 200


def test_user_can_change_own_password(client):
    """(b) смена пароля под user-ролью: верный current_password → ok, вход новым паролем."""
    _insert_user('acct_d6_pw', 'pass123', 'user')
    _login(client, 'acct_d6_pw', 'pass123')

    resp = client.post('/api/set_password', json={'current_password': 'pass123', 'password': 'newpass456'})
    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    # старый пароль больше не работает, новый — работает
    client.post('/api/logout')
    assert client.post('/api/login', json={'username': 'acct_d6_pw', 'password': 'pass123'}).status_code == 401
    assert client.post('/api/login', json={'username': 'acct_d6_pw', 'password': 'newpass456'}).status_code == 200


def test_set_password_wrong_current_returns_403(client):
    """(b) неверный current_password → 403 wrong_password."""
    _insert_user('acct_d6_pw2', 'pass123', 'user')
    _login(client, 'acct_d6_pw2', 'pass123')

    resp = client.post('/api/set_password', json={'current_password': 'wrong', 'password': 'newpass456'})
    assert resp.status_code == 403
    assert resp.json()['error'] == 'wrong_password'


def test_account_endpoints_require_auth(client):
    """(c) неавторизованный → 401 и на set_password, и на change_username."""
    resp = client.post('/api/set_password', json={'current_password': 'x', 'password': 'newpass456'})
    assert resp.status_code == 401
    # http_exception_handler превращает detail-dict в str: "{'error': 'auth_required'}"
    assert 'auth_required' in resp.json()['error']

    resp = client.post('/api/account/change_username', json={'username': 'hacker', 'password': 'x'})
    assert resp.status_code == 401
    assert 'auth_required' in resp.json()['error']


def test_user_settings_post_filters_admin_only_fields(user_client):
    """(d) user POST /api/settings: media_dir отброшен, theme применён.

    Медиа-директория в settings.json может быть '' (тесты не изолированы) —
    поэтому сравниваем ДО/ПОСЛЕ, а не с абсолютным значением.
    """
    before = user_client.get('/api/settings').json()
    media_before = before.get('media_dir', '')

    resp = user_client.post('/api/settings', json={'media_dir': '/tmp/evil-mediavault', 'theme': 'light'})
    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    after = user_client.get('/api/settings').json()
    assert after['media_dir'] == media_before, 'admin-only поле media_dir не должно меняться'
    assert after['theme'] == 'light', 'косметическое поле theme должно примениться'


def test_user_can_get_settings(user_client):
    """(e) GET /api/settings доступен user-роли (D6: admin-гейт снят)."""
    resp = user_client.get('/api/settings')
    assert resp.status_code == 200
    assert 'theme' in resp.json()
