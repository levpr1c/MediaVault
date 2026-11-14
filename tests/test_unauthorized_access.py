"""Phase G: Security test pack — unauthorized access.

Verifies that ALL unauthorized access attempts are DENIED (401/403/302),
NOT 200 with protected data. Covers API endpoints, pages, data leaks,
static mounts, thumbnails, zero-user gate, and sync auth helpers.

Does NOT duplicate test_security_fixes.py (42 tests covering containment,
SSRF, dedup, thumbs, error-leak, metrics token, https_only, browse).
"""

from __future__ import annotations

import pytest
from starlette.requests import Request
from starlette.testclient import TestClient

# ══════════════════════════════════════════════════════════════════
# Section 1: Parametrized API inventory — anon → 401
# ══════════════════════════════════════════════════════════════════

_ANON_API_DENIED: list[tuple[str, str]] = [
    # Settings & credentials
    ('GET', '/api/settings'),
    ('POST', '/api/settings'),
    ('GET', '/api/credential_status'),
    # Media
    ('GET', '/api/gallery'),
    ('GET', '/api/thumbnail?path=x'),
    ('GET', '/api/fileinfo?path=x'),
    ('GET', '/api/fetch_file?path=x'),
    # Tagfetch
    ('GET', '/api/popular_tags'),
    ('POST', '/api/auto_status'),
    ('POST', '/api/check_status'),
    # Comics
    ('GET', '/api/comics/list'),
    ('POST', '/api/comics/get'),
    # Tags
    ('GET', '/api/tags/autocomplete'),
    ('POST', '/api/tags'),
    # Misc API
    ('POST', '/api/theme'),
    ('POST', '/api/effects'),
    ('GET', '/api/content-mgmt/files-without-tags'),
    # Content search
    ('POST', '/api/content-mgmt/search/create-folders'),
    # Dedup
    ('POST', '/api/deduplicate'),
    ('POST', '/api/rehash'),
    ('GET', '/api/rehash-progress'),
    ('POST', '/api/find-duplicates'),
    # Admin API
    ('GET', '/api/admin/role-presets'),
    ('GET', '/api/admin/access'),
    ('GET', '/api/admin/dashboard'),
    ('GET', '/api/admin/scan-progress'),
    ('GET', '/api/admin-vue/sources'),
    # DB management
    ('GET', '/api/export_db'),
    ('POST', '/api/clear_thumb_cache'),
    ('POST', '/api/clear_database'),
    ('GET', '/api/regenerate_thumbnails_status'),
    # Auth
    ('POST', '/api/set_password'),
    ('POST', '/api/account/change_username'),
    # Metrics
    ('GET', '/api/admin/metrics'),
    ('GET', '/api/admin/metrics/history'),
    # SSE
    ('GET', '/api/scan-progress'),
]


@pytest.mark.parametrize(('method', 'path'), _ANON_API_DENIED, ids=[f'{m} {p}' for m, p in _ANON_API_DENIED])
def test_anon_api_denied(method: str, path: str, client: TestClient) -> None:
    """Unauthenticated requests to protected /api/* must return 401."""
    resp = client.request(method, path)
    assert resp.status_code == 401, f'{method} {path}: expected 401, got {resp.status_code}'


# ══════════════════════════════════════════════════════════════════
# Section 2: Page routes — anon → 302→/login
# ══════════════════════════════════════════════════════════════════

@pytest.mark.parametrize('path', [
    '/',
    '/mediavault/gallery',
    '/mediavault/',
    '/content-mgmt/',
    '/admin',
    '/settings',
    '/comics',
])
def test_page_redirects_to_login(path: str, client: TestClient) -> None:
    """Protected pages must redirect unauthenticated users to /login."""
    resp = client.get(path, follow_redirects=False)
    assert resp.status_code == 303, f'{path}: expected 303, got {resp.status_code}'
    assert '/login' in resp.headers.get('location', ''), f'{path}: redirect not to /login'


def test_login_page_public(client: TestClient) -> None:
    """Login page must be accessible without auth."""
    resp = client.get('/login')
    assert resp.status_code == 200


def test_popular_tags_page_is_gone_for_anonymous(client: TestClient) -> None:
    """`/popular-tags` used to render library tags to ANONYMOUS callers.

    It was the only page route in the tree with no auth dependency, and nothing
    linked to it — no `href` in any template, SPA or shell. Deleted 2026-11-15
    with its template. An anonymous caller now gets what `auth_redirect` gives any
    unknown page: a 303 to /login (the route no longer exists, so there is nothing
    to render and nothing to leak — asserted by the empty body). (`GET
    /api/popular_tags` STAYS: the SPA uses it, and it is in `_ANON_API_DENIED`.)
    """
    resp = client.get('/popular-tags', follow_redirects=False)
    assert resp.status_code in (303, 404), f'expected 303/404, got {resp.status_code}'
    assert 'data-tag' not in resp.text and b'Popular' not in resp.content


