"""Tests for comics page tag/untag endpoints + tags.py path-based fixes (B1).

The `files` table PK is `path TEXT` — there is NO `id` column (alembic
baseline 61d7cb7f61ee). `pages/tag` previously ran `SELECT id, tags FROM files`
→ SQLite "no such column: id" → 500 on every call. These tests pin the fixed
behavior: tag/untag by `path`, `files.tags` text updated, 404 on unknown path.
"""

import os
import sqlite3

from app import state as app_state
from app.config import _DB_PATH


def _db():
    """Raw sqlite3 connection to the shared conftest temp DB."""
    return sqlite3.connect(_DB_PATH)


def _seed_file(rel_path: str, tags: str = '') -> None:
    """Insert a files row directly (same pattern as conftest admin bootstrap)."""
    conn = _db()
    try:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [rel_path, os.path.basename(rel_path), 'image', 100, 0, tags, 10, 10, 0],
        )
        conn.commit()
    finally:
        conn.close()


def _files_tags(rel_path: str) -> str | None:
    """Return the tags TEXT of a files row, or None if the row is missing."""
    conn = _db()
    try:
        row = conn.execute('SELECT tags FROM files WHERE path = ?', [rel_path]).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def _seed_comic(auth_client, rel_path: str) -> int:
    """Seed a comic with a single page via the real API (admin)."""
    resp = auth_client.post('/api/comics/add', json={'title': 'B1 Test Comic', 'paths': [rel_path]})
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


def test_pages_tag_then_untag_updates_files_tags(auth_client):
    """pages/tag then pages/untag on a seeded comic page → files.tags updated."""
    rel = 'comics/b1_tag_untag/001.jpg'
    _seed_file(rel, tags='')
    _seed_comic(auth_client, rel)

    resp = auth_client.post('/api/comics/pages/tag', json={'path': rel, 'tag': 'solo', 'source': 'manual'})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'tag': 'solo'}
    assert _files_tags(rel) == 'solo'

    resp = auth_client.post('/api/comics/pages/untag', json={'path': rel, 'tag': 'solo'})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'tag': 'solo'}
    assert _files_tags(rel) == ''


def test_pages_tag_merges_existing_tags_sorted(auth_client):
    """A second pages/tag call merges into existing files.tags (sorted)."""
    rel = 'comics/b1_merge/001.jpg'
    _seed_file(rel, tags='sfw')

    resp = auth_client.post('/api/comics/pages/tag', json={'path': rel, 'tag': 'solo'})
    assert resp.status_code == 200, resp.text
    assert _files_tags(rel) == 'sfw,solo'


def test_pages_tag_404_on_unknown_path(auth_client):
    """pages/tag with a path neither in files nor on disk → 404."""
    resp = auth_client.post('/api/comics/pages/tag', json={'path': 'comics/b1_missing/404.jpg', 'tag': 'solo'})
    assert resp.status_code == 404
    assert resp.json() == {'error': 'file not found'}


def test_pages_untag_404_on_unknown_path(auth_client):
    """pages/untag with a path absent from files → 404."""
    resp = auth_client.post('/api/comics/pages/untag', json={'path': 'comics/b1_missing/404.jpg', 'tag': 'solo'})
    assert resp.status_code == 404
    assert resp.json() == {'error': 'file not found'}


def test_api_tags_add_remove_by_path(auth_client):
    """POST /api/tags updates files.tags by path (no id column)."""
    rel = 'comics/b1_api_tags/001.jpg'
    _seed_file(rel, tags='')
    media_dir = str(app_state.settings['media_dir'])
    abs_path = os.path.join(media_dir, rel)

    resp = auth_client.post('/api/tags', json={'path': abs_path, 'tags': ['alpha'], 'action': 'add'})
    assert resp.status_code == 200, resp.text
    assert resp.json()['tags'] == 'alpha'
    assert _files_tags(rel) == 'alpha'

    resp = auth_client.post('/api/tags', json={'path': abs_path, 'tags': ['alpha'], 'action': 'remove'})
    assert resp.status_code == 200, resp.text
    assert _files_tags(rel) == ''


def test_api_tags_bulk_updates_all_by_path(auth_client):
    """POST /api/tags/bulk adds a tag to every files row by path."""
    rels = ['comics/b1_bulk/001.jpg', 'comics/b1_bulk/002.jpg']
    for rel in rels:
        _seed_file(rel, tags='')

    resp = auth_client.post('/api/tags/bulk', json={'tag': 'bulk1', 'action': 'add'})
    assert resp.status_code == 200, resp.text
    for rel in rels:
        assert _files_tags(rel) == 'bulk1'


# ── B3: comic-level tags + pages reorder (plan phase-b B3) ──────────────


