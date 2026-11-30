"""Comic metadata export: a GET must not write; the writer action still does.

Scan finding (MEDIUM): `GET /api/comics/metadata-export` wrote
``metadata.json`` into the first page's folder. A cross-site navigation or
``<img>`` carries the admin cookie on a GET, which the CSRF gate does not cover,
so a foreign page could overwrite comic metadata.

Fix: the export GET is READ-ONLY — it computes and returns the payload and
touches no file. Persistence stays in the existing CSRF-protected admin action
``POST /api/comics/enrich-metadata`` → ``tasks.tagfetch_comics_enrich``, whose
writer preserves extra fields (author / series / translator / …).
"""

from __future__ import annotations

import json
import os
import sqlite3
import uuid

import pytest

from app import state as app_state
from app.config import _DB_PATH
from app.tasks.tagfetch_comics_enrich import _comics_enrich_metadata_bg


@pytest.fixture(autouse=True)
def _isolated_media_dir(tmp_path, monkeypatch):
    """Every write in this file goes under `tmp_path`, never the repo root.

    `_media_dir()` reads the LIVE `state.settings`, and the suite shares one
    settings object: any earlier test that mutated `media_dir` without restoring
    it leaves `''` here, and then `os.makedirs('Comics/…')` lands in the working
    directory. That is exactly how a stray `Comics/` tree appeared next to
    `pyproject.toml`. `monkeypatch.setitem` restores the previous value.
    """
    monkeypatch.setitem(app_state.settings, 'media_dir', str(tmp_path))
    yield


def _media_dir() -> str:
    media = str(app_state.settings['media_dir'])
    # Fail loudly instead of writing into the repository: an empty/relative
    # `media_dir` is the state that produced a stray `Comics/` beside pyproject.
    assert os.path.isabs(media), media
    return media


def _seed_comic(auth_client, rel_path: str, title: str = 'Export Test Comic') -> int:
    resp = auth_client.post('/api/comics/add', json={'title': title, 'paths': [rel_path]})
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


def _folder_for(rel_path: str) -> str:
    folder = os.path.join(_media_dir(), os.path.dirname(rel_path))
    os.makedirs(folder, exist_ok=True)
    return folder


def _seed_comic_sql(rel_path: str, title: str) -> int:
    """Insert a comic + one page without the HTTP API (for the task test)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        cur = conn.execute(
            'INSERT INTO comics (title, cover_path, source, source_id) VALUES (?, ?, ?, ?)',
            [title, rel_path, '', ''],
        )
        comic_id = cur.lastrowid
        conn.execute(
            'INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
            [comic_id, 1, rel_path],
        )
        conn.commit()
        return int(comic_id)
    finally:
        conn.close()


# ── the GET no longer writes ───────────────────────────────────────────────


def test_export_get_returns_payload_and_creates_no_file(auth_client):
    rel = f'Comics/meta_ro_{uuid.uuid4().hex[:10]}/001.jpg'
    folder = _folder_for(rel)
    meta_path = os.path.join(folder, 'metadata.json')
    if os.path.exists(meta_path):
        os.unlink(meta_path)
    comic_id = _seed_comic(auth_client, rel, title='Read Only Export')

    resp = auth_client.get('/api/comics/metadata-export', params={'comic_id': comic_id})

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data['ok'] is True
    assert data['metadata']['title'] == 'Read Only Export'
    assert data['metadata']['pages'] == ['001.jpg']
    assert data.get('path') is None
    assert not os.path.exists(meta_path), 'GET must not create metadata.json'


def test_export_get_does_not_overwrite_an_existing_metadata_file(auth_client):
    rel = f'Comics/meta_keep_{uuid.uuid4().hex[:10]}/001.jpg'
    folder = _folder_for(rel)
    meta_path = os.path.join(folder, 'metadata.json')
    sentinel = b'{"keep": "me", "author": "Someone"}\n'
    with open(meta_path, 'wb') as fh:
        fh.write(sentinel)
    comic_id = _seed_comic(auth_client, rel)

    resp = auth_client.get('/api/comics/metadata-export', params={'comic_id': comic_id})

    assert resp.status_code == 200, resp.text
    with open(meta_path, 'rb') as fh:
        assert fh.read() == sentinel, 'GET must not overwrite metadata.json'


# ── the admin writer action still writes ───────────────────────────────────


@pytest.mark.asyncio
async def test_enrich_writer_still_writes_and_preserves_extra_fields():
    """The CSRF-protected enrich action is the write path, and it merges fields."""
    rel = f'Comics/meta_enrich_{uuid.uuid4().hex[:10]}/001.jpg'
    _folder_for(rel)
    meta_path = os.path.join(_media_dir(), os.path.dirname(rel), 'metadata.json')
    with open(meta_path, 'w', encoding='utf-8') as fh:
        json.dump({'author': 'Somebody', 'series': 'Saga'}, fh)
    comic_id = _seed_comic_sql(rel, title='Enriched Comic')

    await _comics_enrich_metadata_bg(_media_dir())

    with open(meta_path, encoding='utf-8') as fh:
        written = json.load(fh)
    assert written['title'] == 'Enriched Comic'
    assert written['pages'] == ['001.jpg']
    # Field-preserving merge — the extra fields survive the rewrite.
    assert written['author'] == 'Somebody'
    assert written['series'] == 'Saga'
    # And the row is still there (the writer keys by comic id, not title).
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute('SELECT id FROM comics WHERE id = ?', [comic_id]).fetchone()
        assert row is not None
    finally:
        conn.close()
