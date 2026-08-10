"""D4: permissions-редактор пользователей (tests/test_permissions.py).

Проверяет:
1. Пресеты ролей: POST role без permissions → admin=все 6, moderator=view/search/download/tag,
   user=view; god=все 6 (карта пресетов).
2. Переопределение чекбоксов: POST role + permissions → сохраняется кастомный набор,
   неизвестные права отбрасываются, некорректный ввод → 400 invalid_permissions.
3. Запрет снятия GOD: set_role на god → 400 cannot_change_god_role (D7-контракт не ослаблен).
4. download-гейт на уровне has_permission(): user без download → False. Сам эндпоинт-гейт
   403 на Search повесит D1 — здесь проверяется уровень валидации (hasPerm-зеркало).
"""

import json
import sqlite3
import sys

from werkzeug.security import generate_password_hash

from app.routes.admin import (
    KNOWN_PERMS,
    ROLE_PRESETS,
    has_permission,
    normalize_permissions,
    preset_permissions,
)

_APP_CONFIG = sys.modules['app.config']


def _create_user(auth_client, username: str, role: str, password: str = 'pass1234') -> dict:
    resp = auth_client.post('/api/admin/users', json={
        'username': username, 'password': password, 'role': role,
    })
    assert resp.status_code == 200, resp.text
    users = auth_client.get('/api/admin/users').json()['users']
    return next(u for u in users if u['username'] == username)


def _get_user(auth_client, user_id: int) -> dict:
    users = auth_client.get('/api/admin/users').json()['users']
    return next(u for u in users if u['id'] == user_id)


def _insert_god_user(username: str, password: str) -> int:
    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        conn.execute(
            'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'god'],
        )
        conn.commit()
        row = conn.execute('SELECT id FROM users WHERE username = ?', [username]).fetchone()
        return int(row[0])
    finally:
        conn.close()


# ── Пресеты ролей ─────────────────────────────────────────────────────


def test_role_presets_map():
    """Карта пресетов соответствует спеке D4: GOD=все, admin=все, moderator=4, user=view."""
    assert list(KNOWN_PERMS) == ['view', 'search', 'download', 'tag', 'comics', 'admin']
    assert ROLE_PRESETS['god'] == list(KNOWN_PERMS)
    assert ROLE_PRESETS['admin'] == list(KNOWN_PERMS)
    assert ROLE_PRESETS['moderator'] == ['view', 'search', 'download', 'tag']
    assert ROLE_PRESETS['user'] == ['view']


def test_creation_applies_role_preset(auth_client):
    """Создание юзера без permissions → пресет по роли сохраняется."""
    expected = {
        'admin': {'view': True, 'search': True, 'download': True, 'tag': True, 'comics': True, 'admin': True},
        'moderator': {'view': True, 'search': True, 'download': True, 'tag': True},
        'user': {'view': True},
    }
    for role, want in expected.items():
        u = _create_user(auth_client, f'preset_{role}', role)
        assert u['role'] == role
        assert json.loads(u['permissions']) == want, role


def test_set_role_without_permissions_applies_preset(auth_client):
    """Смена роли без permissions → permissions перезаполняются пресетом новой роли."""
    u = _create_user(auth_client, 'preset_switcher', 'user')
    assert json.loads(u['permissions']) == {'view': True}

    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={'role': 'moderator'})
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert updated['role'] == 'moderator'
    assert json.loads(updated['permissions']) == {
        'view': True, 'search': True, 'download': True, 'tag': True,
    }


# ── Переопределение чекбоксов ─────────────────────────────────────────


def test_manual_permissions_override_preset(auth_client):
    """Ручная правка чекбоксов (полный набор) сохраняется поверх пресета роли."""
    u = _create_user(auth_client, 'custom_perms', 'user')
    custom = {
        'view': True, 'search': True, 'download': False,
        'tag': True, 'comics': False, 'admin': False,
    }
    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={
        'role': 'moderator', 'permissions': custom,
    })
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert updated['role'] == 'moderator'
    assert json.loads(updated['permissions']) == custom


def test_unknown_permissions_are_stripped(auth_client):
    """Неизвестные права отбрасываются, известные сохраняются (валидация 6 прав)."""
    u = _create_user(auth_client, 'unknown_perm', 'user')
    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={
        'role': 'admin',
        'permissions': {'view': True, 'hack': True, 'owner': False},
    })
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert json.loads(updated['permissions']) == {'view': True}


def test_invalid_permissions_input_400(auth_client):
    """Некорректный permissions (не JSON) → 400 invalid_permissions, юзер не тронут."""
    u = _create_user(auth_client, 'bad_perm_input', 'user')
    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={
        'role': 'admin', 'permissions': 'not-json{{{',
    })
    assert resp.status_code == 400
    assert resp.json().get('error') == 'invalid_permissions'

    assert _get_user(auth_client, u['id'])['role'] == 'user'


