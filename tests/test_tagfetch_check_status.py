"""Tests for POST /api/check_status — per-file status for the tagfetch file list.

CONTRACT (measured, not assumed)
--------------------------------
The endpoint answers a FLAT status map::

    {"<rel path>": "<db|found|not_found|no_tags>", ...}

`{"<rel path>": {"status": ..., "saved": bool}}` was never the contract. The four
tests this file replaces were added in 04861d3 together with the manual/auto SPA
and asserted a `saved` field; `git log --all -S"'status': status, 'saved'"` and
`-S"entry['saved']"` return nothing outside that test file, i.e. no commit of
`services/tagfetch_ops.check_status` ever produced it. Both shipped frontends
consume the flat map and only the flat map:

* ``static/vue/src/content-mgmt/components/tagfetch/FileBrowser.vue:148`` —
  ``const data = (await resp.json()) as Record<string, string>`` then
  ``statusMap.value = { ...statusMap.value, ...data }``;
* ``static/legacy/tagfetch/api.js:31`` → ``manual-v2.js:272``.

So the flat map is pinned here, and `saved` is NOT reintroduced on the endpoint:
adding a field nothing reads would be a second contract, and the two frontends
would still ignore it.

WHY AUTHENTICATE INSTEAD OF WEAKENING THE GATE
-----------------------------------------------
`POST /api/check_status` is `Depends(require_auth)` at
`src/app/routes/tagfetch.py:101`. These four tests used the UNAUTHENTICATED
`client` fixture and asserted 200, so they failed 4x `assert 401 == 200` — part
of the 15-failure baseline since 2026-09-09.

The gate is correct and must not be relaxed:

* the endpoint answers per-file metadata for arbitrary caller-supplied paths
  (`rel`, `/`-prefixed, basename and media_dir-prefixed variants are all probed
  by `tagfetch_ops.check_status:71-79`), so it discloses vault layout and tag
  state to whoever can reach it;
* the repo rule is explicit — *"Don't add an endpoint without an auth
  dependency"*, and *"prefer fixing it over mirroring it"* where one is missing
  (`routes/AGENTS.md`, `tests/AGENTS.md`);
* the zero-users open-access window (`auth.py:79` synthesises an admin) means the
  gate is the ONLY thing between an anonymous request and vault contents on a
  default install.

Weakening it to make a test pass would trade a real security boundary for a
green suite. The test was wrong, not the route. Hence: authenticate with
`auth_client`, and pin the gate itself with `test_check_status_requires_auth` so
a future "just drop the dependency" edit fails loudly here.

WHY REAL ROWS INSTEAD OF PATCHES
--------------------------------
The first version of these tests patched `find_file_in_db` / `has_tags_found` /
`was_tags_not_found` on ``app.services.tagfetch_ops``. Those names are imported
there (`:25`, `:40`, `:41`) but `check_status` calls NEITHER: it answers both
questions with its own raw queries — `SELECT path, name, tags, type FROM files
WHERE path IN (...)` (`:86-94`) and `SELECT path, tags_found FROM scan_results
WHERE path IN (...)` (`:102-113`). Every patched test therefore saw an empty
database and answered `no_tags` regardless of the mock. Rows are seeded for
real here, so each assertion is about real post-state, not a mock's echo.
"""

import sqlite3

import pytest

from app.config import _DB_PATH
from app.services.cache import tagfetch_status_cache

# Paths are unique per test and removed afterwards: `tests/conftest.py` shares
# ONE temp DB across the whole suite. DELETE only — never DROP TABLE.
_P_DB = 'zz_check_status_db.png'
_P_META = 'zz_check_status_meta.png'
_P_FOUND = 'zz_check_status_found.png'
_P_MISS = 'zz_check_status_miss.png'
_P_UNKNOWN = 'zz_check_status_unknown.png'
_SEEDED = (_P_DB, _P_META, _P_FOUND, _P_MISS, _P_UNKNOWN)


