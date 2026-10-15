"""Permissions model (8 perms): presets, gates, role-presets API, auth_status.

Проверяет:
1. Пресеты ролей: 8 прав (view, comics, search, settings, tag, comics-edit, download, admin).
   god/admin=8, moderator=7 (без admin), user=4 (view, comics, search, settings).
2. Переопределение чекбоксов: POST role + permissions → сохраняется кастомный набор,
   неизвестные права отбрасываются, некорректный ввод → 400 invalid_permissions.
3. Запрет снятия GOD: set_role на god → 400 cannot_change_god_role.
4. download-гейт: user без download → False (has_permission).
5. Search API 403/200: гейт search на /api/content-mgmt/search.
6. GUI page 403: /mediavault/search → 403 без search; / → 403 без view.
7. Композитный гейт /content-mgmt/: require_any_permission('tag', 'comics-edit').
8. /settings гейт: 403 без settings.
9. /api/auth_status: role + permissions; open-access → authenticated True, password_set False.
10. Role-presets API: GET/POST, god immutable, admin forced, unknown filtered/discarded.
11. Effective presets: после POST has_permission отражает изменения.
"""

import json
import sqlite3
import sys

from werkzeug.security import generate_password_hash

import app.auth as auth_mod
from app.auth import _invalidate_users_cache
from app.routes.admin import (
    KNOWN_PERMS,
    ROLE_PRESETS,
    has_permission,
    normalize_permissions,
    preset_permissions,
)

_APP_CONFIG = sys.modules['app.config']


# ── Helpers ────────────────────────────────────────────────────────────────


def _create_user(auth_client, username: str, role: str, password: str = 'pass1234') -> dict:
    resp = auth_client.post('/api/admin/access', json={
        'username': username, 'password': password, 'role': role,
    })
    assert resp.status_code == 200, resp.text
    users = auth_client.get('/api/admin/access').json()['users']
    return next(u for u in users if u['username'] == username)


def _get_user(auth_client, user_id: int) -> dict:
    users = auth_client.get('/api/admin/access').json()['users']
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


def _create_user_with_perms(auth_client, username: str, role: str,
                            perms: list[str] | dict[str, bool],
                            password: str = 'pass1234') -> dict:
    """Create user and set specific permissions via role endpoint.

    perms: list → all True; dict → explicit True/False per perm.
    Dict form is needed to explicitly block perms in the role preset
    (e.g. {'view': True, 'search': False} blocks search for user role).
    """
    u = _create_user(auth_client, username, role, password=password)
    if isinstance(perms, list):
        perms_dict: dict[str, bool] = {p: True for p in perms}
    else:
        perms_dict = perms
    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={
        'role': role, 'permissions': perms_dict,
    })
    assert resp.status_code == 200, resp.text
    return _get_user(auth_client, u['id'])


def _login_as(auth_client, username: str, password: str = 'pass1234'):
    """Logout current user and login as the given user (same client)."""
    auth_client.post('/api/logout')
    resp = auth_client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True
    return auth_client


# ── Пресеты ролей (3 обновлённых) ─────────────────────────────────────────


def test_role_presets_map():
    """Карта пресетов: 8 прав, god/admin=8, moderator=7, user=4."""
    assert list(KNOWN_PERMS) == [
        'view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin',
    ]
    assert ROLE_PRESETS['god'] == list(KNOWN_PERMS)
    assert ROLE_PRESETS['admin'] == list(KNOWN_PERMS)
    assert ROLE_PRESETS['moderator'] == [
        'view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download',
    ]
    assert ROLE_PRESETS['user'] == ['view', 'comics', 'search', 'settings']


def test_creation_applies_role_preset(auth_client):
    """Создание юзера без permissions → пресет 8-прав модели сохраняется."""
    expected = {
        'admin': {p: True for p in KNOWN_PERMS},
        'moderator': {p: True for p in ROLE_PRESETS['moderator']},
        'user': {p: True for p in ROLE_PRESETS['user']},
    }
    for role, want in expected.items():
        u = _create_user(auth_client, f'preset_{role}', role)
        assert u['role'] == role
        assert json.loads(u['permissions']) == want, role


def test_set_role_without_permissions_applies_preset(auth_client):
    """Смена роли без permissions → permissions перезаполняются пресетом новой роли."""
    u = _create_user(auth_client, 'preset_switcher', 'user')
    assert json.loads(u['permissions']) == {p: True for p in ROLE_PRESETS['user']}

    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={'role': 'moderator'})
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert updated['role'] == 'moderator'
    assert json.loads(updated['permissions']) == {p: True for p in ROLE_PRESETS['moderator']}


