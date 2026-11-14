"""Cache-Control for the static mounts + the anonymous `dist/` allow-list.

Starlette's StaticFiles sends ETag/Last-Modified only, so a browser revalidates
every asset on every load. Vite names its chunks by content hash
(`GalleryView-B4HfAi0x.js`) EXCEPT the entry chunks (`mediavault.js`,
`admin.js`, ...), and no other allow-listed dir is versioned at all.

Rule:
  * hash-shaped filename -> `public, max-age=31536000, immutable`;
  * everything else       -> `no-cache` (revalidate, so a deploy is visible
                             on the next load).

Экспорт: is_hashed_asset, cache_control_for, CacheControlledStatic,
         UNAUTHENTICATED_STATIC_PREFIXES, UNAUTHENTICATED_STATIC_FILES,
         prelogin_assets, reload_prelogin_assets, static_allowed_unauthenticated,
         app_extra_css, reload_app_css
"""

import json
import os
import posixpath
import threading
import time

from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

from .logging_setup import get_logger

log = get_logger(__name__)

IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
REVALIDATE_CACHE_CONTROL = 'no-cache'

# base64url alphabet Vite's `[hash]` is drawn from.
_HASH_CHARS = frozenset(
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
)
_MIN_HASH_LEN = 8


def is_hashed_asset(name: str) -> bool:
    """True if the filename ends in a Vite content hash (`name-<hash>.ext`).

    The hash is the last `-`-separated segment of the stem: 8+ base64url chars.
    It must also contain one non-lowercase char (uppercase, digit, `-` or `_`),
    which is what keeps word-like tails out: `favicon-admin.svg` and
    `find-originals.ts` are NOT hashes and must stay revalidated. A hash that
    itself contains a `-` (`foo-B-s5c2Kn.js`) therefore falls to `no-cache`;
    that is the safe direction, since a false positive would serve a mutable
    entry chunk as immutable forever.
    """
    stem, dot, _ext = os.path.basename(name).rpartition('.')
    if not dot:
        return False
    _head, dash, tail = stem.rpartition('-')
    if not dash or len(tail) < _MIN_HASH_LEN:
        return False
    if any(c not in _HASH_CHARS for c in tail):
        return False
    return any(not c.islower() for c in tail)


def cache_control_for(name: str) -> str:
    """Cache-Control value for one static path."""
    return IMMUTABLE_CACHE_CONTROL if is_hashed_asset(name) else REVALIDATE_CACHE_CONTROL


# ── Unauthenticated static allow-list ─────────────────────────────────────
# The mounts carry no auth of their own: an `app.mount()` is a Starlette
# sub-app, so FastAPI `Depends` never runs for it and `auth_redirect` used to
# skip /static/ wholesale. That left every built bundle readable before login.
# The gate lives in `app/__init__.py:auth_redirect_middleware` (it needs the
# session, which only the outer ServerSessionMiddleware provides); this list is
# its policy.
#
# The login / setup / home shells must boot BEFORE anyone can log in, and what
# they load is a BUILD FACT, not a naming convention:
#   * `dist/portal/*` + the shared chunks and fonts it imports — enumerated at
#     build time by `static/vue/buildPlugins.ts` into
#     `dist/prelogin-assets.json`. The list is exact paths, never a prefix:
#     `/static/dist/assets/` alone holds 84 lazy chunks (admin views such as
#     `AccessView-*`, content-mgmt views, `useAdminStore`, their CSS), so a
#     prefix would leave the entry chunks gated while their dependencies were
#     public — a gate that hides the door and opens the walls.
#   * favicon/*     — the <link rel="icon"> of every shell
# `static/css/*` and `static/fonts/*` USED to be here: they were the hand-rolled
# stylesheets and self-hosted faces `templates/base.html` linked. That template
# and its three extender pages are deleted (2026-11-15), the two directories are
# deleted with them, and every surviving shell gets its CSS and woff2 from the
# Vite bundles (`@fontsource/unbounded` + the per-build `style.css`). Dropping
# the two prefixes is what keeps this list describing files that exist —
# an allow-list entry for a deleted directory is a policy nobody can test.
#
# Everything else — the other `dist/<build>/**` — answers 404 until the session
# is authenticated. 404, not 403: a 403 confirms the file exists, which is the
# enumeration the gate is meant to stop.
#
# Zero users is deliberately NOT represented here. The middleware skips this
# gate entirely while the `users` table is empty (bootstrap needs /setup), so
# the open-access window stays a whole-app property, not a per-path one.
UNAUTHENTICATED_STATIC_PREFIXES = (
    '/static/favicon/',
)

