"""Static-mount gate + CSP coverage.

Pass 1 hardening: the SPA must not hand out files nobody opened, and every
response class must carry a real CSP.

The gate itself lives in `app/__init__.py:auth_redirect_middleware` — mounts
are Starlette sub-apps, so no FastAPI dependency can run for them — and its
allow-list is `app.static_cache.UNAUTHENTICATED_STATIC_PREFIXES`.

Cases, each of which must fail if the protection regresses:
  * anonymous anything but the boot list → 404 (not 200, and not 403: existence
    must not be confirmed);
  * anonymous `dist/portal/**` and `dist/shell/boot.js` → 200 (login/setup/home
    have to boot);
  * `static/legacy/**` → 404 for EVERYONE: the mount is gone (pass 2 deleted the
    directory and moved its live modules into `static/vue/src/shell/`);
  * zero users → the gate is skipped (bootstrap window is a feature, `auth.py`);
  * `/metrics` without admin session or token → not 200;
  * the CSP header on HTML, JSON, static, 404 and error-handler responses;
  * the CSP is not the deleted `frame-ancestors`-only stub.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from starlette.testclient import TestClient

LEGACY_JS = '/static/legacy/shared/gallery/gallery.js'
SHELL_BOOT = '/static/dist/shell/boot.js'
SHELL_BUNDLE = '/static/dist/shell/assets/shell.js'
PORTAL_JS = '/static/dist/portal/assets/portal.js'
PORTAL_CSS = '/static/dist/portal/assets/portal.css'
# One content-hashed chunk on disk: the gate must not cost it `immutable`. The
# filename is discovered, not hardcoded — a hardcoded hash dies on the next build
# (it already did once, when the single-config build stopped emitting woff chunks
# under `dist/portal/assets/`).
def _first_hashed_asset() -> str | None:
    from app.static_cache import is_hashed_asset

    root = Path(__file__).resolve().parents[1] / 'static' / 'dist'
    for path in sorted(root.rglob('*')):
        if path.is_file() and is_hashed_asset(path.name):
            return '/static/' + path.relative_to(root.parent).as_posix()
    return None


# ══════════════════════════════════════════════════════════════════
# Section 1: the gate itself
# ══════════════════════════════════════════════════════════════════

@pytest.mark.parametrize('path', [
    LEGACY_JS,
    '/static/legacy/shared/utils.js',
    SHELL_BUNDLE,
    '/static/dist/mediavault/assets/mediavault.js',
    '/static/dist/admin/assets/admin.js',
])
def test_anon_non_boot_static_is_hidden(client: TestClient, path: str) -> None:
    """Users exist and no session: the shell bundle / other bundles are 404.

    `static/legacy/**` is in the list for a different reason now — the mount no
    longer exists at all (pass 2 deleted the directory), so the 404 comes from
    there being nothing to serve, not from the gate.
    """
    resp = client.get(path)
    assert resp.status_code == 404, f'{path}: expected 404 (no existence leak), got {resp.status_code}'
    assert b'function' not in resp.content, f'{path}: body leaked source'


@pytest.mark.parametrize('path', [
    PORTAL_JS,
    PORTAL_CSS,
    '/static/favicon/favicon-dark.svg',
    '/static/css/base.css',
    '/static/fonts/ibmplexsans-latin.woff2',
    # The one built file the pre-login shells load in <head>: pre-paint boot +
    # CSRF fetch hook, from `static/vue/src/shell/prepaint.ts`.
    SHELL_BOOT,
])
def test_anon_boot_assets_still_served(client: TestClient, path: str) -> None:
    """The login/setup/home shells must still boot before login.

    `dist/` is gitignored build output, so a checkout that has never run
    `bun run build` has nothing to assert about built paths — skip rather than
    fail, exactly like the hashed-chunk cases below.
    """
    on_disk = Path(__file__).resolve().parents[1] / path.removeprefix('/static/')
    if path.startswith('/static/dist/') and not on_disk.exists():
        pytest.skip(f'{path} not built here')
    resp = client.get(path)
    assert resp.status_code == 200, f'{path}: expected 200, got {resp.status_code}'


def test_authenticated_legacy_mount_is_gone(auth_client: TestClient) -> None:
    """A session does NOT bring `static/legacy/` back — the mount was removed.

    Pass 2 deleted the directory after moving its live modules to TypeScript
    under `static/vue/src/shell/`; `src/app/__init__.py` no longer mounts a
    `legacy` sub-app, so every path under it is an ordinary 404.
    """
    resp = auth_client.get(LEGACY_JS)
    assert resp.status_code == 404, f'expected 404 (mount removed), got {resp.status_code}'
    assert auth_client.get('/static/legacy/shared/utils.js').status_code == 404
    assert auth_client.get('/static/legacy/shared/boot.js').status_code == 404


def test_zero_users_static_open(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Bootstrap window: no users → the gate is skipped entirely.

    /setup must render and load its assets before the first account exists.
    """
    import app.auth as auth_mod

    async def _no_users() -> bool:
        return False

    monkeypatch.setattr(auth_mod, '_has_users', _no_users)
    resp = client.get(PORTAL_JS)
    assert resp.status_code == 200, f'zero-user window must serve static, got {resp.status_code}'
    # ...but not a deleted mount: that 404 is the filesystem, not the gate.
    assert client.get(LEGACY_JS).status_code == 404