# ── Переопределение чекбоксов (без изменений) ─────────────────────────────


def test_manual_permissions_override_preset(auth_client):
    """Ручная правка чекбоксов (полный набор) сохраняется поверх пресета роли."""
    u = _create_user(auth_client, 'custom_perms', 'user')
    custom = {
        'view': True, 'search': True, 'download': False,
        'tag': True, 'comics': False, 'admin': False,
    }
    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={
        'role': 'moderator', 'permissions': custom,
    })
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert updated['role'] == 'moderator'
    assert json.loads(updated['permissions']) == custom


def test_unknown_permissions_are_stripped(auth_client):
    """Неизвестные права отбрасываются, известные сохраняются (валидация 8 прав)."""
    u = _create_user(auth_client, 'unknown_perm', 'user')
    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={
        'role': 'admin',
        'permissions': {'view': True, 'hack': True, 'owner': False},
    })
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert json.loads(updated['permissions']) == {'view': True}


def test_invalid_permissions_input_400(auth_client):
    """Некорректный permissions (не JSON) → 400 invalid_permissions, юзер не тронут."""
    u = _create_user(auth_client, 'bad_perm_input', 'user')
    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={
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


# ── Запрет снятия GOD (без изменений) ─────────────────────────────────────


def test_god_role_cannot_be_demoted_via_role_endpoint(auth_client):
    """Роль god нельзя снять через role-эндпоинт (400, god на месте)."""
    god_id = _insert_god_user('god_d4_owner', 'godpass123')

    resp = auth_client.post(f'/api/admin/access/{god_id}/role', json={
        'role': 'user', 'permissions': {'view': True},
    })
    assert resp.status_code == 400
    assert resp.json().get('error') == 'cannot_change_god_role'

    users = auth_client.get('/api/admin/access').json()['users']
    god = next(u for u in users if u['id'] == god_id)
    assert god['role'] == 'god'


def test_god_role_still_not_assignable(auth_client):
    """god не присваивается ни при создании, ни через role (D7 не ослаблен)."""
    resp = auth_client.post('/api/admin/access', json={
        'username': 'wannabe_god_d4', 'password': 'pass1234', 'role': 'god',
    })
    assert resp.status_code == 400
    assert resp.json().get('error') == 'god_role_not_assignable'

    u = _create_user(auth_client, 'plain_d4', 'user')
    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={'role': 'god'})
    assert resp.status_code == 400
    assert resp.json().get('error') == 'god_role_not_assignable'


def test_moderator_role_is_assignable(auth_client):
    """moderator — легальная роль через API (создание и смена)."""
    u = _create_user(auth_client, 'moderator_d4', 'moderator')
    assert u['role'] == 'moderator'

    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={'role': 'user'})
    assert resp.status_code == 200
    assert _get_user(auth_client, u['id'])['role'] == 'user'


# ── download-гейт (без изменений) ─────────────────────────────────────────


def test_download_permission_gate_level(auth_client):
    """has_permission(): user без download → False; moderator/admin/god → True."""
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
    resp = auth_client.post(f"/api/admin/access/{u['id']}/role", json={
        'role': 'admin',
        'permissions': {'view': True, 'download': False},
    })
    assert resp.status_code == 200

    updated = _get_user(auth_client, u['id'])
    assert has_permission('admin', updated['permissions'], 'download') is False
    assert has_permission('admin', updated['permissions'], 'view') is True


def test_download_endpoint_user_403(user_client):
    """D1: user без download → 403 на download-эндпоинтах."""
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
    """D1: поиск открыт для user (user preset содержит 'search')."""
    resp = user_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code != 403


# ── NEW: Search API 403/200 по search-гейту (2 теста) ────────────────────


def test_search_api_403_without_search_perm(auth_client):
    """Юзер без 'search' → 403 на /api/content-mgmt/search."""
    # Явный непустой набор прав авторитетен: отсутствующий ключ = False.
    # Раньше для блокировки 'search' приходилось писать search=False явно —
    # иначе has_permission откатывался к пресету роли и выдавал 'search'.
    _create_user_with_perms(auth_client, 'no_search_api', 'user', {'view': True, 'search': False})
    _login_as(auth_client, 'no_search_api')

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 403


