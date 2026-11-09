"""`dist/app-css.json` — the shared-chunk CSS the hand-written shells must link.

THE DEFECT THIS PINS. `templates/*.html` is the real HTML: Vite builds only the
five TS entries, so it never injects a `<link>` of its own. With five entries in
one build, `cssCodeSplit` emits one CSS bundle per entry (`<app>/assets/<app>.css`,
which the templates hardcode) plus one HASHED CSS asset per shared chunk. When an
entry imports such a chunk statically, no runtime helper fetches its CSS —
`__vite__mapDeps` covers dynamic imports only. Measured in Chrome against a live
:5050 on 2026-11-09: `assets/AppHeader-<hash>.css` was linked on `/settings`
(brand 22x22, header 56px) and absent on `/mediavault/gallery` and
`/content-mgmt/` (brand 1219x1227, header 1411..1482px), which pushed the gallery
wall to a height of 0.

So `static/vue/buildPlugins.ts::appCssManifestPlugin` walks the STATIC import
graph of each app entry and writes `dist/app-css.json`; `app.static_cache`
serves it (mtime-stamped, 2 s TTL, same discipline as `prelogin-assets.json`)
and `routes/pages.py` passes the per-app list into the template as `extra_css`.

Cases:
  * the manifest's shape: the five apps, sorted, de-duplicated, hashed
    `assets/*.css` only, and the ENTRY's own CSS excluded (the template links it);
  * every listed file exists on disk AND is linked by the served HTML of that
    app's shell — the half that a browser measurement would otherwise own;
  * the graph walk itself (a shared chunk reached twice appears once, the entry
    CSS is dropped, a DYNAMIC import is not followed) on a synthetic manifest;
  * the fail-safe: no manifest → `[]`, never a glob over `dist/`.

`dist/` is gitignored build output, so every case here skips — never fails — on a
checkout that has never run `bun run build`, exactly like `test_static_gate.py`.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from starlette.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
DIST_DIR = ROOT / 'static' / 'dist'
APP_CSS_MANIFEST = DIST_DIR / 'app-css.json'

# App → the shell route that renders its HTML. `portal` is checked through the
# anonymous /login page below as well, because that is the only portal shell an
# unauthenticated visitor ever sees.
AUTHED_SHELL_PATH = {
    'admin': '/admin',
    'mediavault': '/mediavault/gallery',
    'content-mgmt': '/content-mgmt/',
    'settings': '/settings',
    'portal': '/',
}


def _manifest() -> dict[str, list[str]] | None:
    """`{app: [href, …]}` from the build, or None when `dist/` was never built."""
    if not APP_CSS_MANIFEST.is_file():
        return None
    payload = json.loads(APP_CSS_MANIFEST.read_text(encoding='utf-8'))
    apps = payload.get('apps', payload) if isinstance(payload, dict) else None
    assert isinstance(apps, dict) and apps, 'app-css.json carries no `apps` map'
    return {str(app): [str(href) for href in hrefs] for app, hrefs in apps.items()}


# ══════════════════════════════════════════════════════════════════
# Section 1: the emitted manifest
# ══════════════════════════════════════════════════════════════════

def test_manifest_covers_every_app_and_is_canonical() -> None:
    """Five apps, sorted, unique, hashed `assets/*.css`, entry CSS excluded."""
    apps = _manifest()
    if apps is None:
        pytest.skip('dist/app-css.json not built (run `bun run build`)')

    assert set(apps) == set(AUTHED_SHELL_PATH), f'unexpected app set: {sorted(apps)}'
    for app, hrefs in apps.items():
        assert hrefs == sorted(set(hrefs)), f'{app}: not sorted and de-duplicated: {hrefs}'
        for href in hrefs:
            assert href.startswith('/static/dist/assets/'), f'{app}: {href} is not a shared-chunk asset'
            assert href.endswith('.css'), f'{app}: {href} is not a stylesheet'
        # The entry's own bundle is a fixed, UNHASHED output path the template
        # already links; listing it again would emit the same <link> twice.
        assert f'/{app}/assets/{app}.css' not in hrefs, f'{app}: entry CSS must not be in the extras'


def test_every_manifest_file_exists_on_disk() -> None:
    """A href the manifest names but the build did not emit is a guaranteed 404."""
    apps = _manifest()
    if apps is None:
        pytest.skip('dist/app-css.json not built (run `bun run build`)')

    missing = sorted(
        f'{app}: {href}'
        for app, hrefs in apps.items()
        for href in hrefs
        if not (ROOT / 'static' / href.removeprefix('/static/')).is_file()
    )
    assert not missing, 'app-css.json lists stylesheets that are not on disk:\n' + '\n'.join(missing)


# ══════════════════════════════════════════════════════════════════
# Section 2: the served HTML actually links them
# ══════════════════════════════════════════════════════════════════

def test_every_app_shell_links_its_stylesheets(auth_client: TestClient) -> None:
    """Each shell's HTML must contain every href the manifest lists for it.

    This is the whole fix: the `<link>` exists in the response or the browser
    renders an unstyled header (brand 1219x1219, header 1411px on the 2026-11-09
    build). Skipped without a build, like every `dist/` case here.
    """
    apps = _manifest()
    if apps is None:
        pytest.skip('dist/app-css.json not built (run `bun run build`)')

    failures: list[str] = []
    for app, hrefs in apps.items():
        if not hrefs:
            continue
        resp = auth_client.get(AUTHED_SHELL_PATH[app])
        assert resp.status_code == 200, f'{AUTHED_SHELL_PATH[app]}: expected 200, got {resp.status_code}'
        html = resp.text
        failures += [
            f'{app} ({AUTHED_SHELL_PATH[app]}): {href} is in app-css.json but not in the HTML'
            for href in hrefs
            if f'href="{href}"' not in html
        ]
    assert not failures, 'shells do not link their shared-chunk stylesheets:\n' + '\n'.join(failures)


def test_portal_login_links_its_stylesheets(client: TestClient) -> None:
    """`/login` is the one portal shell an anonymous visitor sees — and the only
    page whose stylesheets must resolve BEFORE login. A separate case because the
    `client` fixture must still be anonymous here.
    """
    apps = _manifest()
    if apps is None:
        pytest.skip('dist/app-css.json not built (run `bun run build`)')

    resp = client.get('/login')
    assert resp.status_code == 200, f'/login: expected 200, got {resp.status_code}'
    missing = [f'/login: {href}' for href in apps['portal'] if f'href="{href}"' not in resp.text]
    assert not missing, 'login shell does not link its shared-chunk stylesheets:\n' + '\n'.join(missing)


def test_loader_matches_the_manifest() -> None:
    """The server reads the same list the plugin wrote (no re-derivation)."""
    apps = _manifest()
    if apps is None:
        pytest.skip('dist/app-css.json not built (run `bun run build`)')

    from app import static_cache

    static_cache.reload_app_css()
    served = {app: static_cache.app_extra_css(app) for app in AUTHED_SHELL_PATH}
    assert served == apps


# ══════════════════════════════════════════════════════════════════
# Section 3: the graph walk (synthetic manifest, pure function)
# ══════════════════════════════════════════════════════════════════

_WALK_SCRIPT = r"""
import { collectAppCss } from './static/vue/buildPlugins.ts'