# Exact files outside those prefixes that an open page needs. `login.html`,
# `setup.html` and `home.html` each load exactly one shell script in <head>:
# `/static/dist/shell/boot.js` — the pre-paint boot (theme / effects cookie /
# log level) plus the CSRF `fetch` hook, built from
# `static/vue/src/shell/prepaint.ts` and by a SEPARATE build step, so it is
# never in the apps manifest. Exact path, not a prefix: the rest of `dist/`
# stays a post-login asset.
UNAUTHENTICATED_STATIC_FILES = frozenset({
    '/static/dist/shell/boot.js',
})

# This file is written by the `apps` Vite step (`buildPlugins.ts`).
PRELIGN_ASSETS_MANIFEST = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'static', 'dist', 'prelogin-assets.json',
)

# Cold-start rule: a checkout that has never run `bun run build` has no
# manifest. Never fall back to a `dist/` prefix that re-opens everything — the
# portal bundle is enough for `/setup` to render, and the missing fonts/chunks
# are a louder and more honest symptom than a public admin chunk.
_FALLBACK_DIST_PREFIXES = ('/static/dist/portal/',)

_prelogin_cache: frozenset[str] | None = None

# How often a request that can reach the manifest (`/static/dist/**`) may stat it.
# 2 s is enough for a `bun run build` to be picked up while the dev server keeps
# running, and cheap enough that a gallery loading hundreds of chunks stats the
# manifest at most once per window instead of once per asset.
_MANIFEST_TTL_SECONDS = 2.0

# Stat identity of the manifest the current `_prelogin_cache` was built from.
# `(st_mtime_ns, st_size)`, or None while the file does not exist.
_prelogin_stamp: tuple[int, int] | None = None
_prelogin_checked_at = 0.0
_prelogin_lock = threading.Lock()


def _read_prelogin_manifest() -> frozenset[str] | None:
    """The exact anonymous set from `dist/prelogin-assets.json`, or None."""
    try:
        with open(PRELIGN_ASSETS_MANIFEST, encoding='utf-8') as fh:
            payload = json.load(fh)
    except (OSError, ValueError):
        return None
    files = payload.get('files') if isinstance(payload, dict) else payload
    if not isinstance(files, list):
        return None
    paths = frozenset(
        posixpath.normpath(entry)
        for entry in files
        if isinstance(entry, str) and entry.startswith('/static/dist/')
    )
    return paths or None


def prelogin_assets() -> frozenset[str]:
    """The anonymous `dist/` set, re-read when the build manifest moves.

    ❗ THE FAILURE MODE THIS REPLACES, so nobody "optimises" the stat away: the
    cache used to be filled once per process. `bun run build` rewrites every
    content hash in `prelogin-assets.json`, so a running server kept the set of
    filenames from the PREVIOUS build; the new ones were not in it, the gate
    answered 404, `portal.js` and its chunks never loaded and `/login` rendered
    an EMPTY <body> — no form, no server error, only `Failed to load resource:
    404` in the console. A server restart "fixed" it. That is the whole bug.

    So: stat the manifest (mtime_ns + size) at most once per
    `_MANIFEST_TTL_SECONDS`, and re-read it only when it moved. The stat runs
    only for paths the set governs — see `static_allowed_unauthenticated`, which
    calls this after the fixed prefixes have already matched.

    Never fails open: a reload that finds the manifest missing, unreadable or
    carrying no paths keeps the PREVIOUS set (a slightly old list is strictly
    better than a prefix that re-opens `dist/`) and logs one warning.

    Cold start is unchanged: no manifest at all → empty set → the gate falls
    back to `dist/portal/` + `shell/boot.js` (`_FALLBACK_DIST_PREFIXES`).
    """
    cached = _prelogin_cache
    if cached is not None and time.monotonic() - _prelogin_checked_at < _MANIFEST_TTL_SECONDS:
        return cached
    with _prelogin_lock:
        return _resolved_prelogin()


