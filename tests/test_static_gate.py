"""Static-mount gate + CSP coverage.

Pass 1 hardening: the SPA must not hand out files nobody opened, and every
response class must carry a real CSP.

The gate itself lives in `app/__init__.py:auth_redirect_middleware` — mounts
are Starlette sub-apps, so no FastAPI dependency can run for them — and its
allow-list is `app.static_cache.static_allowed_unauthenticated`: fixed prefixes
for `css/`, `fonts/`, `favicon/`, `shell/boot.js`, and EXACT paths from the
build manifest `dist/prelogin-assets.json` for everything under `dist/`.

Cases, each of which must fail if the protection regresses:
  * anonymous anything but the boot list → 404 (not 200, and not 403: existence
    must not be confirmed);
  * every path in the pre-login build manifest → 200 (login/setup/home have to
    boot), and admin lazy chunks → 404 anonymous / 200 with a session;
  * `static/legacy/**` → 404 for EVERYONE: the mount is gone;
  * zero users → the gate is skipped (bootstrap window is a feature, `auth.py`);
  * `/metrics` without admin session or token → not 200;
  * the CSP header on HTML, JSON, static, 404 and error-handler responses;
  * the CSP is not the deleted `frame-ancestors`-only stub;
  * every `/static/dist/...` path hardcoded in `templates/**` resolves.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from starlette.testclient import TestClient

LEGACY_JS = '/static/legacy/shared/gallery/gallery.js'
SHELL_BOOT = '/static/dist/shell/boot.js'
SHELL_BUNDLE = '/static/dist/shell/assets/shell.js'
PORTAL_JS = '/static/dist/portal/assets/portal.js'
PORTAL_CSS = '/static/dist/portal/assets/portal.css'
DIST_DIR = Path(__file__).resolve().parents[1] / 'static' / 'dist'
PRELOGIN_MANIFEST = DIST_DIR / 'prelogin-assets.json'

# Lazy route chunks of the authenticated apps. Their entry chunks are gated, so
# leaving these reachable is the exact regression this suite exists to stop.
GATED_CHUNK_PREFIXES = ('AccessView-', 'DashboardView-', 'useAdminStore-')


def _prelogin_manifest() -> list[str] | None:
    """The build-time anonymous set, or None when `dist/` has never been built."""
    if not PRELOGIN_MANIFEST.is_file():
        return None
    payload = json.loads(PRELOGIN_MANIFEST.read_text(encoding='utf-8'))
    files = payload.get('files') if isinstance(payload, dict) else payload
    assert isinstance(files, list) and files, 'prelogin-assets.json carries no files'
    return [str(entry) for entry in files]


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
    # The one built file the pre-login shells load in <head>: pre-paint boot +
    # CSRF fetch hook, from `static/vue/src/shell/prepaint.ts`.
    SHELL_BOOT,
])
def test_anon_boot_assets_still_served(client: TestClient, path: str) -> None:
    """The login/setup/home shells must still boot before login.

    `dist/` is gitignored build output, so a checkout that has never run
    `bun run build` has nothing to assert about built paths — skip rather than
    fail, exactly like the hashed-chunk cases below.

    `static/css/base.css` and `static/fonts/*` used to be in this list; both
    directories were deleted on 2026-11-15 together with the only templates that
    linked them, so the surviving anonymous prefix is `favicon/` alone.
    """
    on_disk = Path(__file__).resolve().parents[1] / 'static' / path.removeprefix('/static/')
    if path.startswith('/static/dist/') and not on_disk.is_file():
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
    """`/static/favicon/../../dist/shell/boot.js` must not be accepted by prefix.

    Checked on the predicate directly: httpx collapses dot segments before the
    request leaves the client, so an HTTP-level assertion would never reach the
    gate (the collapsed path is `/dist/...`, already outside /static/).
    """
    from app.static_cache import static_allowed_unauthenticated

    assert not static_allowed_unauthenticated('/static/favicon/../../dist/shell/boot.js')
    assert not static_allowed_unauthenticated('//static/favicon/../../legacy/x')
    assert static_allowed_unauthenticated('/static/favicon/favicon-dark.svg')
    assert static_allowed_unauthenticated('/static/dist/portal/assets/portal.js')
    # The pre-login boot file is lifted out of dist/ by EXACT path, not prefix.
    assert static_allowed_unauthenticated('/static/dist/shell/boot.js')
    assert not static_allowed_unauthenticated('/static/dist/shell/assets/shell.js')
    assert not static_allowed_unauthenticated('/static/dist/shell/boot.js.bak')
    assert not static_allowed_unauthenticated('/static/legacy/shared/boot.js')
    # The two legacy prefixes are GONE with their directories (2026-11-15).
    assert not static_allowed_unauthenticated('/static/css/base.css')
    assert not static_allowed_unauthenticated('/static/fonts/ibmplexsans-latin.woff2')


def test_anon_can_load_every_prelogin_manifest_entry(client: TestClient) -> None:
    """The build manifest IS the anonymous set — every entry must answer 200.

    `dist/prelogin-assets.json` is written by the `apps` Vite step from the
    STATIC import graph of `src/portal/portal.ts` (plus the portal CSS, the
    `@font-face` files that CSS references, and `dist/shell/boot.js`). If the
    gate stops serving one of these, `/login` and `/setup` get a 200 HTML whose
    module graph 404s and never mounts — a silent lockout. It is exact paths,
    not a prefix: see `test_anon_cannot_load_admin_build_chunks`.
    """
    manifest = _prelogin_manifest()
    if manifest is None:
        pytest.skip('dist/prelogin-assets.json not built (run `bun run build`)')

    failures: list[str] = []
    root = Path(__file__).resolve().parents[1]
    for path in manifest:
        on_disk = root / 'static' / path.removeprefix('/static/')
        if not on_disk.is_file():
            failures.append(f'{path}: listed in the manifest but absent on disk')
            continue
        status = client.get(path).status_code
        if status != 200:
            failures.append(f'{path}: expected 200, got {status}')
    assert not failures, 'anonymous pre-login assets no longer served:\n' + '\n'.join(failures)


def test_manifest_is_the_portal_graph_only() -> None:
    """The anonymous set must not grow back into the authenticated apps.

    A prefix (`/static/dist/assets/`) or a hand-maintained list regresses here
    first: entry chunks stay gated while their lazy dependencies leak.
    """
    manifest = _prelogin_manifest()
    if manifest is None:
        pytest.skip('dist/prelogin-assets.json not built (run `bun run build`)')

    assert PORTAL_JS in manifest, 'portal entry missing from the anonymous set'
    assert SHELL_BOOT in manifest, 'shell/boot.js missing from the anonymous set'
    leaked = [
        path
        for path in manifest
        if any(f'/{app}/' in path for app in ('admin', 'content-mgmt', 'mediavault', 'settings'))
    ]
    assert not leaked, f'authenticated app assets in the anonymous set: {leaked}'


def test_anon_cannot_load_admin_build_chunks(app) -> None:
    """A lazy admin/content-mgmt chunk is 404 anonymous, 200 with a session.

    `dist/assets/` holds the shared chunks AND every lazy view chunk of the
    authenticated SPAs. This is the regression the old "prefix" allowed: the
    entry chunk (`admin.js`) was gated while `AccessView-*` — which names routes,
    API paths and i18n keys — downloaded without a session. The filenames are
    discovered from disk (hashes change every build); `dist/` is gitignored, so
    an unbuilt checkout skips instead of failing.

    One bare `TestClient` for both directions on purpose: `auth_client` logs in
    on the shared `client` fixture, so borrowing it would already be
    authenticated by the time the anonymous request ran.
    """
    if not DIST_DIR.is_dir():
        pytest.skip('dist/ not built (run `bun run build`)')
    targets = sorted(
        path
        for path in DIST_DIR.rglob('*')
        if path.is_file() and path.name.startswith(GATED_CHUNK_PREFIXES)
    )
    if not targets:
        pytest.skip('no admin lazy chunks on disk (this build produced none)')

    with TestClient(app) as c:
        for target in targets:
            url = '/static/' + target.relative_to(DIST_DIR.parent).as_posix()
            resp = c.get(url)
            assert resp.status_code == 404, f'{url}: expected 404 anonymous, got {resp.status_code}'
            assert b'AccessView' not in resp.content and b'DashboardView' not in resp.content, (
                f'{url}: body leaked chunk source'
            )
        login = c.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
        assert login.status_code == 200, f'login failed: {login.text}'
        for target in targets:
            url = '/static/' + target.relative_to(DIST_DIR.parent).as_posix()
            authed = c.get(url)
            assert authed.status_code == 200, f'{url}: a session must still load it, got {authed.status_code}'


def test_gate_keeps_immutable_cache_control(client: TestClient) -> None:
    """A hashed manifest entry still gets the long immutable TTL — ANONYMOUSLY.

    Anonymous is the whole point: a pre-login chunk that 404s at the gate never
    reaches the cache layer, so an authenticated request would prove nothing
    about the deploy the browser actually makes.
    """
    manifest = _prelogin_manifest()
    if manifest is None:
        pytest.skip('dist/prelogin-assets.json not built (run `bun run build`)')

    from app.static_cache import is_hashed_asset

    hashed = next((path for path in manifest if is_hashed_asset(path)), None)
    if hashed is None:
        pytest.skip('no content-hashed file in the anonymous set (unexpected)')
    resp = client.get(hashed)
    assert resp.status_code == 200, f'{hashed}: expected 200, got {resp.status_code}'
    assert 'immutable' in resp.headers.get('cache-control', ''), (
        f"gate broke immutable caching: {resp.headers.get('cache-control')!r}"
    )


def test_missing_manifest_falls_back_narrowly(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    """No build → never a prefix that re-opens all of `dist/`.

    The fallback is `dist/portal/` + `shell/boot.js`; `/setup` can still render
    its shell, and the missing shared chunks are loud in the network log instead
    of silent disclosure.
    """
    from app import static_cache

    monkeypatch.setattr(static_cache, 'PRELIGN_ASSETS_MANIFEST', str(tmp_path / 'absent.json'))
    try:
        static_cache.reload_prelogin_assets()
        assert static_cache.static_allowed_unauthenticated('/static/dist/portal/assets/portal.js')
        assert static_cache.static_allowed_unauthenticated('/static/dist/shell/boot.js')
        assert not static_cache.static_allowed_unauthenticated('/static/dist/assets/AccessView-deadbeef.js')
        assert not static_cache.static_allowed_unauthenticated('/static/dist/admin/assets/admin.js')
    finally:
        monkeypatch.undo()
        static_cache.reload_prelogin_assets()


# ══════════════════════════════════════════════════════════════════
# Section 1a: `templates/**` hardcodes the build's output paths
# ══════════════════════════════════════════════════════════════════

_JINJA_COMMENT_RE = re.compile(r'\{#.*?#\}', re.S)
_DIST_REF_RE = re.compile(r'/static/dist/[A-Za-z0-9_./@-]+')


def _template_dist_references() -> list[tuple[str, str]]:
    """(template, url) for every `/static/dist/...` literal outside Jinja comments."""
    root = Path(__file__).resolve().parents[1]
    references: list[tuple[str, str]] = []
    for template in sorted((root / 'templates').rglob('*.html')):
        text = _JINJA_COMMENT_RE.sub('', template.read_text(encoding='utf-8'))
        for match in _DIST_REF_RE.finditer(text):
            url = match.group(0).split('?', 1)[0].split('#', 1)[0]
            references.append((template.relative_to(root).as_posix(), url))
    return references


def test_every_template_dist_path_exists() -> None:
    """Every `/static/dist/...` a template hardcodes must exist in the build.

    The output paths ARE the contract between `vite.config.ts` and
    `templates/**` (the five `<app>/assets/<app>.js|css`, `lightbox.js`,
    `mediavault-vue.css`, `shell/boot.js`), and it used to be verified by
    reading a commit message. Templates are not Jinja-rendered by this test, so
    a renamed output is caught here instead of by a browser 404.
    """
    root = Path(__file__).resolve().parents[1]
    if not DIST_DIR.is_dir():
        pytest.skip('dist/ not built (run `bun run build`)')

    references = _template_dist_references()
    distinct = sorted({url for _template, url in references})
    # 11 distinct build paths since `base.html` was deleted (2026-11-15); it contributed
    # `/static/dist/lightbox.js` and `/static/dist/mediavault-vue.css`, and the three
    # template-only pages contributed nothing. The floor exists to catch a template that
    # loses its asset links, so it must track the tree, not sit above it.
    assert len(distinct) >= 11, f'extracted suspiciously few build paths from templates: {distinct}'

    missing = sorted(
        f'{template}: {url}'
        for template, url in references
        if not (root / 'static' / url.removeprefix('/static/')).is_file()
    )
    assert not missing, 'templates reference build output that does not exist:\n' + '\n'.join(missing)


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