// A shared CSS file is listed by EVERY chunk that re-exports it; `_a` and `_b`
// also import each other, which a naive walk would follow forever. `_lazy` is
// reached only through `dynamicImports`, whose CSS Vite's preload helper awaits
// at runtime — linking it here would load a lazy view's stylesheet on first paint.
const manifest = {
  'src/mediavault/mediavault.ts': {
    file: 'mediavault/assets/mediavault.js',
    isEntry: true,
    css: ['mediavault/assets/mediavault.css'],
    imports: ['_a.js', '_b.js'],
    dynamicImports: ['_lazy.js'],
  },
  '_a.js': { file: 'assets/a.js', css: ['assets/Shared-AAAAAAA.css'], imports: ['_c.js'] },
  '_b.js': { file: 'assets/b.js', css: ['assets/Shared-AAAAAAA.css'], imports: ['_a.js'] },
  '_c.js': { file: 'assets/c.js', css: ['assets/Once-BBBBBBB.css'] },
  '_lazy.js': { file: 'assets/lazy.js', css: ['assets/Lazy-CCCCCCC.css'] },
}

const result = collectAppCss(manifest, 'mediavault')
process.stdout.write(JSON.stringify(result))
"""


def _bun() -> str:
    bun = shutil.which('bun')
    if bun is None:
        pytest.skip('bun is not installed here (the graph walk lives in buildPlugins.ts)')
    return bun


def test_graph_walk_dedups_and_skips_dynamic_imports() -> None:
    """One shared chunk → one entry, entry CSS dropped, lazy CSS not followed.

    Runs the real TypeScript function with `bun` rather than restating it in
    Python: a re-implementation would pass while the plugin was wrong. Note that
    the backend CI job installs no bun, so this case skips there (the frontend job
    that runs `bun run build` exercises the same code path for real).
    """
    proc = subprocess.run(  # fixed argv, no shell, cwd is the repo
        [_bun(), '--eval', _WALK_SCRIPT],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 0, f'bun failed:\n{proc.stderr}'
    assert json.loads(proc.stdout) == [
        '/static/dist/assets/Once-BBBBBBB.css',
        '/static/dist/assets/Shared-AAAAAAA.css',
    ]


def test_graph_walk_rejects_an_unknown_app() -> None:
    """A renamed entry must fail the BUILD, not silently ship an empty list."""
    proc = subprocess.run(  # fixed argv, no shell, cwd is the repo
        [_bun(), '--eval', "import { collectAppCss } from './static/vue/buildPlugins.ts';"
                           "collectAppCss({}, 'nope')"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode != 0
    assert 'no "src/nope/nope.ts" entry' in (proc.stderr + proc.stdout)


# ══════════════════════════════════════════════════════════════════
# Section 4: fail-safe
# ══════════════════════════════════════════════════════════════════

def test_missing_manifest_yields_no_links(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """No build → `[]`. Never "every CSS file in dist/", which would load the
    other four apps' stylesheets on every page."""
    from app import static_cache

    monkeypatch.setattr(static_cache, 'APP_CSS_MANIFEST', str(tmp_path / 'absent.json'))
    try:
        assert static_cache.reload_app_css() == {}
        assert static_cache.app_extra_css('mediavault') == []
    finally:
        monkeypatch.undo()
        static_cache.reload_app_css()


