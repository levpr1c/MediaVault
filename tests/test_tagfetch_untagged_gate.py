"""Finding (coverage sweep, MEDIUM): the untagged API enumerated the library.

The scan said: «The untagged route authorizes only session presence, while its
service reads all `files` rows and emits exact paths and metadata.»

`GET /api/tagfetch/untagged` held `Depends(require_auth)`, so an account whose
only page is the site search (`search`) could page through the WHOLE collection —
path, name, type, size and the tag CSV of every row — by asking for
`state=all&page=1..N`. That is the same set `/api/gallery` guards with
`require_library_enumerate()` (`view|tag|comics-edit|admin`).

The one honest exception is the search overlay (`SearchSamplesOverlay.vue:20`),
which asks for exactly `state=no_match`, page 1, comics out, no folder. That
narrow read stays open to any authenticated caller; everything that ENUMERATES
(the other states, paging, folder totals, `include_comics`) is behind the gate.

Pinned here:

1. `search`-only → 403 for `state=all`, `never_fetched`, `folder`, `page=2` and
   `include_comics`, with the project's flat `{'error': 'forbidden'}` body.
   Mutation: put the route back on bare `require_auth` → 200 with 200 paths, red.
2. `search`-only → 200 for the narrow request, and it is BOUNDED: only
   `no_match` rows, and `folders` (the per-directory census) is empty.
3. `tag` / `view` / `god` / `admin` still enumerate — no collateral. `view`
   alone may NOT widen to comics (that is the `comics` page's set, not the
   gallery's). Mutation: drop the comics check → `view` gets comic pages, red.
"""

import sqlite3

import pytest
from werkzeug.security import generate_password_hash

from app.config import _DB_PATH
from app.services.tagfetch_helpers import UNTAGGED_NO_MATCH

_ENDPOINT = '/api/tagfetch/untagged'
#: Sorts first so the narrow page-1 assertion cannot be pushed off by rows other
#: tests seeded into the shared temp DB.
_FOLDER = '0tfu'
_NEVER = f'{_FOLDER}/never.png'
_NOMATCH = f'{_FOLDER}/nomatch.png'
_TAGGED = f'{_FOLDER}/tagged.png'
_COMIC = f'{_FOLDER}/comic_page.png'


def _create_user(client, username: str, role: str, perms: dict[str, bool] | list[str]) -> None:
    resp = client.post('/api/admin/access', json={
        'username': username, 'password': 'pass1234', 'role': role,
    })
    # Idempotent: a parametrised test creates the same account on purpose, and
    # the temp DB outlives one test function.
    assert resp.status_code in (200, 400), resp.text
    users = client.get('/api/admin/access').json()['users']
    user = next(u for u in users if u['username'] == username)
    resp = client.post(f"/api/admin/access/{user['id']}/role", json={
        'role': role, 'permissions': perms,
    })
    assert resp.status_code == 200, resp.text


def _login_as(client, username: str, password: str = 'pass1234') -> None:
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True


def _insert_god(username: str, password: str) -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'god'],
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def untagged_rows():
    """Two untagged rows (one `no_match`, one `never_fetched`), one tagged, one comic page."""
    rows = [
        (_NEVER, 'never.png', '', None),
        (_NOMATCH, 'nomatch.png', '', 0),
        (_TAGGED, 'tagged.png', 'photo,cat', None),
    ]
    conn = sqlite3.connect(_DB_PATH)
    try:
        for path, name, tags, tags_found in rows:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
                (path, name, 'image', 100, 1_700_000_000, tags),
            )
            if tags_found is not None:
                conn.execute(
                    'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, ?, ?)',
                    (path, tags_found, 1_690_000_000),
                )
        # A comic PAGE: recognised by `comic_pages`, not by its path (1251 live
        # comic pages live under `Downloads/HentaiChan/…`).
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
            (_COMIC, 'comic_page.png', 'image', 100, 1_700_000_000, ''),
        )
        conn.execute(
            'INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
            (9_300_000, 1, _COMIC),
        )
        conn.commit()
    finally:
        conn.close()
    yield
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_FOLDER}/%',))
        conn.execute('DELETE FROM scan_results WHERE path LIKE ?', (f'{_FOLDER}/%',))
        conn.execute('DELETE FROM comic_pages WHERE file_path LIKE ?', (f'{_FOLDER}/%',))
        conn.commit()
    finally:
        conn.close()


# ── 1. The enumeration gate ───────────────────────────────────────────────


