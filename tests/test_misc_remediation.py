"""F-1/F-4/F-15/F-17/F-21 remediation tests for src/app/routes/misc.py.

F-1  (HIGH): GET /api/settings leaked secret_key + API credentials to any
      authenticated user. Fix: non-admin (and anon no-user) get settings with
      secret_key/credentials/plugin_credentials stripped; admin sees full
      settings (the admin API-keys panel reads credentials from this GET).
F-4  (HIGH): /api/nhentai/search + /api/ehentai/gallery were fully open.
      Both were later DELETED (no caller in any SPA); the auth gate they got
      is moot, and the tests now assert the paths are gone (404).
F-15 (LOW):  /setup password min length 4 → 8 (mirrors admin.py:257,341).
F-17 (HIGH): /api/theme + /api/effects + /api/credential_status mutated
      settings.json / leaked credential recon without auth. Fix: require_auth.
F-21 (LOW):  mediavault_lang cookie lacked SameSite/Secure. Fix: SameSite=Lax
      always; Secure when https or session_https_only.

Изоляция: conftest сидит на ОБЩЕЙ БД с seed-админом. Для no-user сценария
(F-1a/F-15/F-21) снимаем снимок users, DELETE FROM + VACUUM, в teardown
возвращаем (паттерн test_setup._empty_users_and_restore_settings).
"""

import json
import sqlite3

from app.auth import _invalidate_users_cache
from app.config import _DB_PATH, SETTINGS_FILE, load_settings, save_settings

_SECRET_KEYS = ('secret_key', 'credentials', 'plugin_credentials')


# ── helpers: no-user snapshot/restore ───────────────────────────────────────


def _snapshot_users():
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
    return rows


def _restore_users(rows):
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


def _assert_no_secrets(data):
    for k in _SECRET_KEYS:
        assert k not in data, f'GET /api/settings must not leak {k}'


# ── F-1: GET /api/settings secret whitelist ────────────────────────────────


def test_settings_get_anon_no_users_strips_secrets(client):
    """(F-1a) no-user open-access gate: anon GET /api/settings → 200, no secrets."""
    rows = _snapshot_users()
    try:
        resp = client.get('/api/settings')
        assert resp.status_code == 200, resp.text
        _assert_no_secrets(resp.json())
    finally:
        _restore_users(rows)


def test_settings_get_regular_user_strips_secrets(user_client):
    """(F-1b) regular user GET /api/settings → 200, no secrets."""
    resp = user_client.get('/api/settings')
    assert resp.status_code == 200, resp.text
    _assert_no_secrets(resp.json())


def test_settings_get_admin_sees_credentials(auth_client):
    """(F-1) admin GET /api/settings keeps credentials (API-keys panel needs them)."""
    s = load_settings()
    s['credentials'] = {'rule34': {'uid': 'u1', 'key': 'k1'}}
    save_settings(s)
    resp = auth_client.get('/api/settings')
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data['credentials'] == {'rule34': {'uid': 'u1', 'key': 'k1'}}


def test_settings_post_still_writes_full_settings(auth_client):
    """(F-1) POST /api/settings write semantics unchanged — admin writes credentials."""
    import app.state as _state

    original = _state.settings
    try:
        resp = auth_client.post('/api/settings', json={
            'credentials': {'rule34': {'uid': 'u1', 'key': 'k1'}},
            'theme': 'light',
        })
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True, 'scan_needed': False}
        with open(SETTINGS_FILE) as f:
            saved = json.load(f)
        assert saved['credentials']['rule34'] == {'uid': 'u1', 'key': 'k1'}
        assert saved['theme'] == 'light'
    finally:
        _state.settings = original


def test_settings_post_keeps_fromimport_references_live(auth_client):
    """Rebind-регрессия: POST /api/settings обновляет state.settings in-place.

    admin/dedup/tags/scan держат `from ..state import settings` — старое
    `_state.settings = load_settings()` оставляло их со старым dict.
    Симптом: 'no media_dir' в rescan сразу после setup/сохранения настроек
    без рестарта сервера.
    """
    import app.state as _state

    ref = _state.settings  # симулирует admin._settings (связано при импорте)
    with open(SETTINGS_FILE, 'rb') as f:
        file_snapshot = f.read()
    try:
        resp = auth_client.post('/api/settings', json={'media_dir': '/tmp/mv-reg-test'})
        assert resp.status_code == 200, resp.text
        assert _state.settings is ref, 'settings rebound — from-import holders go stale'
        assert ref.get('media_dir') == '/tmp/mv-reg-test'
    finally:
        with open(SETTINGS_FILE, 'wb') as f:
            f.write(file_snapshot)
        ref.clear()
        ref.update(load_settings())