def test_traversal_cannot_borrow_allowlisted_prefix() -> None:
    """`/static/css/../../legacy/x` must not be accepted through the css prefix.

    Checked on the predicate directly: httpx collapses dot segments before the
    request leaves the client, so an HTTP-level assertion would never reach the
    gate (the collapsed path is `/legacy/...`, already outside /static/).
    """
    from app.static_cache import static_allowed_unauthenticated

    assert not static_allowed_unauthenticated('/static/css/../../dist/shell/boot.js')
    assert not static_allowed_unauthenticated('//static/css/../../legacy/x')
    assert static_allowed_unauthenticated('/static/css/base.css')
    assert static_allowed_unauthenticated('/static/dist/portal/assets/portal.js')
    # The pre-login boot file is lifted out of dist/ by EXACT path, not prefix.
    assert static_allowed_unauthenticated('/static/dist/shell/boot.js')
    assert not static_allowed_unauthenticated('/static/dist/shell/assets/shell.js')
    assert not static_allowed_unauthenticated('/static/dist/shell/boot.js.bak')
    assert not static_allowed_unauthenticated('/static/legacy/shared/boot.js')


def test_anon_can_load_the_shared_build_chunks(client: TestClient) -> None:
    """The portal entry imports chunks from `dist/assets/`, not `dist/portal/`.

    The single-config build emits shared ES chunks (`vue-i18n-<hash>.js`,
    `i18n-<hash>.js`) and the Medeo woff files in `/static/dist/assets/`. If the
    gate does not serve that prefix, `/login` gets a 200 HTML but its module graph
    404s and the page never mounts — a silent lockout, so it is pinned here.
    """
    hashed = _first_hashed_asset()
    if hashed is None or not hashed.startswith('/static/dist/assets/'):
        pytest.skip('no shared build chunk on disk (bun run build has not produced one)')
    assert client.get(hashed).status_code == 200, hashed


def test_gate_keeps_immutable_cache_control(auth_client: TestClient) -> None:
    """A hashed chunk still gets the long immutable TTL.

    Session-authenticated on purpose: since the single-config build moved the
    shared async chunks to `dist/assets/`, the only hashed files left are outside
    the anonymous prefixes, so an anonymous request would 404 at the gate and
    never reach the cache layer this test is about.
    """
    hashed = _first_hashed_asset()
    if hashed is None:
        pytest.skip('no hashed chunk on disk (bun run build has not produced one here)')
    resp = auth_client.get(hashed)
    assert resp.status_code == 200, f'{hashed}: expected 200, got {resp.status_code}'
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
    '/static/legacy/shared/utils.js',
])
def test_authenticated_legacy_sources_are_gone(auth_client: TestClient, path: str) -> None:
    """`static/legacy/` is deleted, mount and all — nothing there is served.

    The three `.ts` bridges it used to hold (find-originals, gallery lightbox,
    tagfetch auto) were either ported into `static/vue/src/shell/` or dropped
    with their only consumer, so a session must not resurrect any of them.
    """
    resp = auth_client.get(path)
    assert resp.status_code == 404, f'{path}: expected 404, got {resp.status_code}'


def test_authenticated_shell_bundle_is_served(auth_client: TestClient) -> None:
    """What replaced the legacy inventory is servable with a session...

    `dist/shell/**` comes from the build, so this asserts the mount accepts the
    suffix. It is skipped when no build has run (dist/ is gitignored) — the same
    condition every `dist/<build>` path in this suite has.
    """
    resp = auth_client.get(SHELL_BOOT)
    if resp.status_code == 404:
        pytest.skip('dist/shell/boot.js not built (bun run build has not run here)')
    assert resp.status_code == 200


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
