"""`POST /api/admin/upload` — add one file to the media library.

The endpoint is the backend half of the gallery's «добавить файл в библиотеку»
flow (the UI then copies tags onto the new row through `POST /api/save_file`).

What is asserted here is the CONTRACT, not the happy path alone:
  · the `download` permission gates it (god/admin/moderator yes, `user` no);
  · the extension whitelist and the streaming byte cap refuse BEFORE a row or a
    published file exists;
  · a traversal filename is neutralized to a basename and a restricted folder
    (`comics`, `nhentai`) is refused outright;
  · the bytes land inside `media_dir` and the row goes through the SAME
    `index_download` a downloaded original uses — `files.path` is relative to
    `media_dir`, and dimensions are measured for a real image;
  · a second upload of the same name does not overwrite the first.
"""

import os
import sqlite3

import pytest

from app import state as app_state
from app.config import _DB_PATH
from app.routes import upload as upload_module

# Minimal valid 1x1 PNG (same fixture bytes test_comics_t21 uses) so PIL can
# measure real dimensions instead of returning (0, 0).
_PNG_1X1 = bytes.fromhex(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
    '0000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082'
)


def _db() -> sqlite3.Connection:
    return sqlite3.connect(_DB_PATH)


def _row(rel_path: str) -> tuple | None:
    conn = _db()
    try:
        return conn.execute(
            'SELECT path, type, width, height FROM files WHERE path = ?',
            [rel_path],
        ).fetchone()
    finally:
        conn.close()


