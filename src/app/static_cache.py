"""Cache-Control for the static mounts.

Starlette's StaticFiles sends ETag/Last-Modified only, so a browser revalidates
every asset on every load. Vite names its chunks by content hash
(`GalleryView-B4HfAi0x.js`) EXCEPT the entry chunks (`mediavault.js`,
`admin.js`, ...), and no other allow-listed dir is versioned at all.

Rule:
  * hash-shaped filename -> `public, max-age=31536000, immutable`;
  * everything else       -> `no-cache` (revalidate, so a deploy is visible
                             on the next load).

Экспорт: is_hashed_asset, cache_control_for, CacheControlledStatic,
         UNAUTHENTICATED_STATIC_PREFIXES, static_allowed_unauthenticated
"""

import os
import posixpath

from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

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
    which is what keeps word-like tails out: `Unbounded-cyrillic.woff2` and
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
# The login / setup / home shells must boot BEFORE anyone can log in, so
# exactly what those three templates reference stays anonymous:
#   * dist/portal/* — portal.js/css (templates/{login,setup,home}.html)
#   * dist/assets/* — the shared ES chunks + font files the single-config build
#                     emits OUTSIDE the per-app dirs (`vue-i18n-<hash>.js`,
#                     `i18n-<hash>.js`, `MedeoSansVariable...woff2`). The portal
#                     entry imports them, so without this prefix `/login` and
#                     `/setup` load a bundle that 404s its own dependencies and
#                     never mounts — measured, not theoretical. They are built
#                     JS/CSS/font output, the same class of file as dist/portal/;
#                     no source lives in dist/ (sourcemaps are off).
#   * favicon/*     — the <link rel="icon"> of every shell
#   * fonts/*       — self-hosted faces referenced from css/
#   * css/*         — the hand-rolled stylesheets the templates link
# Everything else — the other `dist/<build>/**` — answers 404 until the session
# is authenticated. 404, not 403: a 403 confirms the file exists, which is the
# enumeration the gate is meant to stop.
#
# Zero users is deliberately NOT represented here. The middleware skips this
# gate entirely while the `users` table is empty (bootstrap needs /setup), so
# the open-access window stays a whole-app property, not a per-path one.
UNAUTHENTICATED_STATIC_PREFIXES = (
    '/static/css/',
    '/static/dist/assets/',
    '/static/dist/portal/',
    '/static/favicon/',
    '/static/fonts/',
)

# Exact files outside those prefixes that an open page needs. `login.html`,
# `setup.html` and `home.html` each load exactly one shell script in <head>:
# `/static/dist/shell/boot.js` — the pre-paint boot (theme / effects cookie /
# log level) plus the CSRF `fetch` hook, built from
# `static/vue/src/shell/prepaint.ts`. Exact path, not a prefix: the rest of
# `dist/` stays a post-login asset.
UNAUTHENTICATED_STATIC_FILES = frozenset({
    '/static/dist/shell/boot.js',
})


def static_allowed_unauthenticated(path: str) -> bool:
    """True if `path` may be served without a session (users exist).

    Normalised first, so `/static/css/../../legacy/x` cannot borrow the css
    prefix (`posixpath.normpath` collapses it to `/legacy/x`).
    """
    normalized = posixpath.normpath(path)
    if normalized in UNAUTHENTICATED_STATIC_FILES:
        return True
    return any(normalized.startswith(prefix) for prefix in UNAUTHENTICATED_STATIC_PREFIXES)


# ── S1: per-mount extension allow-list ───────────────────────────────────
# The auth gate above decides WHO may read these mounts; this decides WHAT is
# readable at all — measured on disk, not guessed:
#   * css/** is 4 .css; fonts/** is 6 .woff2; favicon/** is 4 .svg.
#   * dist/** is the six Vite builds plus the shell bundle: .js/.css plus
#     .woff/.woff2 chunks. `dist/shell/boot.js` is the one pre-login file the
#     auth gate above lifts out of it.
# The `legacy` mount is GONE: `static/legacy/` was deleted in pass 2 and its live
# modules are TypeScript under `static/vue/src/shell/`, built into `dist/`.
# A path outside the set answers 404 through StaticFiles' own error path, so
# it is indistinguishable from a missing file.
STATIC_MOUNT_EXTENSIONS: dict[str, frozenset[str]] = {
    'css': frozenset({'.css'}),
    'dist': frozenset({
        '.js', '.css', '.map',
        '.woff', '.woff2', '.ttf', '.otf',
        '.svg', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.ico',
        '.json', '.wasm',
    }),
    'favicon': frozenset({'.svg', '.ico', '.png'}),
    'fonts': frozenset({'.woff2', '.woff'}),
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
