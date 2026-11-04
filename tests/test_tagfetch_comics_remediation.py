"""F-14: open /api/* gates for tagfetch.py + comics.py.

F-14 (HIGH): unassessed open /api/* cluster. These read-only data endpoints
were fully open (no auth) — an anonymous client could enumerate file tag
status, popular tags, tag categories, and comic titles/pages (path disclosure).

Fix: all 8 endpoints are async routes → `Depends(require_auth)` (project
idiom). They are read-only (no DB writes), so `require_auth` (not
`require_admin`) is correct — regular users legitimately read comics/tags.

Endpoints gated:
  tagfetch.py:
    POST /api/auto_status      (api_auto_status)      — per-file tag status
    POST /api/check_status     (api_check_status)     — per-file tag status
    GET  /api/popular_tags     (api_popular_tags_get) — global tag counts
    GET  /api/categories       (api_categories_get)   — tag categories/colors
  comics.py:
    GET  /api/comics/list      (api_comics_list)      — list all comics
    POST /api/comics/get       (api_comics_get)       — comic detail + pages

PoC: one test per endpoint — anon → 401; authed → works as before.

Two endpoints in this file were DELETED after the F-14 pass because nothing
called them: `POST /api/popular_tags` (the GET sibling is the live one) and
`GET /api/comics/search`. Their tests now assert the paths are gone (404).
"""

# ── tagfetch.py: /api/auto_status ────────────────────────────────────────────


def test_auto_status_requires_auth(client):
    """(F-14) anon POST /api/auto_status → 401."""
    resp = client.post('/api/auto_status', json={'paths': ['a.png']})
    assert resp.status_code == 401


def test_auto_status_works_authed(auth_client):
    """(F-14) authed POST /api/auto_status → 200 (empty paths → {})."""
    resp = auth_client.post('/api/auto_status', json={'paths': []})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {}


# ── tagfetch.py: /api/check_status ───────────────────────────────────────────


def test_check_status_requires_auth(client):
    """(F-14) anon POST /api/check_status → 401."""
    resp = client.post('/api/check_status', json={'paths': ['a.png']})
    assert resp.status_code == 401


def test_check_status_works_authed(auth_client):
    """(F-14) authed POST /api/check_status → 200 (empty paths → {})."""
    resp = auth_client.post('/api/check_status', json={'paths': []})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {}


# ── tagfetch.py: GET /api/popular_tags ───────────────────────────────────────


def test_popular_tags_get_requires_auth(client):
    """(F-14) anon GET /api/popular_tags → 401."""
    resp = client.get('/api/popular_tags')
    assert resp.status_code == 401


def test_popular_tags_get_works_authed(auth_client):
    """(F-14) authed GET /api/popular_tags → 200 with tags list."""
    resp = auth_client.get('/api/popular_tags')
    assert resp.status_code == 200, resp.text
    assert 'tags' in resp.json()


# ── tagfetch.py: POST /api/popular_tags (DELETED) ────────────────────────────


def test_popular_tags_post_endpoint_is_gone(client, auth_client):
    """(F-14) POST /api/popular_tags was deleted — only the GET sibling remains.

    The GET is the endpoint the SPA and the legacy gallery actually call; the
    POST (contextual counts for a path list) had zero callers. The path itself
    survives as GET-only, so the removed method answers 405, not 404.
    """
    assert client.post('/api/popular_tags', json={'paths': ['a.png']}).status_code == 405
    assert auth_client.post('/api/popular_tags', json={'paths': []}).status_code == 405
    assert auth_client.get('/api/popular_tags').status_code == 200


# ── tagfetch.py: GET /api/categories ─────────────────────────────────────────


def test_categories_get_requires_auth(client):
    """(F-14) anon GET /api/categories → 401."""
    resp = client.get('/api/categories')
    assert resp.status_code == 401


def test_categories_get_works_authed(auth_client):
    """(F-14) authed GET /api/categories → 200 with categories payload."""
    resp = auth_client.get('/api/categories')
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert 'categories' in data
    assert 'members' in data


# ── comics.py: GET /api/comics/search (DELETED) ─────────────────────────────


def test_comics_search_endpoint_is_gone(client, auth_client):
    """(F-14) /api/comics/search was deleted (no caller) — the path is gone.

    It was an auth-gated title search; no SPA, `static/legacy/**` or template
    ever called it, so the endpoint (and its auth contract) went with it.
    """
    assert client.get('/api/comics/search', params={'q': 'test'}).status_code == 404
    assert auth_client.get('/api/comics/search', params={'q': 'test'}).status_code == 404


# ── comics.py: GET /api/comics/list ──────────────────────────────────────────


def test_comics_list_requires_auth(client):
    """(F-14) anon GET /api/comics/list → 401."""
    resp = client.get('/api/comics/list')
    assert resp.status_code == 401


def test_comics_list_works_authed(auth_client):
    """(F-14) authed GET /api/comics/list → 200 with list."""
    resp = auth_client.get('/api/comics/list')
    assert resp.status_code == 200, resp.text
    assert isinstance(resp.json(), list)


# ── comics.py: POST /api/comics/get ──────────────────────────────────────────


def test_comics_get_requires_auth(client):
    """(F-14) anon POST /api/comics/get → 401."""
    resp = client.post('/api/comics/get', json={'id': 1})
    assert resp.status_code == 401


def test_comics_get_works_authed(auth_client):
    """(F-14) authed POST /api/comics/get → 404 for missing comic (gate passes)."""
    resp = auth_client.post('/api/comics/get', json={'id': 999999})
    assert resp.status_code == 404, resp.text
