"""Task 21 backend-prep: comics hybrid endpoints (upload / split / merge).

Failing-first tests for three comics endpoints:
  - POST /api/comics/upload-file        — single image upload (ext whitelist, size cap,
                                          traversal-neutralizing filename handling)
  - POST /api/comics/{id}/split         — split BEFORE at_page; tail becomes a new comic
  - POST /api/comics/merge              — append b's pages to a, delete b

Security tests follow tests/test_security_fixes.py conventions. All writes MUST go
through _safe_media_path containment proof (config.py).
"""

import os
import sqlite3

import pytest

from app.config import _DB_PATH
from app.routes import comics as comics_module


def _db() -> sqlite3.Connection:
    """Raw sqlite3 connection to the shared conftest temp DB."""
    return sqlite3.connect(_DB_PATH)


@pytest.fixture
def comic_media(tmp_path, monkeypatch):
    """Isolated media_dir for comics file writes.

    create_app persists settings only when secret_key is missing (conftest
    provides one), so route-level load_settings() has empty media_dir in the
    shared suite. Patch the comics router's _settings() seam instead — same
    isolation approach as test_security_fixes' media_settings fixtures.
    """
    media_dir = tmp_path / 'media'
    (media_dir / 'thumbs').mkdir(parents=True)
    settings = {'media_dir': str(media_dir), 'comics_dir': 'Comics', 'downloads_dir': 'Downloads'}
    monkeypatch.setattr(comics_module, '_settings', lambda: settings)
    return media_dir


# Minimal valid 1x1 PNG (not parsed server-side, but realistic bytes).
_PNG_1X1 = bytes.fromhex(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
    '0000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082'
)


def _seed_comic(auth_client, rel_paths: list[str], title: str = 'T21') -> int:
    """Create a comic with pages via the real API."""
    resp = auth_client.post('/api/comics/add', json={'title': title, 'paths': rel_paths})
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


def _pages(comic_id: int) -> list[tuple[int, int, str]]:
    """Return [(row_id, page_number, file_path)] ordered by page_number."""
    conn = _db()
    try:
        rows = conn.execute(
            'SELECT id, page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number',
            [comic_id],
        ).fetchall()
        return [(r[0], r[1], r[2]) for r in rows]
    finally:
        conn.close()


def _comic_row(comic_id: int) -> tuple[int, str, str | None]:
    conn = _db()
    try:
        row = conn.execute(
            'SELECT id, title, cover_path FROM comics WHERE id = ?',
            [comic_id],
        ).fetchone()
        assert row is not None, f'comic {comic_id} missing'
        return (row[0], row[1], row[2])
    finally:
        conn.close()


def _upload(auth_client, filename: str, data: bytes, mime: str = 'image/png'):
    return auth_client.post(
        '/api/comics/upload-file',
        files={'file': (filename, data, mime)},
    )


# ═══════════════════════════════════════════════════════════════════════════
# A. UPLOAD FILE
# ═══════════════════════════════════════════════════════════════════════════


class TestUploadFile:
    def test_happy_path_saves_into_comics_subdir(self, auth_client, comic_media):
        resp = _upload(auth_client, 'page.png', _PNG_1X1)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert set(body.keys()) >= {'path', 'name'}
        assert body['name'] == 'page.png'
        rel = body['path']
        assert not os.path.isabs(rel), 'path must be relative to media_dir'
        assert '..' not in rel
        abs_path = os.path.join(str(comic_media), rel)
        assert os.path.isfile(abs_path), f'file not saved at {abs_path}'
        assert os.path.splitext(rel)[1].lower() == '.png'

    def test_rejects_disallowed_extension(self, auth_client):
        for fname in ('page.svg', 'page.txt', 'page.mp4', 'noext'):
            resp = _upload(auth_client, fname, b'x')
            assert resp.status_code == 400, f'{fname} should be rejected'

    def test_rejects_oversized(self, auth_client, monkeypatch):
        monkeypatch.setattr(comics_module, '_COMICS_UPLOAD_MAX_BYTES', 100)
        resp = _upload(auth_client, 'big.png', b'x' * 201)
        assert resp.status_code == 400

    def test_traversal_filename_neutralized(self, auth_client, comic_media):
        for evil in ('../../evil.png', '..\\..\\evil2.png', '/etc/passwd.png'):
            resp = _upload(auth_client, evil, _PNG_1X1)
            assert resp.status_code == 200, f'{evil}: {resp.text}'
            body = resp.json()
            assert '..' not in body['path'], f'traversal survived: {body["path"]}'
            assert '/' not in body['name'] and '\\' not in body['name']
            abs_path = os.path.realpath(os.path.join(str(comic_media), body['path']))
            root = os.path.realpath(str(comic_media))
            assert abs_path.startswith(root + os.sep), f'escaped media_dir: {abs_path}'

    def test_requires_auth(self, client):
        resp = client.post('/api/comics/upload-file')
        assert resp.status_code in (401, 403)

    def test_forbidden_for_user_role(self, user_client):
        resp = _upload(user_client, 'page.png', _PNG_1X1)
        assert resp.status_code == 403


# B. SPLIT + MERGE
# ═══════════════════════════════════════════════════════════════════════════