def _stat_manifest() -> tuple[int, int] | None:
    """Identity of the manifest file right now, or None if it is not there."""
    try:
        st = os.stat(PRELIGN_ASSETS_MANIFEST)
    except OSError:
        return None
    return (st.st_mtime_ns, st.st_size)


def _resolved_prelogin() -> frozenset[str]:
    """Cold start and staleness reload; caller holds `_prelogin_lock`.

    Must not be re-entered (`_prelogin_lock` is a plain Lock), which is why
    `reload_prelogin_assets` drops the cache and then calls the public function.
    """
    global _prelogin_cache, _prelogin_stamp, _prelogin_checked_at

    now = time.monotonic()
    if _prelogin_cache is not None and now - _prelogin_checked_at < _MANIFEST_TTL_SECONDS:
        # Another request refreshed while this one waited for the lock.
        return _prelogin_cache

    if _prelogin_cache is None:
        _prelogin_stamp = _stat_manifest()
        _prelogin_checked_at = now
        loaded = _read_prelogin_manifest()
        if loaded is None:
            log.warning(
                'prelogin asset manifest missing — anonymous /static/dist/ limited to dist/portal/ + shell/boot.js; run `bun run build`',
                manifest=PRELIGN_ASSETS_MANIFEST,
            )
            loaded = frozenset()
        _prelogin_cache = loaded
        return loaded

    _prelogin_checked_at = now
    stamp = _stat_manifest()
    if stamp == _prelogin_stamp:
        return _prelogin_cache

    # The file moved (or vanished). Consume the new identity either way, so a
    # manifest that stays broken is warned about once, not once per window.
    _prelogin_stamp = stamp
    loaded = _read_prelogin_manifest()
    if loaded is None:
        log.warning(
            'prelogin asset manifest changed but is unreadable or empty — keeping the previous anonymous set',
            manifest=PRELIGN_ASSETS_MANIFEST,
            assets=len(_prelogin_cache),
        )
        return _prelogin_cache
    _prelogin_cache = loaded
    log.info('prelogin asset manifest reloaded — a rebuild was picked up without a restart', assets=len(loaded))
    return loaded


def reload_prelogin_assets() -> frozenset[str]:
    """Drop the cached manifest (tests, or a rebuild picked up without restart)."""
    global _prelogin_cache, _prelogin_stamp, _prelogin_checked_at
    with _prelogin_lock:
        _prelogin_cache = None
        _prelogin_stamp = None
        _prelogin_checked_at = 0.0
    return prelogin_assets()


def static_allowed_unauthenticated(path: str) -> bool:
    """True if `path` may be served without a session (users exist).

    Normalised first, so `/static/css/../../legacy/x` cannot borrow the css
    prefix (`posixpath.normpath` collapses it to `/legacy/x`). `dist/` paths are
    matched EXACTLY against the build manifest; the only prefix that survives in
    the no-manifest case is the portal bundle directory.
    """
    normalized = posixpath.normpath(path)
    if normalized in UNAUTHENTICATED_STATIC_FILES:
        return True
    if any(normalized.startswith(prefix) for prefix in UNAUTHENTICATED_STATIC_PREFIXES):
        return True
    # Only `dist/` reads the manifest, so only `dist/` pays for the staleness
    # check (`prelogin_assets` stats it at most once per TTL). Nothing else can
    # match below this line.
    if not normalized.startswith('/static/dist/'):
        return False
    exact = prelogin_assets()
    if normalized in exact:
        return True
    return not exact and any(normalized.startswith(prefix) for prefix in _FALLBACK_DIST_PREFIXES)


