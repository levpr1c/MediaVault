"""Tests for the Tag Aliases management API (B2: src/app/routes/tag_aliases.py).

Covers:

- CRUD: POST upsert, GET list, GET ?q= filter (alias OR tag), DELETE.
- POST /api/tag-aliases/fetch: Danbooru pagination via mocked httpx
  (httpx.MockTransport — no real network), active-only filter,
  delete-then-insert for source='danbooru', manual rows untouched,
  empty-page early stop, limit_pages respected, non-200/timeout → 502.
- Auth: all endpoints require admin (401 without session).

The tag_aliases table is session-shared (conftest creates one temp DB for the
whole pytest run) — the autouse fixture isolates each test by truncating it.
"""

import sqlite3

import httpx
import pytest

from app.config import _DB_PATH

# ── Fixtures ────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clean_tag_aliases():
    """tag_aliases is session-shared (conftest) — isolate each test."""
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute('DELETE FROM tag_aliases')
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute('DELETE FROM tag_aliases')


# Pinned before any monkeypatching: the real class used by every installed
# transport. Capturing it inside _install() would break a second install in
# the same test (the outer lambda would wrap the already-patched lambda, whose
# transport argument is shadowed by its hardcoded one).
_REAL_ASYNC_CLIENT = httpx.AsyncClient


@pytest.fixture
def install_transport(monkeypatch):
    """Route all httpx.AsyncClient() traffic through a MockTransport.

    Same recipe as test_nhentai_search_tags.py: fresh client per
    ``async with httpx.AsyncClient()`` block (each call enters AND closes its
    own client, so a single shared instance would break on second use).
    A re-install in the same test replaces the transport (last one wins).
    """

    def _install(handler):
        transport = httpx.MockTransport(handler)
        monkeypatch.setattr(
            httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport)
        )
        return transport

    return _install


def _rows() -> list[tuple[str, str, str]]:
    """(source_tag, target_tag, source) sorted — the DB-side view."""
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute(
            'SELECT source_tag, target_tag, source FROM tag_aliases ORDER BY source_tag'
        ).fetchall()


def _danbooru_pages_handler(pages: dict[int, list[dict]], non_200: int | None = None):
    """Serve /tag_aliases.json pages sequentially; returns (handler, page_log)."""

    def handler(request):
        assert request.url.path == '/tag_aliases.json', f'unexpected request: {request.url}'
        assert request.url.params.get('limit') == '200'
        page_log.append(int(request.url.params.get('page', '1')))
        if non_200 is not None:
            return httpx.Response(non_200, json={})
        page = int(request.url.params.get('page', '1'))
        return httpx.Response(200, json=pages.get(page, []))

    page_log: list[int] = []
    return handler, page_log


# ── CRUD ────────────────────────────────────────────────────────────────


def test_create_list_and_filter(auth_client):
    r = auth_client.post('/api/tag-aliases', json={'alias': 'large_ass', 'tag': 'huge_ass'})
    assert r.status_code == 200
    assert r.json() == {'ok': True}
    assert auth_client.post('/api/tag-aliases', json={'alias': 'solo', 'tag': '1girl'}).status_code == 200

    resp = auth_client.get('/api/tag-aliases')
    assert resp.status_code == 200
    assert resp.json() == [
        {'alias': 'large_ass', 'tag': 'huge_ass', 'source': 'manual'},
        {'alias': 'solo', 'tag': '1girl', 'source': 'manual'},
    ]

    # ?q= matches alias (case-insensitive LIKE)
    resp = auth_client.get('/api/tag-aliases', params={'q': 'ASS'})
    assert resp.json() == [{'alias': 'large_ass', 'tag': 'huge_ass', 'source': 'manual'}]

    # ?q= matches tag too
    resp = auth_client.get('/api/tag-aliases', params={'q': '1girl'})
    assert resp.json() == [{'alias': 'solo', 'tag': '1girl', 'source': 'manual'}]

    # no match
    assert auth_client.get('/api/tag-aliases', params={'q': 'zzz_nothing'}).json() == []


def test_upsert_updates_existing_row(auth_client):
    assert auth_client.post('/api/tag-aliases', json={'alias': 'a', 'tag': 'b'}).status_code == 200
    assert auth_client.post('/api/tag-aliases', json={'alias': 'a', 'tag': 'c'}).status_code == 200

    resp = auth_client.get('/api/tag-aliases')
    assert resp.json() == [{'alias': 'a', 'tag': 'c', 'source': 'manual'}]
    assert len(_rows()) == 1  # no duplicate rows for the same alias


def test_upsert_invalid_input_400(auth_client):
    assert auth_client.post('/api/tag-aliases', json={'alias': '', 'tag': 'x'}).status_code == 400
    assert auth_client.post('/api/tag-aliases', json={'alias': 'x', 'tag': '  '}).status_code == 400
    assert auth_client.post('/api/tag-aliases', json={}).status_code == 400