def test_search_api_200_with_search_perm(auth_client):
    """Юзер с 'search' → НЕ 403 на /api/content-mgmt/search."""
    _create_user_with_perms(auth_client, 'has_search_api', 'user', {'view': True, 'search': True})
    _login_as(auth_client, 'has_search_api')

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code != 403


# ── NEW: GUI page 403 по правам (2 теста) ─────────────────────────────────


def test_gui_search_page_403_without_search(auth_client):
    """Юзер без 'search' → 403 на /mediavault/search."""
    _create_user_with_perms(auth_client, 'no_search_gui', 'user', {'view': True, 'search': False})
    _login_as(auth_client, 'no_search_gui')

    resp = auth_client.get('/mediavault/search')
    assert resp.status_code == 403


def test_gui_index_page_403_without_view(auth_client):
    """Юзер без 'view' → 403 на /."""
    _create_user_with_perms(auth_client, 'no_view_gui', 'user', {'view': False})
    _login_as(auth_client, 'no_view_gui')

    resp = auth_client.get('/')
    assert resp.status_code == 403


def test_gui_gallery_vue_page_200_with_view(auth_client):
    """Юзер с 'view' → 200 на /mediavault/gallery-vue."""
    _create_user_with_perms(auth_client, 'has_view_gallery', 'user', ['view'])
    _login_as(auth_client, 'has_view_gallery')

    resp = auth_client.get('/mediavault/gallery-vue')
    assert resp.status_code == 200


def test_gui_gallery_vue_page_403_without_view(auth_client):
    """Юзер без 'view' → 403 на /mediavault/gallery-vue."""
    _create_user_with_perms(auth_client, 'no_view_gallery', 'user', {'view': False})
    _login_as(auth_client, 'no_view_gallery')

    resp = auth_client.get('/mediavault/gallery-vue')
    assert resp.status_code == 403


# ── NEW: Композитный гейт /content-mgmt/ + require_any_permission (3 теста)


def test_composite_gate_cm_with_tag(auth_client):
    """Юзер с 'tag' → 200 на /content-mgmt/ (require_any_permission)."""
    _create_user_with_perms(auth_client, 'tag_user', 'user', ['view', 'tag'])
    _login_as(auth_client, 'tag_user')

    resp = auth_client.get('/content-mgmt/')
    assert resp.status_code == 200


def test_composite_gate_cm_with_comics_edit(auth_client):
    """Юзер с 'comics-edit' → 200 на /content-mgmt/ (require_any_permission)."""
    _create_user_with_perms(auth_client, 'comics_edit_user', 'user', ['view', 'comics-edit'])
    _login_as(auth_client, 'comics_edit_user')

    resp = auth_client.get('/content-mgmt/')
    assert resp.status_code == 200


def test_composite_gate_cm_403_without_both(auth_client):
    """Юзер без 'tag' и 'comics-edit' → 403 на /content-mgmt/."""
    _create_user_with_perms(auth_client, 'neither_user', 'user', ['view'])
    _login_as(auth_client, 'neither_user')

    resp = auth_client.get('/content-mgmt/')
    assert resp.status_code == 403


# ── NEW: /settings гейт (1 тест) ──────────────────────────────────────────


def test_settings_gate_403_without_settings(auth_client):
    """Юзер без 'settings' → 403 на /settings."""
    _create_user_with_perms(auth_client, 'no_settings', 'user', {'view': True, 'settings': False})
    _login_as(auth_client, 'no_settings')

    resp = auth_client.get('/settings')
    assert resp.status_code == 403


# ── NEW: /api/auth_status (2 теста) ───────────────────────────────────────


def test_auth_status_returns_role_and_permissions(auth_client):
    """auth_status возвращает role + permissions для авторизованного юзера."""
    _create_user(auth_client, 'status_user', 'moderator')
    _login_as(auth_client, 'status_user')

    resp = auth_client.get('/api/auth_status')
    assert resp.status_code == 200
    data = resp.json()
    assert data['authenticated'] is True
    assert data['password_set'] is True
    assert data['username'] == 'status_user'
    assert data['role'] == 'moderator'
    assert isinstance(data['permissions'], dict)
    assert data['permissions']['view'] is True
    assert 'admin' not in data['permissions']


