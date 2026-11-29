"""Finding (codex-security MEDIUM, 2026-11-29): enumeration without a library gate.

The scan said: «`api_files_without_tags()` authenticates the caller but never
checks a library or content-management permission. It reads every row from
`files`, filters for missing tags in Python, and returns the selected metadata.
This bypasses the established enumeration gate used by `/api/gallery` and the
`tag` gate.»

`routes/misc.py` held `Depends(require_auth)`, so an account whose page is the
site search (`search`, which does not list the library) could read every path,
name, type and tag CSV of the collection with one GET. Pinned here:

1. `search`-only → 403 with the project's flat `{'error': 'forbidden'}` body.
   Mutation: put the endpoint back on `require_auth` → 200 with rows, red.
   Mutation: use raw `require_any_permission` → the body becomes
   `{"error": "{'error': 'forbidden', ...}"}` (the global handler stringifies a
   dict detail), red on the exact-shape assertion.
2. `tag`-only and `god` → 200 with the same rows and the SAME response shape.
   The endpoint has no live frontend caller any more (the tagger's «Без тегов»
   badge asks `/api/gallery?untagged=true&per_page=1` instead), so no page is
   widened or broken by this — a `tag` account is exactly the account the
   endpoint always served.
3. An anonymous caller still gets 401 (that case already lives in
   `tests/test_unauthorized_access.py`; kept here as one assertion so the gate
   cannot become "auth optional" unnoticed).
"""

import sqlite3

import pytest
from werkzeug.security import generate_password_hash

from app.config import _DB_PATH

_ENDPOINT = '/api/content-mgmt/files-without-tags'
_PREFIX = 'fw_probe_'
#: `photo` is a META tag (`config.META_TAGS`), so this row has no REAL tags and
#: belongs in the answer; the other one carries a real tag and must not.
_UNTAGGED = _PREFIX + 'untagged.png'
_TAGGED = _PREFIX + 'tagged.png'
_ROW_KEYS = {'path', 'name', 'type', 'tags', 'width', 'height', 'mtime'}


# ── Helpers (same shapes the library-gate suite uses) ────────────────────


def _create_user(client, username: str, role: str, perms: dict[str, bool] | list[str]) -> None:
    resp = client.post('/api/admin/access', json={
        'username': username, 'password': 'pass1234', 'role': role,
    })
    assert resp.status_code == 200, resp.text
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
def probe_rows():
    """Two rows in `files`: one with only META tags, one with a REAL tag."""
    rows = [
        (_UNTAGGED, 'fw_probe_untagged.png', 'image', '', 320, 200, 1_700_000_000),
        (_TAGGED, 'fw_probe_tagged.png', 'image', 'photo,cat', 320, 200, 1_700_000_001),
    ]
    conn = sqlite3.connect(_DB_PATH)
    try:
        for row in rows:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, tags, width, height, mtime) '
                'VALUES (?, ?, ?, ?, ?, ?, ?)',
                list(row),
            )
        conn.commit()
    finally:
        conn.close()
    try:
        yield
    finally:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM files WHERE path LIKE ?', [_PREFIX + '%'])
            conn.commit()
        finally:
            conn.close()


# ── 1. The enumeration gate ──────────────────────────────────────────────


def test_a_search_only_account_cannot_read_the_untagged_list(auth_client, probe_rows):
    _create_user(auth_client, 'fw_search_only', 'user', {'search': True})
    _login_as(auth_client, 'fw_search_only')

    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 403, f'{_ENDPOINT} answered {resp.status_code}: {resp.text[:200]}'
    assert resp.json() == {'error': 'forbidden'}
    assert _UNTAGGED not in resp.text, 'a refused caller must not receive paths'


def test_a_comics_only_account_cannot_read_the_untagged_list(auth_client, probe_rows):
    """`comics` reads comic pages; it does not enumerate the library either."""
    _create_user(auth_client, 'fw_comics_only', 'user', {'comics': True})
    _login_as(auth_client, 'fw_comics_only')

    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 403
    assert resp.json() == {'error': 'forbidden'}


# ── 2. The accounts that legitimately enumerate still get the list ───────


def test_a_tag_account_still_gets_the_list(auth_client, probe_rows):
    """`tag` is the tagger/Files tab — the account this endpoint always served."""
    _create_user(auth_client, 'fw_tag_only', 'user', {'tag': True})
    _login_as(auth_client, 'fw_tag_only')

    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body['ok'] is True
    paths = [row['path'] for row in body['files']]
    assert _UNTAGGED in paths
    assert _TAGGED not in paths
    probe = next(row for row in body['files'] if row['path'] == _UNTAGGED)
    assert set(probe) == _ROW_KEYS, 'the response shape must not change for allowed callers'
    assert probe['width'] == 320 and probe['height'] == 200


def test_god_still_gets_the_list(auth_client, probe_rows):
    _insert_god('fw_god', 'godpass123')
    _login_as(auth_client, 'fw_god', 'godpass123')

    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 200, resp.text
    paths = [row['path'] for row in resp.json()['files']]
    assert _UNTAGGED in paths
    assert _TAGGED not in paths


def test_the_admin_role_still_gets_the_list(auth_client, probe_rows):
    """`auth_client` is the seeded admin (every permission) — no collateral."""
    resp = auth_client.get(_ENDPOINT)

    assert resp.status_code == 200, resp.text
    assert _UNTAGGED in [row['path'] for row in resp.json()['files']]


# ── 3. The gate is still a gate ──────────────────────────────────────────


def test_an_anonymous_caller_gets_401(client):
    resp = client.get(_ENDPOINT)

    assert resp.status_code == 401
