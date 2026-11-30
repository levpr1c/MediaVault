"""Comic catalog/detail APIs reuse the comic PAGE-shell permission.

Scan finding (MEDIUM): `/api/comics/list` and `/api/comics/get` used
`require_auth`, so ANY authenticated account could read comic metadata and
page paths — including an account whose only permission is `search`.

The gate is now the union of the two permissions the comic page shells already
require: `comics` (MediaVault reader, `routes/pages.py:287`) and `comics-edit`
(content-mgmt editor, `routes/pages.py:355`). Refusals use the project's flat
`{'error': ...}` body.

The tag manager's comics tab is reachable by a `tag`-only account
(`require_any_permission('tag', 'comics-edit')`), but page tagging itself
requires admin, so that account is left out of the read gate — see the report.
"""

from __future__ import annotations

import json
import sqlite3
import uuid

from werkzeug.security import generate_password_hash

from app.auth import _invalidate_users_cache
from app.config import _DB_PATH

_PASSWORD = 'pw123456'


def _make_user(username: str, perms: dict[str, bool], role: str = 'user') -> str:
    """Insert a user with an explicit permission map (raw sqlite, like conftest)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT INTO users (username, password_hash, role, permissions) VALUES (?, ?, ?, ?)',
            [username, generate_password_hash(_PASSWORD), role, json.dumps(perms)],
        )
        conn.commit()
    finally:
        conn.close()
    _invalidate_users_cache()
    return username


def _login(client, username: str) -> None:
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': username, 'password': _PASSWORD})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True, resp.text


def _unique(prefix: str) -> str:
    return f'{prefix}_{uuid.uuid4().hex[:10]}'


def _seed_comic(auth_client, rel_path: str) -> int:
    resp = auth_client.post('/api/comics/add', json={'title': 'Authz Test Comic', 'paths': [rel_path]})
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


# ── refusals ───────────────────────────────────────────────────────────────


def test_anonymous_list_gets_flat_auth_error(client):
    resp = client.get('/api/comics/list')
    assert resp.status_code == 401
    assert resp.json() == {'error': 'auth_required'}


def test_search_only_cannot_list_comics(client, auth_client):
    """A search-only account is NOT a comic reader → flat 403 on the list."""
    _seed_comic(auth_client, f'Comics/{_unique("authz")}/001.jpg')
    user = _make_user(_unique('search_only_list'), {'search': True})
    _login(client, user)

    resp = client.get('/api/comics/list')
    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'forbidden'}


def test_search_only_cannot_read_comic_detail(client, auth_client):
    """The detail endpoint (which returns every page path) is gated the same way."""
    comic_id = _seed_comic(auth_client, f'Comics/{_unique("authz")}/001.jpg')
    user = _make_user(_unique('search_only_detail'), {'search': True})
    _login(client, user)

    resp = client.post('/api/comics/get', json={'id': comic_id})
    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'forbidden'}


# ── legitimate callers still pass ──────────────────────────────────────────


def test_comics_permission_reads_list_and_page_paths(client, auth_client):
    """The reader (`comics`, the page shell's own permission) still sees everything."""
    rel = f'Comics/{_unique("authz_reader")}/001.jpg'
    comic_id = _seed_comic(auth_client, rel)
    user = _make_user(_unique('comic_reader'), {'comics': True})
    _login(client, user)

    listing = client.get('/api/comics/list')
    assert listing.status_code == 200, listing.text
    assert any(row['id'] == comic_id for row in listing.json())

    detail = client.post('/api/comics/get', json={'id': comic_id})
    assert detail.status_code == 200, detail.text
    assert detail.json()['pages'] == [{'page_number': 1, 'path': rel}]


def test_comics_edit_only_reaches_the_editor_catalog(client, auth_client):
    """The editor/picker shell needs only `comics-edit` — the union keeps it working."""
    comic_id = _seed_comic(auth_client, f'Comics/{_unique("authz_editor")}/001.jpg')
    user = _make_user(_unique('comic_editor'), {'comics-edit': True})
    _login(client, user)

    assert client.get('/api/comics/list').status_code == 200
    assert client.post('/api/comics/get', json={'id': comic_id}).status_code == 200