@pytest.fixture
def media(tmp_path, monkeypatch):
    """An isolated media root for this test, restored automatically."""
    media_dir = tmp_path / 'media'
    media_dir.mkdir(parents=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', str(media_dir))
    monkeypatch.setitem(app_state.settings, 'gallery_dir', 'Gallery')
    return media_dir


def _upload(client, data: bytes = _PNG_1X1, name: str = 'photo.png', **form):
    return client.post(
        '/api/admin/upload',
        files={'file': (name, data, 'image/png')},
        data=form,
    )


# ── The gate ──────────────────────────────────────────────────────────────


def test_requires_authentication(client, media):
    resp = _upload(client)
    assert resp.status_code == 401
    assert not list(media.rglob('*'))


def test_user_role_is_forbidden(user_client, media):
    """`user` has no `download` permission, so it cannot add to the library."""
    resp = _upload(user_client)
    assert resp.status_code == 403
    assert not list(media.rglob('*.png'))


# ── Refusals that must happen before a file exists ────────────────────────


def test_rejects_unknown_extension(auth_client, media):
    resp = _upload(auth_client, name='notes.txt', data=b'hello')
    assert resp.status_code == 400
    assert resp.json()['error'] == 'disallowed_extension'
    assert not list(media.rglob('*.txt'))


def test_rejects_empty_file(auth_client, media):
    resp = _upload(auth_client, data=b'')
    assert resp.status_code == 400
    assert resp.json()['error'] == 'empty_file'


def test_rejects_oversized_file_and_leaves_no_temp(auth_client, media, monkeypatch):
    monkeypatch.setattr(upload_module, '_MAX_UPLOAD_BYTES', 16)
    resp = _upload(auth_client, data=_PNG_1X1)
    assert resp.status_code == 400
    assert resp.json()['error'] == 'file_too_large'
    assert not list(media.rglob('*.upload_tmp'))
    assert not list(media.rglob('*.png'))


def test_rejects_restricted_folder(auth_client, media):
    """`Comics/` and `nhentai/` belong to the reader and the source downloader."""
    resp = _upload(auth_client, folder='comics')
    assert resp.status_code == 400
    assert resp.json()['error'] == 'invalid_folder'


def test_rejects_traversal_folder(auth_client, media):
    resp = _upload(auth_client, folder='../etc')
    assert resp.status_code == 400
    assert resp.json()['error'] == 'invalid_folder'


# ── The write + the row ───────────────────────────────────────────────────


def test_upload_writes_inside_media_root_and_indexes(auth_client, media):
    resp = _upload(auth_client, folder='Uploads')
    assert resp.status_code == 200, resp.text
    body = resp.json()

    # The path is RELATIVE to media_dir — the key every other endpoint takes.
    assert body['path'] == 'Gallery/Uploads/photo.png'
    assert body['folder'] == 'Gallery/Uploads'
    assert body['name'] == 'photo.png'
    assert body['type'] == 'image'
    assert body['width'] == 1 and body['height'] == 1

    written = media / 'Gallery' / 'Uploads' / 'photo.png'
    assert written.is_file()
    assert written.read_bytes() == _PNG_1X1

    row = _row('Gallery/Uploads/photo.png')
    assert row is not None, 'the upload must appear in the files table'
    assert row[1] == 'image'
    assert row[2] == 1 and row[3] == 1


def test_traversal_filename_is_reduced_to_a_basename(auth_client, media):
    resp = _upload(auth_client, name='../../../evil.png')
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body['path'] == 'Gallery/evil.png'
    assert (media / 'Gallery' / 'evil.png').is_file()
    # Nothing escaped the media root.
    assert not (media.parent / 'evil.png').exists()


def test_second_upload_of_the_same_name_does_not_overwrite(auth_client, media):
    first = _upload(auth_client)
    second = _upload(auth_client)
    assert first.status_code == 200 and second.status_code == 200

    first_path = media / first.json()['path']
    second_path = media / second.json()['path']
    assert first_path != second_path
    assert first_path.is_file() and second_path.is_file()
    # The unique suffix keeps the original stem readable.
    assert second_path.name.startswith('photo_')
    assert second_path.suffix == '.png'


def test_no_media_dir_is_a_refusal(auth_client, media, monkeypatch):
    monkeypatch.setitem(app_state.settings, 'media_dir', '')
    resp = _upload(auth_client)
    assert resp.status_code == 400
    assert resp.json()['error'] == 'media_dir_not_set'
    assert not os.listdir(media)


# ── Copying tags onto the uploaded file ───────────────────────────────────


def _tags(rel_path: str) -> str:
    conn = _db()
    try:
        row = conn.execute('SELECT tags FROM files WHERE path = ?', [rel_path]).fetchone()
        return (row[0] or '') if row else ''
    finally:
        conn.close()


def _copy(client, path: str, tags: str):
    return client.post('/api/admin/upload/tags', json={'path': path, 'tags': tags})


def test_copy_tags_writes_onto_the_uploaded_row(auth_client, media):
    up = _upload(auth_client)
    assert up.status_code == 200
    rel = up.json()['path']

    resp = _copy(auth_client, rel, 'alpha,beta')
    assert resp.status_code == 200, resp.text
    saved = _tags(rel).split(',')
    assert 'alpha' in saved and 'beta' in saved


def test_copy_tags_merges_instead_of_replacing(auth_client, media):
    """The reader may have tagged the file meanwhile — that must survive."""
    up = _upload(auth_client)
    rel = up.json()['path']
    _copy(auth_client, rel, 'alpha')
    _copy(auth_client, rel, 'beta')
    saved = _tags(rel).split(',')
    assert 'alpha' in saved and 'beta' in saved


def test_copy_tags_requires_the_tag_permission(user_client, media):
    resp = _copy(user_client, 'Gallery/photo.png', 'alpha')
    assert resp.status_code == 403


def test_copy_tags_validates_its_body(auth_client, media):
    assert _copy(auth_client, '', 'alpha').status_code == 400
    resp = auth_client.post('/api/admin/upload/tags', json={'path': 'Gallery/photo.png'})
    assert resp.status_code == 400
    assert resp.json()['error'] == 'missing_tags'


def test_copy_tags_unknown_path_is_404(auth_client, media):
    resp = _copy(auth_client, 'Gallery/does-not-exist.png', 'alpha')
    assert resp.status_code == 404

def test_copy_tags_applies_source_categories(auth_client, media):
    # /api/admin/upload/tags carries tags_by_category so copied tags keep their source group.
    up = _upload(auth_client)
    assert up.status_code == 200
    rel = up.json()['path']

    resp = auth_client.post('/api/admin/upload/tags', json={
        'path': rel,
        'tags': 'artist_a,character_b,random_c',
        'tags_by_category': {
            'artist': ['artist_a'],
            'character': ['character_b'],
            'uncategorized': ['random_c'],
        },
    })
    assert resp.status_code == 200
    assert resp.json()['ok'] is True

    conn = _db()
    try:
        rows = conn.execute(
            "SELECT tag_name, category FROM tag_category_members WHERE tag_name IN ('artist_a','character_b','random_c') ORDER BY tag_name"
        ).fetchall()
    finally:
        conn.close()
    rows = [(r[0], r[1]) for r in rows]
    assert ('artist_a', 'artist') in rows
    assert ('character_b', 'character') in rows
    # 'uncategorized' is a rendering bucket, not a real taxonomy row.
    assert not any(name == 'random_c' for name, _ in rows)