@pytest.mark.parametrize('query', [
    'state=all',
    'state=never_fetched',
    'page=2',
    'folder=0tfu',
    'include_comics=true',
])
def test_a_search_only_account_cannot_enumerate(auth_client, untagged_rows, query):
    _create_user(auth_client, 'tfu_search_only', 'user', {'search': True})
    _login_as(auth_client, 'tfu_search_only')

    resp = auth_client.get(f'{_ENDPOINT}?{query}')

    assert resp.status_code == 403, f'{query} answered {resp.status_code}: {resp.text[:200]}'
    assert resp.json() == {'error': 'forbidden'}
    assert _NEVER not in resp.text, 'a refused caller must not receive paths'


def test_an_anonymous_caller_gets_401(client):
    resp = client.get(_ENDPOINT)
    assert resp.status_code == 401


# ── 2. The narrow reader the search overlay actually needs ────────────────


def test_a_search_only_account_still_reads_the_no_match_pile(auth_client, untagged_rows):
    """`SearchSamplesOverlay.vue` asks exactly this and nothing else."""
    _create_user(auth_client, 'tfu_overlay_reader', 'user', {'search': True})
    _login_as(auth_client, 'tfu_overlay_reader')

    resp = auth_client.get(f'{_ENDPOINT}?state=no_match&per_page=200')

    assert resp.status_code == 200, resp.text
    body = resp.json()
    paths = [item['path'] for item in body['items']]
    assert all(item['state'] == UNTAGGED_NO_MATCH for item in body['items'])
    assert body['folders'] == [], 'the per-directory census is enumeration, not a screen row'
    assert _NOMATCH in paths or body['total'] > len(paths)
    assert _NEVER not in paths, 'never_fetched is a gated state'
    assert _TAGGED not in paths, 'a tagged row is not in the section at all'
    assert body['state'] == UNTAGGED_NO_MATCH


# ── 3. The accounts that legitimately enumerate still get the list ────────


def test_a_tag_account_still_enumerates(auth_client, untagged_rows):
    _create_user(auth_client, 'tfu_tag_only', 'user', {'tag': True})
    _login_as(auth_client, 'tfu_tag_only')

    resp = auth_client.get(f'{_ENDPOINT}?state=all&per_page=200')

    assert resp.status_code == 200, resp.text
    body = resp.json()
    paths = [item['path'] for item in body['items']]
    assert {_NOMATCH, _NEVER} <= set(paths)
    assert _TAGGED not in paths
    assert body['folders'], 'an enumerating caller keeps the folder totals'


def test_a_view_account_enumerates_but_cannot_widen_to_comics(auth_client, untagged_rows):
    """`view` is the gallery. Comic pages are the comics page's set, not its own."""
    _create_user(auth_client, 'tfu_view_only', 'user', {'view': True})
    _login_as(auth_client, 'tfu_view_only')

    listed = auth_client.get(f'{_ENDPOINT}?state=all&per_page=200')
    assert listed.status_code == 200, listed.text
    assert _COMIC not in [item['path'] for item in listed.json()['items']]

    widened = auth_client.get(f'{_ENDPOINT}?state=all&include_comics=true&per_page=200')
    assert widened.status_code == 403, widened.text
    assert widened.json() == {'error': 'forbidden'}


def test_a_comics_only_account_cannot_enumerate(auth_client, untagged_rows):
    """`comics` reads comic pages; it does not list the library."""
    _create_user(auth_client, 'tfu_comics_only', 'user', {'comics': True})
    _login_as(auth_client, 'tfu_comics_only')

    resp = auth_client.get(f'{_ENDPOINT}?state=all')

    assert resp.status_code == 403
    assert resp.json() == {'error': 'forbidden'}


def test_god_still_enumerates_with_comics(auth_client, untagged_rows):
    _insert_god('tfu_god', 'godpass123')
    _login_as(auth_client, 'tfu_god', 'godpass123')

    resp = auth_client.get(f'{_ENDPOINT}?state=all&include_comics=true&per_page=200')

    assert resp.status_code == 200, resp.text
    paths = [item['path'] for item in resp.json()['items']]
    assert {_NEVER, _NOMATCH, _COMIC} <= set(paths)


def test_the_admin_role_still_enumerates(auth_client, untagged_rows):
    """`auth_client` is the seeded admin — no collateral on the owner's account."""
    resp = auth_client.get(f'{_ENDPOINT}?state=all&include_comics=true&per_page=200')

    assert resp.status_code == 200, resp.text
    assert _NOMATCH in [item['path'] for item in resp.json()['items']]