def test_normalize_permissions_roundtrip_preserves_json_string():
    """JSON-строка из API проходит round-trip без потерь (D7-контракт)."""
    raw = '{"view": true, "tag": true}'
    assert normalize_permissions(raw) == raw
    assert normalize_permissions(['view', 'search']) == '{"view": true, "search": true}'
    assert normalize_permissions({'view': True, 'hack': True}) == '{"view": true}'
    assert normalize_permissions(42) is None


# ── Запрет снятия GOD ─────────────────────────────────────────────────


def test_god_role_cannot_be_demoted_via_role_endpoint(auth_client):
    """Роль god нельзя снять через role-эндпоинт (400, god на месте)."""
    god_id = _insert_god_user('god_d4_owner', 'godpass123')

    resp = auth_client.post(f'/api/admin/users/{god_id}/role', json={
        'role': 'user', 'permissions': {'view': True},
    })
    assert resp.status_code == 400
    assert resp.json().get('error') == 'cannot_change_god_role'

    users = auth_client.get('/api/admin/users').json()['users']
    god = next(u for u in users if u['id'] == god_id)
    assert god['role'] == 'god'


def test_god_role_still_not_assignable(auth_client):
    """god не присваивается ни при создании, ни через role (D7 не ослаблен)."""
    resp = auth_client.post('/api/admin/users', json={
        'username': 'wannabe_god_d4', 'password': 'pass1234', 'role': 'god',
    })
    assert resp.status_code == 400
    assert resp.json().get('error') == 'god_role_not_assignable'

    u = _create_user(auth_client, 'plain_d4', 'user')
    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={'role': 'god'})
    assert resp.status_code == 400
    assert resp.json().get('error') == 'god_role_not_assignable'


def test_moderator_role_is_assignable(auth_client):
    """moderator — легальная роль через API (создание и смена)."""
    u = _create_user(auth_client, 'moderator_d4', 'moderator')
    assert u['role'] == 'moderator'

    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={'role': 'user'})
    assert resp.status_code == 200
    assert _get_user(auth_client, u['id'])['role'] == 'user'


# ── download-гейт (уровень hasPerm/валидации; эндпоинт — D1) ───────────


def test_download_permission_gate_level(auth_client):
    """403-гейт download повесит D1; здесь проверяется его основа — has_permission().

    user без download → запрещён; moderator/admin/god → разрешён; явное false
    в permissions приоритетнее роли.
    """
    u = _create_user(auth_client, 'no_download', 'user')
    assert has_permission(u['role'], u['permissions'], 'download') is False
    assert has_permission(u['role'], u['permissions'], 'view') is True

    assert has_permission('moderator', preset_permissions('moderator'), 'download') is True
    assert has_permission('admin', None, 'download') is True
    assert has_permission('god', None, 'download') is True
    assert has_permission(None, None, 'download') is False


def test_explicit_false_download_wins_over_role(auth_client):
    """Явный false в permissions перебивает пресет роли (admin без download → False)."""
    u = _create_user(auth_client, 'explicit_false', 'admin')
    resp = auth_client.post(f"/api/admin/users/{u['id']}/role", json={
        'role': 'admin',
        'permissions': {'view': True, 'download': False},
    })
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert has_permission('admin', updated['permissions'], 'download') is False
    assert has_permission('admin', updated['permissions'], 'view') is True


# ── D1: эндпоинт-гейт download (бэкенд) ────────────────────────────────


def test_download_endpoint_user_403(user_client):
    """D1: user без download → 403 на download-эндпоинтах.

    check-manga-dir — сеть не трогает (только fs + DB), поэтому гейт
    проверяется на нём без моков: user-роль отклоняется до бизнес-логики.
    """
    resp = user_client.get('/api/content-mgmt/search/check-manga-dir?gid=1')
    assert resp.status_code == 403

    resp = user_client.post('/api/content-mgmt/search/download-async', json={})
    assert resp.status_code == 403

    resp = user_client.post('/api/content-mgmt/search/download-manga', json={})
    assert resp.status_code == 403


def test_download_endpoint_admin_200(auth_client):
    """D1: admin → 200 на download-эндпоинте (право download из пресета роли)."""
    resp = auth_client.get('/api/content-mgmt/search/check-manga-dir?gid=1')
    assert resp.status_code == 200
    assert 'exists' in resp.json()


def test_search_endpoint_user_not_forbidden(user_client):
    """D1: поиск открыт для user (кнопки скачивания скрыты на фронте, API доступен).

    Эндпоинт вернёт ошибку поиска/пустой результат без сети — важно, что
    НЕ 403: user может искать, но не скачивать.
    """
    resp = user_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code != 403