def test_hostile_manifest_entries_are_dropped(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """A manifest is a build artifact, but it becomes `href` attributes: only
    `/static/dist/**/*.css` survives, so a `javascript:` or traversal entry from a
    corrupted file can never reach a page."""
    from app import static_cache

    payload = tmp_path / 'app-css.json'
    payload.write_text(
        json.dumps({
            'version': 1,
            'apps': {
                'mediavault': [
                    '/static/dist/assets/AppHeader-AAAAAAA.css',
                    'javascript:alert(1)',
                    '/static/dist/../../etc/passwd',
                    '/static/dist/assets/notes.txt',
                    42,
                ],
                'broken': 'not-a-list',
            },
        }),
        encoding='utf-8',
    )
    monkeypatch.setattr(static_cache, 'APP_CSS_MANIFEST', str(payload))
    try:
        loaded = static_cache.reload_app_css()
        assert loaded == {'mediavault': ('/static/dist/assets/AppHeader-AAAAAAA.css',)}
        assert static_cache.app_extra_css('mediavault') == ['/static/dist/assets/AppHeader-AAAAAAA.css']
        assert static_cache.app_extra_css('broken') == []
    finally:
        monkeypatch.undo()
        static_cache.reload_app_css()


def test_rebuild_is_picked_up_without_a_restart(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Same staleness rule as `prelogin-assets.json`: `bun run build` rewrites
    every hash, so a cache filled once per process would keep naming files that no
    longer exist. The TTL is zeroed here instead of sleeping 2 s."""
    from app import static_cache

    manifest = tmp_path / 'app-css.json'

    def _write(href: str) -> None:
        manifest.write_text(
            json.dumps({'version': 1, 'apps': {'mediavault': [href]}}),
            encoding='utf-8',
        )

    _write('/static/dist/assets/AppHeader-OLDOLDOL.css')
    monkeypatch.setattr(static_cache, 'APP_CSS_MANIFEST', str(manifest))
    monkeypatch.setattr(static_cache, '_MANIFEST_TTL_SECONDS', 0.0)
    try:
        assert static_cache.reload_app_css() == {'mediavault': ('/static/dist/assets/AppHeader-OLDOLDOL.css',)}
        _write('/static/dist/assets/AppHeader-NEWNEWNE.css')
        assert static_cache.app_extra_css('mediavault') == ['/static/dist/assets/AppHeader-NEWNEWNE.css']
    finally:
        monkeypatch.undo()
        static_cache.reload_app_css()
