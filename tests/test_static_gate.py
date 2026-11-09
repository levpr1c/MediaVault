"""Static-mount gate + CSP coverage.

Pass 1 hardening: the SPA must not hand out files nobody opened, and every
response class must carry a real CSP.

The gate itself lives in `app/__init__.py:auth_redirect_middleware` — mounts
are Starlette sub-apps, so no FastAPI dependency can run for them — and its
allow-list is `app.static_cache.UNAUTHENTICATED_STATIC_PREFIXES`.

Cases, each of which must fail if the protection regresses:
  * anonymous `legacy/**` → 404 (not 200, and not 403: existence must not be
    confirmed);
  * anonymous `dist/portal/**` → 200 (login/setup/home have to boot);
  * authenticated → the same legacy file 200;
  * zero users → legacy 200 (the bootstrap window is a feature, `auth.py`);
  * `/metrics` without admin session or token → not 200;
  * the CSP header on HTML, JSON, static, 404 and error-handler responses;
  * the CSP is not the deleted `frame-ancestors`-only stub.
"""

from __future__ import annotations

import pytest
from starlette.testclient import TestClient

LEGACY_JS = '/static/legacy/shared/gallery/gallery.js'
PORTAL_JS = '/static/dist/portal/assets/portal.js'
PORTAL_CSS = '/static/dist/portal/assets/portal.css'
# One content-hashed portal chunk: the gate must not cost it `immutable`.
PORTAL_HASHED_FONT = '/static/dist/portal/assets/unbounded-latin-600-normal-oRSANpZr.woff2'


# ══════════════════════════════════════════════════════════════════
# Section 1: the gate itself
# ══════════════════════════════════════════════════════════════════

@pytest.mark.parametrize('path', [
    LEGACY_JS,
    '/static/legacy/shared/utils.js',
    '/static/dist/mediavault/assets/mediavault.js',
    '/static/dist/admin/assets/admin.js',
])
def test_anon_non_boot_static_is_hidden(client: TestClient, path: str) -> None:
    """Users exist and no session: legacy JS / other bundles must not be served."""
    resp = client.get(path)
    assert resp.status_code == 404, f'{path}: expected 404 (no existence leak), got {resp.status_code}'
    assert b'function' not in resp.content, f'{path}: body leaked source'


@pytest.mark.parametrize('path', [
    PORTAL_JS,
    PORTAL_CSS,
    '/static/favicon/favicon-dark.svg',
    '/static/css/base.css',
    '/static/fonts/ibmplexsans-latin.woff2',
    # The one legacy file the pre-login shells load in <head>.
    '/static/legacy/shared/boot.js',
])
def test_anon_boot_assets_still_served(client: TestClient, path: str) -> None:
    """The login/setup/home shells must still boot before login."""
    resp = client.get(path)
    assert resp.status_code == 200, f'{path}: expected 200, got {resp.status_code}'


def test_authenticated_legacy_static_served(auth_client: TestClient) -> None:
    """With a session, the same file the anonymous client could not see is 200."""
    resp = auth_client.get(LEGACY_JS)
    assert resp.status_code == 200, f'expected 200 for authenticated, got {resp.status_code}'
    assert len(resp.content) > 0