def test_delete_alias(auth_client):
    assert auth_client.post('/api/tag-aliases', json={'alias': 'keep', 'tag': 't1'}).status_code == 200
    assert auth_client.post('/api/tag-aliases', json={'alias': 'drop', 'tag': 't2'}).status_code == 200

    assert auth_client.delete('/api/tag-aliases/drop').status_code == 200
    resp = auth_client.get('/api/tag-aliases')
    assert resp.json() == [{'alias': 'keep', 'tag': 't1', 'source': 'manual'}]

    # deleting a missing alias is a no-op, not an error
    assert auth_client.delete('/api/tag-aliases/nope').status_code == 200


def test_all_endpoints_require_admin(client):
    assert client.get('/api/tag-aliases').status_code == 401
    assert client.post('/api/tag-aliases', json={'alias': 'a', 'tag': 'b'}).status_code == 401
    assert client.delete('/api/tag-aliases/a').status_code == 401
    assert client.post('/api/tag-aliases/fetch', json={}).status_code == 401


# ── Fetch (Danbooru) ────────────────────────────────────────────────────


def test_fetch_inserts_active_aliases_and_stops_on_empty_page(auth_client, install_transport):
    pages = {
        1: [
            {'antecedent_name': 'large_ass', 'consequent_name': 'huge_ass', 'status': 'active'},
            {'antecedent_name': 'pending_one', 'consequent_name': 'pending_two', 'status': 'pending'},
        ],
        2: [
            {'antecedent_name': 'old_name', 'consequent_name': 'new_name', 'status': 'active'},
        ],
        3: [],
    }
    handler, page_log = _danbooru_pages_handler(pages)
    install_transport(handler)

    resp = auth_client.post('/api/tag-aliases/fetch', json={'limit_pages': 5})
    assert resp.status_code == 200
    assert resp.json() == {'inserted': 2, 'pages': 3}
    assert page_log == [1, 2, 3]  # stopped early on the empty page 3

    rows = _rows()
    assert ('large_ass', 'huge_ass', 'danbooru') in rows
    assert ('old_name', 'new_name', 'danbooru') in rows
    assert ('pending_one', 'pending_two', 'danbooru') not in rows  # status != 'active' skipped


def test_fetch_replaces_danbooru_rows_and_keeps_manual(auth_client, install_transport):
    # Seed: one manual row + one stale danbooru row.
    assert auth_client.post('/api/tag-aliases', json={'alias': 'manual_a', 'tag': 'manual_b'}).status_code == 200
    handler, _ = _danbooru_pages_handler({
        1: [{'antecedent_name': 'stale_a', 'consequent_name': 'stale_b', 'status': 'active'}],
        2: [],
    })
    install_transport(handler)
    assert auth_client.post('/api/tag-aliases/fetch', json={'limit_pages': 5}).status_code == 200

    # Second fetch returns a different set → old danbooru rows are replaced,
    # the manual row is untouched.
    handler2, _ = _danbooru_pages_handler({
        1: [{'antecedent_name': 'fresh_a', 'consequent_name': 'fresh_b', 'status': 'active'}],
        2: [],
    })
    install_transport(handler2)
    resp = auth_client.post('/api/tag-aliases/fetch', json={'limit_pages': 5})
    assert resp.status_code == 200
    assert resp.json() == {'inserted': 1, 'pages': 2}

    assert _rows() == [
        ('fresh_a', 'fresh_b', 'danbooru'),
        ('manual_a', 'manual_b', 'manual'),
    ]


def test_fetch_honors_limit_pages(auth_client, install_transport):
    handler, page_log = _danbooru_pages_handler({
        1: [{'antecedent_name': 'a', 'consequent_name': 'b', 'status': 'active'}],
    })
    install_transport(handler)

    resp = auth_client.post('/api/tag-aliases/fetch', json={'limit_pages': 1})
    assert resp.status_code == 200
    assert resp.json() == {'inserted': 1, 'pages': 1}
    assert page_log == [1]


def test_fetch_non_200_returns_502(auth_client, install_transport):
    handler, _ = _danbooru_pages_handler({}, non_200=500)
    install_transport(handler)

    resp = auth_client.post('/api/tag-aliases/fetch', json={'limit_pages': 5})
    assert resp.status_code == 502
    assert resp.json()['error'] == 'fetch_failed'
    assert _rows() == []  # nothing written on failure


def test_fetch_timeout_returns_502(auth_client, install_transport):
    def handler(request):
        raise httpx.ConnectTimeout('mock timeout')

    install_transport(handler)

    resp = auth_client.post('/api/tag-aliases/fetch', json={'limit_pages': 5})
    assert resp.status_code == 502
    assert resp.json()['error'] == 'fetch_failed'
    assert _rows() == []