# ══════════════════════════════════════════════════════════════════
# Section 3: Data leak prevention
# ══════════════════════════════════════════════════════════════════

def test_settings_no_secret_key_anon(client: TestClient) -> None:
    """Anon /api/settings must not expose secret_key."""
    resp = client.get('/api/settings')
    assert resp.status_code == 401


def test_settings_no_secret_key_user(auth_client: TestClient) -> None:
    """Regular user /api/settings must not contain secret_key/credentials."""
    resp = auth_client.get('/api/settings')
    assert resp.status_code == 200
    data = resp.json()
    assert 'secret_key' not in data, 'secret_key leaked to non-admin user'
    assert 'credentials' not in data, 'credentials leaked to non-admin user'
    assert 'plugin_credentials' not in data, 'plugin_credentials leaked to non-admin user'


def test_metrics_no_token_anon(client: TestClient) -> None:
    """Anon /metrics must not return Prometheus data."""
    resp = client.get('/metrics')
    assert resp.status_code in (401, 403), f'expected 401/403, got {resp.status_code}'


def test_browse_denied_anon(client: TestClient) -> None:
    """Anon /api/browse must be denied."""
    resp = client.get('/api/browse')
    assert resp.status_code == 401


def test_gallery_denied_anon(client: TestClient) -> None:
    """Anon /api/gallery must be denied (not return file list)."""
    resp = client.get('/api/gallery')
    assert resp.status_code == 401


# ══════════════════════════════════════════════════════════════════
# Section 4: Static file mounts
# ══════════════════════════════════════════════════════════════════

@pytest.mark.parametrize('path', [
    '/static/favicon/favicon-dark.svg',
])
def test_public_static_serves(client: TestClient, path: str) -> None:
    """Truly public static assets must be served (200) to an anonymous client.

    Narrowed on 2026-11-09: every mount except `favicon`, `dist/portal` and the
    one pre-login boot script is behind the session gate, so `legacy/*` is NOT
    public any more — it used to be asserted 200 here and that assertion was the
    bug, not the contract. Narrowed again on 2026-11-15: the `css` and `fonts`
    mounts went with `templates/base.html`, so the surviving anonymous prefix is
    `favicon/` alone. The gated half lives in `tests/test_static_gate.py`.
    """
    resp = client.get(path)
    assert resp.status_code == 200, f'{path}: expected 200, got {resp.status_code}'


@pytest.mark.parametrize('path', [
    # A file that EXISTS on disk: the 404 has to come from the mount table, not
    # from absence. `/static/vue/src/main.ts` used to sit here, until that entry was
    # deleted with the lightbox build step (2026-11-15) — after which a 404 proved
    # nothing at all.
    '/static/vue/src/mediavault/mediavault.ts',
    '/static/lib/three.module.js',
])
def test_dead_mounts_404(client: TestClient, path: str) -> None:
    """Un-mounted static dirs (vue, lib) must 404."""
    resp = client.get(path)
    assert resp.status_code == 404, f'{path}: expected 404, got {resp.status_code}'


# ══════════════════════════════════════════════════════════════════
# Section 5: Thumbnails
# ══════════════════════════════════════════════════════════════════

def test_thumbnails_denied_anon(client: TestClient) -> None:
    """Anon /thumbs/* must be denied (401)."""
    resp = client.get('/thumbs/real_thumb.jpg')
    assert resp.status_code == 401


def test_thumbnails_traversal_denied(client: TestClient) -> None:
    """Path traversal /thumbs/../../etc/passwd must be denied (404/401)."""
    resp = client.get('/thumbs/..%2F..%2Fetc%2Fpasswd')
    assert resp.status_code in (401, 404)


# ══════════════════════════════════════════════════════════════════
# Section 6: Zero-user gate
# ══════════════════════════════════════════════════════════════════

