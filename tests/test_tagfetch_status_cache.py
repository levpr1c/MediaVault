"""Finding (coverage sweep, MEDIUM): status lookups grew process memory forever.

The scan said: «`check_status` uses the process-global `browse_status_cache` as
an unbounded dictionary. For each uncached caller path it writes
`(status, now)`.»

The key is a caller-supplied PATH, so any authenticated account could add one
entry per request and never let go: 3000 requests, 3000 strings, forever. The
fix is the project's `TTLCache` (`services/cache.py` — the JoyReactor prefetch
caches moved onto it too), swept before every read, capped at
`TAGFETCH_STATUS_CACHE_MAX` entries, and never fed an unresolved answer.

Pinned here:

1. 500 DISTINCT paths → the cache stops at its cap (was: 500 entries and rising).
2. A repeat path is answered from the cache — proven by deleting the row between
   the two calls, so only a cache hit can still say `db`.
   Mutation: skip the write → second call says `no_tags`, red.
3. A path nothing is known about is NOT cached, so the answer is not frozen for
   the TTL. Mutation: cache `no_tags` too → the cache is non-empty, red.
4. The request itself is capped: 501 distinct paths → 400 `too_many_paths`
   (was: one `SELECT … IN (:p0…:pN)` of any size).
"""

import sqlite3

import pytest

from app.config import _DB_PATH
from app.services.cache import TAGFETCH_STATUS_CACHE_MAX, tagfetch_status_cache

_PREFIX = 'zzsc'
_ENDPOINT = '/api/check_status'


def _rel(name: str) -> str:
    return f'{_PREFIX}/{name}'


def _seed(count: int) -> list[str]:
    paths = [_rel(f'p{idx:04d}.png') for idx in range(count)]
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.executemany(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) '
            "VALUES (?, ?, 'image', 1, 0, 'cat')",
            [(path, path.rsplit('/', 1)[-1]) for path in paths],
        )
        conn.commit()
    finally:
        conn.close()
    return paths


def _cleanup() -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}/%',))
        conn.commit()
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _clean_status_cache():
    """The status cache is process-global, like the temp DB."""
    tagfetch_status_cache.clear()
    yield
    tagfetch_status_cache.clear()
    _cleanup()


def _check(client, paths):
    resp = client.post(_ENDPOINT, json={'paths': paths})
    assert resp.status_code == 200, resp.text
    return resp.json()


# ── 1. Bounded ───────────────────────────────────────────────────────────


def test_500_distinct_paths_stop_at_the_cap(auth_client):
    paths = _seed(500)

    result = _check(auth_client, paths)

    assert len(result) == 500, 'every path is still answered'
    assert len(tagfetch_status_cache) == TAGFETCH_STATUS_CACHE_MAX, (
        f'the cache must stop at {TAGFETCH_STATUS_CACHE_MAX}, got {len(tagfetch_status_cache)}'
    )
    assert len(tagfetch_status_cache) < len(paths)


def test_the_request_itself_is_capped(auth_client):
    paths = [_rel(f'overflow{idx:04d}.png') for idx in range(501)]

    resp = auth_client.post(_ENDPOINT, json={'paths': paths})

    assert resp.status_code == 400, resp.text
    assert resp.json() == {'error': 'too_many_paths'}
    assert len(tagfetch_status_cache) == 0, 'a refused request must not touch the cache'


# ── 2. Repeat path served from cache ─────────────────────────────────────


def test_a_repeat_path_is_served_from_the_cache(auth_client):
    _seed(1)
    path = _rel('p0000.png')

    assert _check(auth_client, [path]) == {path: 'db'}

    # Delete the row the cache is standing in for: only a hit can still say 'db'.
    _cleanup()
    assert _check(auth_client, [path]) == {path: 'db'}

    # …and clearing the cache puts the database back in charge.
    tagfetch_status_cache.clear()
    assert _check(auth_client, [path]) == {path: 'no_tags'}


# ── 3. Unresolved answers are not cached ─────────────────────────────────


def test_unknown_paths_are_not_cached(auth_client):
    paths = [_rel(f'missing{idx:02d}.png') for idx in range(20)]

    result = _check(auth_client, paths)

    assert result == {path: 'no_tags' for path in paths}
    assert len(tagfetch_status_cache) == 0, (
        '«nothing known yet» is not a verdict: caching it would freeze the gap for the TTL'
    )