# ── F-4: the bare nhentai/ehentai passthroughs are GONE ─────────────────────


def test_nhentai_search_endpoint_is_gone(client, auth_client):
    """(F-4) /api/nhentai/search was deleted (no caller in any SPA) — path is gone.

    It used to be an auth-gated passthrough over ``backends.search_tags``; the
    content-mgmt SPA searches nhentai through ``/api/content-mgmt/search``.
    """
    assert client.get('/api/nhentai/search', params={'q': 'ladybug'}).status_code == 404
    assert auth_client.get('/api/nhentai/search', params={'q': 'ladybug'}).status_code == 404


def test_ehentai_gallery_endpoint_is_gone(client, auth_client):
    """(F-4) /api/ehentai/gallery was deleted (no caller) — path is gone."""
    params = {'gid': '1', 'token': 'abc'}
    assert client.get('/api/ehentai/gallery', params=params).status_code == 404
    assert auth_client.get('/api/ehentai/gallery', params=params).status_code == 404


# ── F-15: /setup password min length 8 ──────────────────────────────────────


def test_setup_rejects_short_password(client):
    """(F-15) POST /setup with 7-char password → 400 invalid_input."""
    rows = _snapshot_users()
    try:
        resp = client.post('/setup', json={
            'username': 'god', 'password': '1234567', 'deployment': 'personal',
        })
        assert resp.status_code == 400
        assert resp.json() == {'error': 'invalid_input'}
    finally:
        _restore_users(rows)


def test_setup_accepts_8char_password(client):
    """(F-15) POST /setup with 8-char password → 200."""
    import app.state as _state

    rows = _snapshot_users()
    original = _state.settings
    try:
        resp = client.post('/setup', json={
            'username': 'god', 'password': '12345678', 'deployment': 'personal',
        })
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True, 'redirect': '/login'}
    finally:
        _state.settings = original
        _restore_users(rows)


# ── F-17: theme/effects/credential_status require auth ──────────────────────


def test_theme_requires_auth(client):
    """(F-17) anon POST /api/theme → 401."""
    resp = client.post('/api/theme', json={'theme': 'light'})
    assert resp.status_code == 401


def test_effects_requires_auth(client):
    """(F-17) anon POST /api/effects → 401."""
    resp = client.post('/api/effects', json={'effects_level': 1})
    assert resp.status_code == 401


def test_credential_status_requires_auth(client):
    """(F-17) anon GET /api/credential_status → 401."""
    resp = client.get('/api/credential_status')
    assert resp.status_code == 401


def test_theme_works_authed(auth_client):
    """(F-17) authed POST /api/theme → 200 + settings.json mutated."""
    import app.state as _state

    original = _state.settings
    try:
        resp = auth_client.post('/api/theme', json={'theme': 'light'})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True}
        with open(SETTINGS_FILE) as f:
            saved = json.load(f)
        assert saved['theme'] == 'light'
    finally:
        _state.settings = original


def test_credential_status_works_authed(auth_client):
    """(F-17) authed GET /api/credential_status → 200."""
    resp = auth_client.get('/api/credential_status')
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert 'active' in data
    assert 'available' in data


# ── proxy_url is a credential for NON-admins (codex-security HIGH) ──────────
#
# `config.resolve_proxy_url` accepts `socks5h://user:secret@host:1080`, and the
# non-admin projection used to treat only (secret_key, credentials,
# plugin_credentials, metrics_token) as secret — so a `settings`-permission user
# could read the proxy password out of `/api/settings` AND out of the
# `/settings` page's `data-settings`. The projection now redacts `proxy_url` to
# scheme://host:port and adds `proxy_configured`, through ONE function shared by
# both surfaces (`misc._settings_for` → `misc._non_admin_settings`).
#
# Mutation: delete the `proxy_url` redaction from `_non_admin_settings` → the
# password assertions below go red on BOTH the API and the HTML page.

_PROXY_WITH_CREDS = 'socks5h://proxyuser:proxysecret@proxy.example.net:1080'
_PROXY_REDACTED = 'socks5h://proxy.example.net:1080'


def _snapshot_settings_file() -> bytes:
    with open(SETTINGS_FILE, 'rb') as f:
        return f.read()