def test_zero_users_static_open(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Bootstrap window: no users → the gate is skipped entirely.

    /setup must render and load its assets before the first account exists.
    """
    import app.auth as auth_mod

    async def _no_users() -> bool:
        return False

    monkeypatch.setattr(auth_mod, '_has_users', _no_users)
    resp = client.get(LEGACY_JS)
    assert resp.status_code == 200, f'zero-user window must serve static, got {resp.status_code}'


def test_traversal_cannot_borrow_allowlisted_prefix() -> None:
    """`/static/css/../../legacy/x` must not be accepted through the css prefix.

    Checked on the predicate directly: httpx collapses dot segments before the
    request leaves the client, so an HTTP-level assertion would never reach the
    gate (the collapsed path is `/legacy/...`, already outside /static/).
    """
    from app.static_cache import static_allowed_unauthenticated

    assert not static_allowed_unauthenticated('/static/css/../../legacy/shared/gallery/gallery.js')
    assert not static_allowed_unauthenticated('//static/css/../../legacy/x')
    assert static_allowed_unauthenticated('/static/css/base.css')
    assert static_allowed_unauthenticated('/static/dist/portal/assets/portal.js')
    # Only boot.js is lifted out of legacy/, by exact path.
    assert static_allowed_unauthenticated('/static/legacy/shared/boot.js')
    assert not static_allowed_unauthenticated('/static/legacy/shared/actions.js')
    assert not static_allowed_unauthenticated('/static/legacy/shared/boot.js.bak')


def test_gate_keeps_immutable_cache_control(client: TestClient) -> None:
    """A hashed portal chunk still gets the long immutable TTL."""
    resp = client.get(PORTAL_HASHED_FONT)
    assert resp.status_code == 200, f'hashed portal chunk: expected 200, got {resp.status_code}'
    assert 'immutable' in resp.headers.get('cache-control', ''), (
        f"gate broke immutable caching: {resp.headers.get('cache-control')!r}"
    )


# ══════════════════════════════════════════════════════════════════
# Section 1b: S1 — extension allow-list (what, not who)
# ══════════════════════════════════════════════════════════════════

@pytest.mark.parametrize('path', [
    '/static/legacy/AGENTS.md',
    '/static/legacy/shared/find-originals.ts',
    '/static/legacy/shared/gallery/lightbox.ts',
    '/static/legacy/tagfetch/auto/auto.ts',
])
def test_authenticated_dead_sources_still_404(auth_client: TestClient, path: str) -> None:
    """A session does not unlock sources the mount never served.

    `static/legacy` holds 3 dead `.ts` files and a KB that nothing fetches;
    the owner's rule forbids deleting them, so the mount refuses the suffix.
    """
    resp = auth_client.get(path)
    assert resp.status_code == 404, f'{path}: expected 404, got {resp.status_code}'


def test_authenticated_js_in_legacy_still_served(auth_client: TestClient) -> None:
    """The allow-list must not cost the real legacy JS inventory."""
    assert auth_client.get('/static/legacy/shared/utils.js').status_code == 200


# ══════════════════════════════════════════════════════════════════
# Section 1c: H3 — headers survive the middleware order
# ══════════════════════════════════════════════════════════════════

def test_csp_on_csrf_403(app) -> None:
    """A CSRF rejection is raised by an outer middleware — no header loss.

    Uses a bare TestClient (the `client` fixture pre-injects X-CSRF-Token) so
    the request really is token-less.
    """
    with TestClient(app) as c:
        c.get('/login')  # receive the csrf cookie, but do NOT mirror it
        resp = c.post('/api/settings', json={})
    assert resp.status_code == 403, f'expected 403 csrf, got {resp.status_code}'
    _assert_csp(resp)
    assert resp.headers.get('x-content-type-options') == 'nosniff'


def test_csp_on_bare_500(app, monkeypatch: pytest.MonkeyPatch) -> None:
    """A 500 is rendered by ServerErrorMiddleware, outside every user
    middleware, so the handler must stamp the headers itself."""
    from app.services import metrics as metrics_mod

    def _boom() -> str:
        raise RuntimeError('static-gate-test: forced 500')

    monkeypatch.setattr(metrics_mod, 'render_prometheus', _boom)
    with TestClient(app, raise_server_exceptions=False) as c:
        login = c.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
        assert login.status_code == 200, f'login failed: {login.text}'
        resp = c.get('/metrics')
    assert resp.status_code == 500, f'expected 500, got {resp.status_code}'
    _assert_csp(resp)
    assert resp.headers.get('x-content-type-options') == 'nosniff'


# ══════════════════════════════════════════════════════════════════
# Section 2: /metrics
# ══════════════════════════════════════════════════════════════════

def test_metrics_anon_not_served(client: TestClient) -> None:
    """Prometheus exposition without an admin session or token is never 200."""
    resp = client.get('/metrics')
    assert resp.status_code in (401, 403), f'expected 401/403, got {resp.status_code}'


def test_metrics_bad_bearer_not_served(client: TestClient) -> None:
    """A wrong bearer token must not pass the dual-auth check."""
    resp = client.get('/metrics', headers={'Authorization': 'Bearer definitely-not-the-token'})
    assert resp.status_code in (401, 403), f'expected 401/403, got {resp.status_code}'


# ══════════════════════════════════════════════════════════════════
# Section 3: CSP on every response class
# ══════════════════════════════════════════════════════════════════

def _assert_csp(resp) -> None:
    assert 'content-security-policy' in resp.headers, (
        f'{resp.request.url}: no CSP header (status {resp.status_code})'
    )


def test_csp_on_html_page(client: TestClient) -> None:
    _assert_csp(client.get('/login'))


def test_csp_on_json(client: TestClient) -> None:
    _assert_csp(client.get('/api/auth_status'))


def test_csp_on_static_file(client: TestClient) -> None:
    _assert_csp(client.get(PORTAL_CSS))


def test_csp_on_api_404(client: TestClient) -> None:
    resp = client.get('/api/definitely-not-a-route')
    assert resp.status_code == 404
    _assert_csp(resp)


def test_csp_on_html_404(auth_client: TestClient) -> None:
    """Page 404 rendered by the global exception handler still carries CSP."""
    resp = auth_client.get('/definitely-not-a-page')
    assert resp.status_code == 404, f'expected 404, got {resp.status_code}'
    _assert_csp(resp)


def test_csp_on_redirect(client: TestClient) -> None:
    """auth_redirect's 303 to /login is a response class too."""
    resp = client.get('/mediavault/gallery', follow_redirects=False)
    assert resp.status_code == 303
    _assert_csp(resp)


def test_csp_is_not_the_frame_ancestors_stub(client: TestClient) -> None:
    """The old `frame-ancestors 'none'`-only policy must not come back."""
    policy = client.get('/login').headers.get('content-security-policy', '')
    assert 'default-src' in policy, f'CSP has no default-src: {policy!r}'
    assert "object-src 'none'" in policy, f"CSP has no object-src 'none': {policy!r}"
    assert "img-src" in policy and 'https:' in policy, (
        f'CSP img-src must allow https: for the CDN proxy: {policy!r}'
    )
