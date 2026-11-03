"""Cache-Control for the static mounts.

Starlette's StaticFiles sends ETag/Last-Modified only, so a browser revalidates
every asset on every load. Vite names its chunks by content hash
(`GalleryView-B4HfAi0x.js`) EXCEPT the entry chunks (`mediavault.js`,
`admin.js`, ...), and no other allow-listed dir is versioned at all.

Rule:
  * hash-shaped filename -> `public, max-age=31536000, immutable`;
  * everything else       -> `no-cache` (revalidate, so a deploy is visible
                             on the next load).

Экспорт: is_hashed_asset, cache_control_for, CacheControlledStatic
"""

import os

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


class CacheControlledStatic(StaticFiles):
    """StaticFiles that stamps Cache-Control per filename. Resolution is untouched."""

    def file_response(self, full_path, stat_result, scope, status_code: int = 200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        # Also reaches NotModifiedResponse (304), so a revalidation keeps the policy.
        response.headers['Cache-Control'] = cache_control_for(os.fspath(full_path))
        return response