def _restore_settings_file(blob: bytes) -> None:
    import app.state as _state

    with open(SETTINGS_FILE, 'wb') as f:
        f.write(blob)
    fresh = load_settings()
    _state.settings.clear()
    _state.settings.update(fresh)


def _save_proxy_url(value: str) -> None:
    s = load_settings()
    s['proxy_url'] = value
    save_settings(s)
    import app.state as _state

    _state.settings.clear()
    _state.settings.update(load_settings())


def test_settings_get_regular_user_redacts_proxy_credentials(user_client):
    """(HIGH) non-admin API projection: no userinfo, enough left to say 'configured'."""
    blob = _snapshot_settings_file()
    try:
        _save_proxy_url(_PROXY_WITH_CREDS)
        resp = user_client.get('/api/settings')
        assert resp.status_code == 200, resp.text
        assert 'proxysecret' not in resp.text
        assert 'proxyuser' not in resp.text
        data = resp.json()
        assert data['proxy_url'] == _PROXY_REDACTED
        assert data['proxy_configured'] is True
    finally:
        _restore_settings_file(blob)


def test_settings_page_regular_user_redacts_proxy_credentials(user_client):
    """(HIGH) the HTML page uses the SAME projection — no password in data-settings."""
    blob = _snapshot_settings_file()
    try:
        _save_proxy_url(_PROXY_WITH_CREDS)
        resp = user_client.get('/settings')
        assert resp.status_code == 200, resp.text
        assert 'proxysecret' not in resp.text
        assert 'proxyuser' not in resp.text
        assert _PROXY_REDACTED in resp.text
    finally:
        _restore_settings_file(blob)


def test_settings_get_admin_sees_the_real_proxy_url(auth_client):
    """(HIGH) admin/god keep the full value — the proxy has to stay editable."""
    blob = _snapshot_settings_file()
    try:
        _save_proxy_url(_PROXY_WITH_CREDS)
        data = auth_client.get('/api/settings').json()
        assert data['proxy_url'] == _PROXY_WITH_CREDS
        page = auth_client.get('/settings')
        assert page.status_code == 200, page.text
        assert _PROXY_WITH_CREDS in page.text
    finally:
        _restore_settings_file(blob)


def test_settings_projection_keeps_the_configured_flag_for_an_empty_proxy(user_client):
    """No proxy configured stays an honest, non-secret empty value."""
    blob = _snapshot_settings_file()
    try:
        _save_proxy_url('')
        data = user_client.get('/api/settings').json()
        assert data['proxy_url'] == ''
        assert data['proxy_configured'] is False
    finally:
        _restore_settings_file(blob)


def test_settings_projection_does_not_echo_an_unparseable_proxy_value(user_client):
    """A value we cannot describe must not be echoed back verbatim."""
    blob = _snapshot_settings_file()
    try:
        _save_proxy_url('proxysecret@@not-a-url')
        data = user_client.get('/api/settings').json()
        assert 'proxysecret' not in json.dumps(data)
        assert data['proxy_url'] == ''
        assert data['proxy_configured'] is True
    finally:
        _restore_settings_file(blob)


# ── F-21: mediavault_lang cookie SameSite/Secure ────────────────────────────


def test_lang_cookie_samesite_lax(client):
    """(F-21) POST /setup lang=ru → Set-Cookie has SameSite=lax, no Secure over http."""
    import app.state as _state

    rows = _snapshot_users()
    original = _state.settings
    try:
        resp = client.post('/setup', json={
            'username': 'god', 'password': '12345678', 'deployment': 'personal',
            'lang': 'ru',
        })
        assert resp.status_code == 200, resp.text
        set_cookie = resp.headers.get('set-cookie', '').lower()
        assert 'mediavault_lang=ru' in set_cookie
        assert 'samesite=lax' in set_cookie
        assert 'secure' not in set_cookie
    finally:
        _state.settings = original
        _restore_users(rows)


def test_lang_cookie_secure_when_https(client):
    """(F-21) https request → Set-Cookie has Secure."""
    import app.state as _state

    rows = _snapshot_users()
    original = _state.settings
    try:
        resp = client.post(
            'https://testserver/setup',
            json={
                'username': 'god', 'password': '12345678', 'deployment': 'personal',
                'lang': 'ru',
            },
        )
        assert resp.status_code == 200, resp.text
        set_cookie = resp.headers.get('set-cookie', '').lower()
        assert 'mediavault_lang=ru' in set_cookie
        assert 'samesite=lax' in set_cookie
        assert 'secure' in set_cookie
    finally:
        _state.settings = original
        _restore_users(rows)