def test_auth_status_open_access(auth_client):
    """Open-access (нет юзеров) → authenticated True, password_set False."""
    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        rows = conn.execute(
            'SELECT id, username, password_hash, role, permissions, created_at FROM users',
        ).fetchall()
        conn.execute('DELETE FROM users')
        conn.commit()
    finally:
        conn.close()

    auth_mod._has_users_cached = None

    try:
        resp = auth_client.get('/api/auth_status')
        assert resp.status_code == 200
        data = resp.json()
        assert data['authenticated'] is True
        assert data['password_set'] is False
    finally:
        conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
        try:
            for row in rows:
                conn.execute(
                    'INSERT INTO users (id, username, password_hash, role, permissions, created_at) '
                    'VALUES (?, ?, ?, ?, ?, ?)',
                    row,
                )
            conn.commit()
        finally:
            conn.close()
        auth_mod._has_users_cached = None
        _invalidate_users_cache()


# ── NEW: Role-presets API (3 теста) ────────────────────────────────────────


def test_role_presets_api_get_effective(auth_client):
    """GET /api/admin/role-presets возвращает effective presets."""
    resp = auth_client.get('/api/admin/role-presets')
    assert resp.status_code == 200
    data = resp.json()
    assert 'presets' in data
    presets = data['presets']
    assert presets['god'] == list(KNOWN_PERMS)
    assert presets['admin'] == list(KNOWN_PERMS)
    assert isinstance(presets['moderator'], list)
    assert isinstance(presets['user'], list)
    # god forced to all 8
    assert len(presets['god']) == len(KNOWN_PERMS)


def test_role_presets_api_post_validates(auth_client):
    """POST role-presets: god immutable, admin forced, unknown filtered, unknown roles discarded."""
    original = auth_client.get('/api/admin/role-presets').json()
    try:
        # god immutable — forced to all KNOWN_PERMS
        resp = auth_client.post('/api/admin/role-presets', json={
            'presets': {'god': ['view']},
        })
        assert resp.status_code == 200
        assert resp.json()['presets']['god'] == list(KNOWN_PERMS)

        # admin forced 'admin' perm
        resp = auth_client.post('/api/admin/role-presets', json={
            'presets': {'admin': ['view']},
        })
        assert resp.status_code == 200
        assert 'admin' in resp.json()['presets']['admin']
        assert 'view' in resp.json()['presets']['admin']

        # unknown perms filtered
        resp = auth_client.post('/api/admin/role-presets', json={
            'presets': {'user': ['view', 'nonexistent_perm']},
        })
        assert resp.status_code == 200
        assert 'nonexistent_perm' not in resp.json()['presets']['user']
        assert 'view' in resp.json()['presets']['user']

        # unknown roles discarded
        resp = auth_client.post('/api/admin/role-presets', json={
            'presets': {'alien': ['view']},
        })
        assert resp.status_code == 200
        assert 'alien' not in resp.json()['presets']
    finally:
        auth_client.post('/api/admin/role-presets', json=original)


def test_role_presets_api_post_saves(auth_client):
    """POST role-presets сохраняет; GET возвращает сохранённое."""
    original = auth_client.get('/api/admin/role-presets').json()
    try:
        resp = auth_client.post('/api/admin/role-presets', json={
            'presets': {'moderator': ['view', 'tag']},
        })
        assert resp.status_code == 200
        assert resp.json()['presets']['moderator'] == ['view', 'tag']

        # Verify via GET
        resp = auth_client.get('/api/admin/role-presets')
        assert resp.json()['presets']['moderator'] == ['view', 'tag']
    finally:
        auth_client.post('/api/admin/role-presets', json=original)


# ── NEW: Effective presets в has_permission (1 тест) ───────────────────────


def test_effective_presets_in_has_permission(auth_client):
    """После POST role-presets has_permission отражает изменения."""
    original = auth_client.get('/api/admin/role-presets').json()
    try:
        # Moderator default: has 'tag'
        assert has_permission('moderator', None, 'tag') is True

        # Change moderator preset to remove 'tag'
        resp = auth_client.post('/api/admin/role-presets', json={
            'presets': {
                'moderator': ['view', 'comics', 'search', 'settings', 'comics-edit', 'download'],
            },
        })
        assert resp.status_code == 200

        # Now has_permission should reflect the change
        assert has_permission('moderator', None, 'tag') is False
        assert has_permission('moderator', None, 'view') is True
        assert has_permission('moderator', None, 'download') is True
    finally:
        auth_client.post('/api/admin/role-presets', json=original)