def _seed_comic_multi(auth_client, rel_paths: list[str]) -> int:
    """Seed a comic with several pages via the real API (admin)."""
    resp = auth_client.post('/api/comics/add', json={'title': 'B3 Test Comic', 'paths': rel_paths})
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


def _comic_tags(comic_id: int) -> str | None:
    """Return the comics.tags TEXT of a comic, or None if the row is missing."""
    conn = _db()
    try:
        row = conn.execute('SELECT tags FROM comics WHERE id = ?', [comic_id]).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def _page_numbers(comic_id: int) -> dict[int, int]:
    """Return {page_id: page_number} for a comic's pages."""
    conn = _db()
    try:
        rows = conn.execute(
            'SELECT id, page_number FROM comic_pages WHERE comic_id = ? ORDER BY page_number',
            [comic_id],
        ).fetchall()
        return {r[0]: r[1] for r in rows}
    finally:
        conn.close()


def test_comic_tags_set_and_overwrite(auth_client):
    """POST /api/comics/{id}/tags sets comics.tags; a second call overwrites it."""
    rel = 'comics/b3_tags/001.jpg'
    _seed_file(rel, tags='')
    comic_id = _seed_comic(auth_client, rel)

    resp = auth_client.post(f'/api/comics/{comic_id}/tags', json={'tags': 'action,comedy'})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'tags': 'action,comedy'}
    assert _comic_tags(comic_id) == 'action,comedy'

    resp = auth_client.post(f'/api/comics/{comic_id}/tags', json={'tags': 'solo'})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'tags': 'solo'}
    assert _comic_tags(comic_id) == 'solo'


def test_comic_tags_404_on_missing_comic(auth_client):
    """tags on a nonexistent comic → 404."""
    resp = auth_client.post('/api/comics/999999/tags', json={'tags': 'solo'})
    assert resp.status_code == 404


def test_reorder_flips_page_numbers(auth_client):
    """reorder with reversed page_ids flips the stored page_number values."""
    rels = [f'comics/b3_reorder/{i:03d}.jpg' for i in range(1, 4)]
    for rel in rels:
        _seed_file(rel, tags='')
    comic_id = _seed_comic_multi(auth_client, rels)

    before = _page_numbers(comic_id)
    page_ids = list(before.keys())

    resp = auth_client.post(f'/api/comics/{comic_id}/pages/reorder', json={'page_ids': list(reversed(page_ids))})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True}

    after = _page_numbers(comic_id)
    assert sorted(after.values()) == [1, 2, 3]
    assert after[page_ids[-1]] == 1
    assert after[page_ids[0]] == 3


def test_reorder_400_on_wrong_id_set(auth_client):
    """page_ids must equal the comic's page set exactly, else 400."""
    rels = [f'comics/b3_reorder_bad/{i:03d}.jpg' for i in range(1, 3)]
    for rel in rels:
        _seed_file(rel, tags='')
    comic_id = _seed_comic_multi(auth_client, rels)

    page_ids = list(_page_numbers(comic_id).keys())

    # subset of the real page set
    resp = auth_client.post(f'/api/comics/{comic_id}/pages/reorder', json={'page_ids': page_ids[:1]})
    assert resp.status_code == 400
    # real id + a foreign id
    resp = auth_client.post(
        f'/api/comics/{comic_id}/pages/reorder',
        json={'page_ids': [page_ids[0], 999999]},
    )
    assert resp.status_code == 400


def test_reorder_404_on_missing_comic(auth_client):
    """reorder on a nonexistent comic → 404 (comic existence checked first)."""
    resp = auth_client.post('/api/comics/999999/pages/reorder', json={'page_ids': []})
    assert resp.status_code == 404


def test_comics_b3_endpoints_require_admin(client):
    """Both B3 endpoints are admin-guarded: 401 without a session."""
    assert client.post('/api/comics/1/tags', json={'tags': 'solo'}).status_code == 401
    assert client.post('/api/comics/1/pages/reorder', json={'page_ids': []}).status_code == 401


def test_comics_list_endpoint_responds_and_format_correct(auth_client):
    """GET /api/comics/list must return 200 with a list array; verifies endpoint integration (not mock)."""
    resp = auth_client.get('/api/comics/list')
    # Endpoint must respond (not broken by vision2f redesign)
    assert resp.status_code == 200, f"Endpoint broken: status={resp.status_code}, body={resp.text}"
    # Response must be a JSON array
    data = resp.json()
    assert isinstance(data, list), f"Expected array from /api/comics/list, got {type(data).__name__}"
    # Each item, if present, must have required keys (contract from crud.py)
    for item in data:
        assert 'id' in item
        assert 'title' in item
        assert 'cover' in item
        assert 'created_at' in item