def _seed() -> None:
    """Insert one row per status scenario into `files` / `scan_results`."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.executemany(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
            "VALUES (?, ?, 'image', 1, 0, ?, 1, 1, 0)",
            [
                # non-meta tag present → 'db'
                (_P_DB, _P_DB, 'photo,landscape'),
                # meta-only tag → NOT 'db': `photo` is a META tag (config.py:43),
                # true on ~96% of live rows. Reporting 'db' here would tell the
                # operator "already saved" for a file with no real tags.
                (_P_META, _P_META, 'photo'),
                # scan_results hit / miss, no usable DB tags
                (_P_FOUND, _P_FOUND, ''),
                (_P_MISS, _P_MISS, ''),
                (_P_UNKNOWN, _P_UNKNOWN, ''),
            ],
        )
        conn.executemany(
            'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, ?, 0)',
            [(_P_FOUND, 1), (_P_MISS, 0)],
        )
        conn.commit()
    finally:
        conn.close()


def _cleanup() -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.executemany('DELETE FROM files WHERE path = ?', [(p,) for p in _SEEDED])
        conn.executemany('DELETE FROM scan_results WHERE path = ?', [(p,) for p in _SEEDED])
        conn.commit()
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _status_env():
    """Seeded rows + a clean status memo, restored on both sides of the test.

    `check_status` memoises verdicts into the bounded `tagfetch_status_cache`
    (`services/cache.py`), so a leftover entry would answer the next caller
    from memory instead of the database. Cleared before AND after, because a
    failed assert must not leave the cache poisoned for the rest of the run.
    """
    _seed()
    tagfetch_status_cache.clear()
    yield
    tagfetch_status_cache.clear()
    _cleanup()


def _check(client, paths):
    """POST /api/check_status (authenticated) and return parsed JSON."""
    resp = client.post('/api/check_status', json={'paths': paths})
    assert resp.status_code == 200, resp.text
    return resp.json()


# ── Auth gate ────────────────────────────────────────────────────────────


def test_check_status_requires_auth(client):
    """Unauthenticated POST is refused; the gate is the route's own behaviour.

    Pins `Depends(require_auth)` at `routes/tagfetch.py:101`. Without this test
    the auth fix below would be invisible: the suite stays green whether the
    gate exists or not, and the next "simplification" would pass unnoticed.
    """
    resp = client.post('/api/check_status', json={'paths': [_P_DB]})
    assert resp.status_code == 401, f'gate removed or weakened: {resp.status_code} {resp.text}'


# ── Statuses ─────────────────────────────────────────────────────────────


def test_status_db_when_db_has_non_meta_tags(auth_client):
    """File row carries a non-meta tag → 'db' (already saved, nothing to fetch)."""
    assert _check(auth_client, [_P_DB]) == {_P_DB: 'db'}


def test_status_no_tags_when_only_meta_tags_in_db(auth_client):
    """Meta-only tags (`photo`) are NOT 'db' — see the seeding comment."""
    assert _check(auth_client, [_P_META]) == {_P_META: 'no_tags'}


def test_status_found_when_scan_results_recorded_a_hit(auth_client):
    """`scan_results.tags_found = 1`, no DB tags → 'found' (fetchable)."""
    assert _check(auth_client, [_P_FOUND]) == {_P_FOUND: 'found'}


def test_status_not_found_when_scan_results_recorded_a_miss(auth_client):
    """`scan_results.tags_found = 0` → 'not_found'."""
    assert _check(auth_client, [_P_MISS]) == {_P_MISS: 'not_found'}


def test_status_db_wins_over_scan_markers(auth_client):
    """Precedence is db > found > not_found > no_tags.

    A row with `photo,landscape` plus a `tags_found = 0` marker must still
    answer 'db': the tags are physically on the row, so re-fetching is wasted.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, 0)',
            (_P_DB,),
        )
        conn.commit()
    finally:
        conn.close()
    assert _check(auth_client, [_P_DB]) == {_P_DB: 'db'}


def test_status_no_tags_when_nothing_is_known(auth_client):
    """Unknown path → 'no_tags', the catch-all that keeps the file in scope."""
    assert _check(auth_client, [_P_UNKNOWN]) == {_P_UNKNOWN: 'no_tags'}


# ── Shape of the answer ───────────────────────────────────────────────────


def test_response_is_a_flat_status_map(auth_client):
    """Every value is a plain status STRING, never a nested object.

    Load-bearing: `FileBrowser.vue:148` casts the response to
    `Record<string, string>` and spreads it into `statusMap`. The cast is
    unchecked, so a dict-valued entry would not raise — the tile would just
    silently lose its status badge. `saved` is deliberately absent; see the
    module docstring.
    """
    paths = [_P_DB, _P_META, _P_FOUND, _P_MISS, _P_UNKNOWN]
    result = _check(auth_client, paths)

    assert set(result) == set(paths), f'paths lost: {result}'
    for path in paths:
        assert isinstance(result[path], str), f'{path}: {result[path]!r} is not a string'
        assert result[path] in ('db', 'found', 'not_found', 'no_tags'), f'unknown status {result[path]!r}'


def test_empty_path_list_returns_empty_map(auth_client):
    """No paths → `{}`; the handler short-circuits before touching the DB."""
    assert _check(auth_client, []) == {}


def test_absent_paths_key_is_tolerated(auth_client):
    """A body with no `paths` key is an empty list, not a 500."""
    resp = auth_client.post('/api/check_status', json={})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {}