class TestSplit:
    def test_split_moves_tail_pages_and_compacts(self, auth_client):
        rels = [f'comics/t21_split/{i:03d}.jpg' for i in range(1, 6)]  # 5 pages
        comic_id = _seed_comic(auth_client, rels, title='Split Me')
        before = _pages(comic_id)
        head_ids = [r[0] for r in before[:2]]      # rows 1-2 stay
        tail_ids = [r[0] for r in before[2:]]      # rows 3-5 move

        resp = auth_client.post(f'/api/comics/{comic_id}/split', json={'at_page': 3})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        second_id = body['second_id']

        # Second comic: title suffix + cover = first moved page
        _, second_title, second_cover = _comic_row(second_id)
        assert second_title == 'Split Me (II)'
        assert second_cover == rels[2]

        # Head: original ids stable, numbers compacted 1..2
        head_after = _pages(comic_id)
        assert [r[0] for r in head_after] == head_ids
        assert [r[1] for r in head_after] == [1, 2]
        assert [r[2] for r in head_after] == rels[:2]

        # Tail: same row ids moved, renumbered 1..3
        tail_after = _pages(second_id)
        assert [r[0] for r in tail_after] == tail_ids
        assert [r[1] for r in tail_after] == [1, 2, 3]
        assert [r[2] for r in tail_after] == rels[2:]

    def test_split_at_last_page_allowed(self, auth_client):
        rels = ['comics/t21_split_edge/a.jpg', 'comics/t21_split_edge/b.jpg']
        comic_id = _seed_comic(auth_client, rels, title='Edge')
        resp = auth_client.post(f'/api/comics/{comic_id}/split', json={'at_page': 2})
        assert resp.status_code == 200, resp.text
        assert len(_pages(resp.json()['second_id'])) == 1
        assert len(_pages(comic_id)) == 1

    def test_split_validates_at_page_range(self, auth_client):
        rels = ['comics/t21_split_v/1.jpg', 'comics/t21_split_v/2.jpg']
        comic_id = _seed_comic(auth_client, rels, title='V')
        for bad in (0, 1, 3, -1):
            resp = auth_client.post(f'/api/comics/{comic_id}/split', json={'at_page': bad})
            assert resp.status_code == 400, f'at_page={bad} should 400'
        resp = auth_client.post(f'/api/comics/{comic_id}/split', json={'at_page': 'two'})
        assert resp.status_code == 400

    def test_split_unknown_comic_404(self, auth_client):
        resp = auth_client.post('/api/comics/999999/split', json={'at_page': 2})
        assert resp.status_code == 404

    def test_requires_auth(self, client):
        resp = client.post('/api/comics/1/split', json={'at_page': 2})
        assert resp.status_code in (401, 403)

    def test_forbidden_for_user_role(self, user_client):
        resp = user_client.post('/api/comics/1/split', json={'at_page': 2})
        assert resp.status_code == 403


class TestMerge:
    def test_merge_appends_pages_deletes_source_and_renumbers(self, auth_client):
        rels_a = ['comics/t21_merge_a/1.jpg', 'comics/t21_merge_a/2.jpg']
        rels_b = ['comics/t21_merge_b/1.jpg', 'comics/t21_merge_b/2.jpg', 'comics/t21_merge_b/3.jpg']
        id_a = _seed_comic(auth_client, rels_a, title='A')
        id_b = _seed_comic(auth_client, rels_b, title='B')
        b_rows = _pages(id_b)
        b_ids = [r[0] for r in b_rows]

        resp = auth_client.post('/api/comics/merge', json={'ids': [id_a, id_b]})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body['id'] == id_a
        assert body['title'] == 'A'
        assert body['page_count'] == 5

        merged = _pages(id_a)
        assert [r[1] for r in merged] == [1, 2, 3, 4, 5], 'renumbered continuously'
        assert [r[2] for r in merged] == rels_a + rels_b
        assert [r[0] for r in merged[2:]] == b_ids, 'b page row ids survive the move'

        # b is gone
        conn = _db()
        try:
            gone = conn.execute('SELECT COUNT(*) FROM comics WHERE id = ?', [id_b]).fetchone()[0]
            orphan = conn.execute('SELECT COUNT(*) FROM comic_pages WHERE comic_id = ?', [id_b]).fetchone()[0]
        finally:
            conn.close()
        assert gone == 0 and orphan == 0

    def test_merge_validates_ids_payload(self, auth_client):
        for bad in ([1], [1, 2, 3], [], 'x', [1, 'a']):
            resp = auth_client.post('/api/comics/merge', json={'ids': bad})
            assert resp.status_code == 400, f'ids={bad!r} should 400'

    def test_merge_same_id_twice_rejected(self, auth_client):
        comic_id = _seed_comic(auth_client, ['comics/t21_merge_self/1.jpg'], title='Self')
        resp = auth_client.post('/api/comics/merge', json={'ids': [comic_id, comic_id]})
        assert resp.status_code == 400

    def test_merge_unknown_comic_404(self, auth_client):
        real_id = _seed_comic(auth_client, ['comics/t21_merge_unk/1.jpg'], title='Real')
        resp = auth_client.post('/api/comics/merge', json={'ids': [real_id, 999999]})
        assert resp.status_code == 404

    def test_requires_auth(self, client):
        resp = client.post('/api/comics/merge', json={'ids': [1, 2]})
        assert resp.status_code in (401, 403)

    def test_forbidden_for_user_role(self, user_client):
        resp = user_client.post('/api/comics/merge', json={'ids': [1, 2]})
        assert resp.status_code == 403


# ═══════════════════════════════════════════════════════════════════════════
# Config constants exist (contract for caps imported from app.config)
# ═══════════════════════════════════════════════════════════════════════════


def test_upload_cap_constants_exist():
    assert comics_module._COMICS_UPLOAD_MAX_BYTES == 20 * 1024 * 1024


@pytest.mark.parametrize('ext', ['.jpg', '.jpeg', '.png', '.webp', '.gif'])
def test_whitelisted_ext_constant(ext):
    assert ext in comics_module._COMICS_IMAGE_EXTS