def test_zero_user_gate_auto_auth(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """With no users in DB, anon request should auto-auth as admin (200)."""
    import app.auth as auth_mod

    async def _no_users() -> bool:
        return False

    monkeypatch.setattr(auth_mod, '_has_users_cached', False)
    monkeypatch.setattr(auth_mod, '_has_users', _no_users)
    monkeypatch.setattr(auth_mod, '_has_users_sync', lambda: False)
    try:
        resp = client.get('/api/gallery')
        assert resp.status_code == 200, f'zero-user gate: expected 200, got {resp.status_code}'
    finally:
        auth_mod._has_users_cached = None


def test_zero_user_gate_pages_auto_auth(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """With no users, middleware should redirect to /setup (not /login)."""
    import app.auth as auth_mod

    async def _no_users() -> bool:
        return False

    monkeypatch.setattr(auth_mod, '_has_users_cached', False)
    monkeypatch.setattr(auth_mod, '_has_users', _no_users)
    monkeypatch.setattr(auth_mod, '_has_users_sync', lambda: False)
    try:
        resp = client.get('/', follow_redirects=False)
        # middleware redirects to /setup when no users exist
        assert resp.status_code == 303, f'expected 303, got {resp.status_code}'
        assert '/setup' in resp.headers.get('location', ''), 'redirect not to /setup'
    finally:
        auth_mod._has_users_cached = None


# ══════════════════════════════════════════════════════════════════
# Section 7: Sync auth helpers
# ══════════════════════════════════════════════════════════════════

def _make_starlette_request(session: dict | None = None) -> Request:
    """Build a minimal Starlette Request with a fake ASGI scope."""
    scope: dict = {
        'type': 'http',
        'method': 'GET',
        'path': '/api/test',
        'query_string': b'',
        'headers': [],
        'session': session or {},
    }
    return Request(scope)


def test_sync_auth_required_denied_anon() -> None:
    """_auth_required returns 401 JSONResponse for unauthenticated session."""
    import app.auth as auth_mod
    from app.auth import _auth_required

    old = auth_mod._has_users_cached
    auth_mod._has_users_cached = True
    try:
        req = _make_starlette_request(session={})
        result = _auth_required(req)
        assert result is not None, 'expected JSONResponse for anon'
        assert result.status_code == 401
    finally:
        auth_mod._has_users_cached = old


def test_sync_auth_required_ok() -> None:
    """_auth_required returns None for authenticated session."""
    import app.auth as auth_mod
    from app.auth import _auth_required

    old = auth_mod._has_users_cached
    auth_mod._has_users_cached = True
    try:
        req = _make_starlette_request(session={'authenticated': True, 'username': 'admin', 'role': 'admin'})
        result = _auth_required(req)
        assert result is None, f'expected None (OK), got {result}'
    finally:
        auth_mod._has_users_cached = old


def test_sync_admin_required_denied_user() -> None:
    """_admin_required returns 403 for regular user session."""
    import app.auth as auth_mod
    from app.auth import _admin_required

    old = auth_mod._has_users_cached
    auth_mod._has_users_cached = True
    try:
        req = _make_starlette_request(session={'authenticated': True, 'username': 'user1', 'role': 'user'})
        result = _admin_required(req)
        assert result is not None, 'expected JSONResponse for user'
        assert result.status_code == 403
    finally:
        auth_mod._has_users_cached = old


def test_sync_admin_required_ok() -> None:
    """_admin_required returns None for admin session."""
    import app.auth as auth_mod
    from app.auth import _admin_required

    old = auth_mod._has_users_cached
    auth_mod._has_users_cached = True
    try:
        req = _make_starlette_request(session={'authenticated': True, 'username': 'admin', 'role': 'admin'})
        result = _admin_required(req)
        assert result is None, f'expected None (OK), got {result}'
    finally:
        auth_mod._has_users_cached = old


# ══════════════════════════════════════════════════════════════════
# Section 8: Regular user on admin endpoints → 403
# ══════════════════════════════════════════════════════════════════

_USER_CLIENT_ADMIN_DENIED: list[tuple[str, str]] = [
    ('GET', '/api/admin/role-presets'),
    ('GET', '/api/admin/access'),
    ('GET', '/api/admin/dashboard'),
    ('GET', '/api/admin/scan-progress'),
    ('GET', '/api/admin-vue/sources'),
    ('GET', '/api/export_db'),
    ('POST', '/api/clear_thumb_cache'),
    ('POST', '/api/clear_database'),
    ('GET', '/api/admin/metrics'),
    ('GET', '/api/admin/metrics/history'),
    ('GET', '/api/tags/autocomplete'),
    ('GET', '/api/admin/metrics'),
    ('GET', '/api/admin/metrics/history'),
    ('POST', '/api/deduplicate'),
]


@pytest.mark.parametrize(('method', 'path'), _USER_CLIENT_ADMIN_DENIED, ids=[f'{m} {p}' for m, p in _USER_CLIENT_ADMIN_DENIED])
def test_user_client_admin_denied(method: str, path: str, user_client: TestClient) -> None:
    """Regular user on admin-only endpoints must get 403."""
    resp = user_client.request(method, path)
    assert resp.status_code == 403, f'{method} {path}: expected 403, got {resp.status_code}'