# ── Per-app shared-chunk stylesheets (`dist/app-css.json`) ────────────────
# What this solves: `templates/**` is hand-written HTML, so Vite never injects
# the `<link>` for a stylesheet that belongs to a SHARED chunk. `cssCodeSplit`
# gives every entry its own `<app>/assets/<app>.css` (hardcoded in the template)
# plus one hashed CSS asset per shared chunk — `assets/AppHeader-<hash>.css` is
# imported STATICALLY by the mediavault and content-mgmt entries, and no runtime
# helper fetches it (`__vite__mapDeps` covers dynamic imports only). Measured
# 2026-11-09: without that link the brand logo rendered 1219x1219 and the header
# 1411px, `#appHeader` swallowed the viewport and the gallery wall fell to a
# height of 0. `dist/app-css.json` is written by the `apps` Vite step
# (`static/vue/buildPlugins.ts` → `appCssManifestPlugin`) and holds only those
# hashed extras: the entry's own CSS is excluded because the template already
# links it and its path is a fixed output contract.
APP_CSS_MANIFEST = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    'static', 'dist', 'app-css.json',
)

# app name → absolute hrefs. Immutable once loaded; replaced wholesale on reload.
_app_css_cache: dict[str, tuple[str, ...]] | None = None
_app_css_stamp: tuple[int, int] | None = None
_app_css_checked_at = 0.0
# The "no build here" warning is per process, not per request: a checkout that
# never ran `bun run build` would otherwise log it on every page render.
_app_css_missing_warned = False
_app_css_lock = threading.Lock()


def _stat_app_css() -> tuple[int, int] | None:
    """Identity of the app-css manifest right now, or None if it is not there."""
    try:
        st = os.stat(APP_CSS_MANIFEST)
    except OSError:
        return None
    return (st.st_mtime_ns, st.st_size)


def _read_app_css_manifest() -> dict[str, tuple[str, ...]] | None:
    """`{app: (href, …)}` from `dist/app-css.json`, or None when unusable.

    Accepts either the wrapped shape the plugin writes (`{"apps": {...}}`) or a
    bare `{app: [...]}` mapping. Only `/static/dist/**/*.css` strings survive
    the filter: this list ends up in a `href`, so a manifest that grew a
    `javascript:` entry (or a `..` traversal) must not reach the page.
    """
    try:
        with open(APP_CSS_MANIFEST, encoding='utf-8') as fh:
            payload = json.load(fh)
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    inner = payload.get('apps')
    raw = inner if isinstance(inner, dict) else payload
    parsed: dict[str, tuple[str, ...]] = {}
    for app, entries in raw.items():
        if not isinstance(app, str) or not isinstance(entries, list):
            continue
        hrefs = tuple(
            posixpath.normpath(entry)
            for entry in entries
            if isinstance(entry, str) and entry.startswith('/static/dist/') and entry.endswith('.css')
        )
        if hrefs:
            parsed[app] = hrefs
    return parsed


def app_extra_css(app: str) -> list[str]:
    """Hashed shared-chunk stylesheets a shell must link, for one app name.

    Same staleness rule as `prelogin_assets`: stat the manifest at most once per
    `_MANIFEST_TTL_SECONDS` and re-read it only when it moved, so a `bun run
    build` is picked up without a restart.

    Fails SAFE, never open: no manifest (or an unreadable one) → `[]` and one
    warning per process. Falling back to "every CSS file in `dist/`" would load
    the other four apps' stylesheets on every page and re-open exactly the
    cross-app leakage this list is narrow to avoid.
    """
    with _app_css_lock:
        loaded = _resolved_app_css()
    return list(loaded.get(app, ()))


def _resolved_app_css() -> dict[str, tuple[str, ...]]:
    """Cold start and staleness reload; caller holds `_app_css_lock`."""
    global _app_css_cache, _app_css_stamp, _app_css_checked_at, _app_css_missing_warned

    now = time.monotonic()
    if _app_css_cache is not None and now - _app_css_checked_at < _MANIFEST_TTL_SECONDS:
        return _app_css_cache

    if _app_css_cache is None:
        _app_css_stamp = _stat_app_css()
        _app_css_checked_at = now
        loaded = _read_app_css_manifest()
        if loaded is None:
            if not _app_css_missing_warned:
                _app_css_missing_warned = True
                log.warning(
                    'app css manifest missing — shells link only their entry CSS; run `bun run build`',
                    manifest=APP_CSS_MANIFEST,
                )
            loaded = {}
        _app_css_cache = loaded
        return loaded

    _app_css_checked_at = now
    stamp = _stat_app_css()
    if stamp == _app_css_stamp:
        return _app_css_cache

    # The file moved (or vanished). Consume the new identity either way.
    _app_css_stamp = stamp
    loaded = _read_app_css_manifest()
    if loaded is None:
        log.warning(
            'app css manifest changed but is unreadable — keeping the previous stylesheet list',
            manifest=APP_CSS_MANIFEST,
        )
        return _app_css_cache
    _app_css_cache = loaded
    log.info('app css manifest reloaded — a rebuild was picked up without a restart', apps=len(loaded))
    return loaded


def reload_app_css() -> dict[str, tuple[str, ...]]:
    """Drop the cached manifest (tests, or a rebuild picked up without restart)."""
    global _app_css_cache, _app_css_stamp, _app_css_checked_at, _app_css_missing_warned
    with _app_css_lock:
        _app_css_cache = None
        _app_css_stamp = None
        _app_css_checked_at = 0.0
        _app_css_missing_warned = False
        return _resolved_app_css()


# ── S1: per-mount extension allow-list ───────────────────────────────────
# The auth gate above decides WHO may read these mounts; this decides WHAT is
# readable at all — measured on disk, not guessed:
#   * favicon/** is 4 .svg.
#   * dist/** is the three Vite build steps plus the shell boot bundle: .js/.css
#     plus .woff/.woff2 chunks. `dist/shell/boot.js` is the one pre-login file the
#     auth gate above lifts out of it.
# The `legacy` mount is GONE: `static/legacy/` was deleted in pass 2 and its live
# modules are TypeScript under `static/vue/src/shell/`, built into `dist/`.
# `css` and `fonts` went the same way on 2026-11-15: their only readers were
# `templates/base.html` and the two tagfetch templates, all three deleted, and the
# SPA builds bundle their own stylesheets and woff2. An entry here for a directory
# that no longer exists is an allow-list nobody can exercise.
# A path outside the set answers 404 through StaticFiles' own error path, so
# it is indistinguishable from a missing file.
STATIC_MOUNT_EXTENSIONS: dict[str, frozenset[str]] = {
    'dist': frozenset({
        '.js', '.css', '.map',
        '.woff', '.woff2', '.ttf', '.otf',
        '.svg', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.ico',
        '.json', '.wasm',
    }),
    'favicon': frozenset({'.svg', '.ico', '.png'}),
}


class CacheControlledStatic(StaticFiles):
    """StaticFiles that stamps Cache-Control per filename. Resolution is untouched.

    `allowed_extensions` (S1) rejects anything whose suffix is not in the set
    with the same 404 StaticFiles uses for a missing file — a `.ts`, `.md` or
    any other un-fetched artifact is then unreachable even with a session.
    """

    def __init__(self, *args, allowed_extensions=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.allowed_extensions = (
            None if allowed_extensions is None
            else frozenset(ext.lower() for ext in allowed_extensions)
        )

    async def get_response(self, path, scope):
        if self.allowed_extensions is not None:
            ext = os.path.splitext(path)[1].lower()
            if ext not in self.allowed_extensions:
                raise HTTPException(status_code=404)
        return await super().get_response(path, scope)

    def file_response(self, full_path, stat_result, scope, status_code: int = 200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        # Also reaches NotModifiedResponse (304), so a revalidation keeps the policy.
        response.headers['Cache-Control'] = cache_control_for(os.fspath(full_path))
        return response
