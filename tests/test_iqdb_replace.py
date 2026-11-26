"""IQDB hit → replace a sample preview (`services/iqdb_replace.py`).

The two boundaries this suite exists for are the ones that lose data if they
regress:

* the SSRF gate runs BEFORE the sample is touched — the blocked-URL case must
  leave both the file and its row on disk;
* the sample's only exit is the trash service — after a successful replacement
  the preview bytes are under `.mv-trash/` and its `files` row is gone.

Everything remote is stubbed deliberately: the site client is replaced by a
resolved `Hit`, and the file body by `download_post.fetch_original`. The route,
the trash service, the indexer and the rating UPDATE stay real, so the test
fails if any of those steps is removed.
"""

import io
import os
import sqlite3

import pytest
from PIL import Image

from app import config as app_config
from app import state as app_state
from app.services import content_search_download, download_original, download_post, iqdb_replace
from app.services.replace_original import sample_id_for
from app.tasks import sfw_classify as sfw_job

HASH = '0123456789abcdef0123456789abcdef'
REL = f'Downloads/Rule34/sample_{HASH}.jpg'
ORIGINAL_REL = 'Downloads/Rule34/iqdb-original.jpg'


def _jpeg(width: int, height: int) -> bytes:
    buffer = io.BytesIO()
    Image.new('RGB', (width, height), 'red').save(buffer, format='JPEG')
    return buffer.getvalue()


def _db() -> sqlite3.Connection:
    return sqlite3.connect(app_config._DB_PATH)


def _insert_sample(media_path) -> None:
    payload = _jpeg(10, 10)
    sample = media_path / REL
    sample.parent.mkdir(parents=True, exist_ok=True)
    sample.write_bytes(payload)
    with _db() as conn:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height) '
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            (REL, os.path.basename(REL), 'image', len(payload), 1, 'photo', 10, 10),
        )


def _row(rel_path: str):
    with _db() as conn:
        return conn.execute(
            'SELECT path, source_site, post_id, tags, content_rating '
            'FROM files WHERE path = ?',
            (rel_path,),
        ).fetchone()


def _trash_rows():
    with _db() as conn:
        return conn.execute(
            'SELECT id, path, original_path FROM trash WHERE original_path = ?',
            (REL,),
        ).fetchall()


def _cleanup(media_path) -> None:
    with _db() as conn:
        for _id, stored, _original in conn.execute(
            'SELECT id, path, original_path FROM trash WHERE original_path = ?', (REL,)
        ).fetchall():
            target = media_path / stored
            if target.exists():
                target.unlink()
        conn.execute('DELETE FROM trash WHERE original_path = ?', (REL,))
        conn.execute('DELETE FROM files WHERE path IN (?, ?)', (REL, ORIGINAL_REL))
        conn.commit()


@pytest.fixture
def media(tmp_path, monkeypatch):
    """Isolated media root; the remote pieces are stubbed in `stub_remote`."""
    root = tmp_path / 'media'
    (root / 'Downloads' / 'Rule34').mkdir(parents=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', str(root))
    monkeypatch.setitem(app_state.settings, 'downloads_dir', 'Downloads')
    monkeypatch.setitem(app_state.settings, 'gallery_dir', 'Gallery')
    monkeypatch.setitem(app_state.settings, 'comics_dir', 'Comics')
    _cleanup(root)
    _insert_sample(root)
    try:
        yield root
    finally:
        _cleanup(root)


@pytest.fixture
def stub_remote(monkeypatch):
    """A resolved post, no network, and a deterministic rating."""

    async def fake_resolve_hit(site, post_id, post_url, settings):
        return iqdb_replace.LookupResult(
            hit=iqdb_replace.Hit(
                site='rule34',
                post_id='123456',
                file_url='https://example.com/iqdb-original.jpg',
                tags=('1girl', 'solo', 'long_hair'),
                post_date=1700000000,
            )
        )

    async def fake_fetch(file_url, dest_path, **kwargs):
        payload = _jpeg(40, 40)
        with open(dest_path, 'wb') as handle:
            handle.write(payload)
        return len(payload)

    async def fake_classify_row(abs_path, tags, kind, use_model):
        return {
            'rating': 'general',
            'score': 0.93,
            'source': 'model',
            'scores': {'general': 0.93, 'sensitive': 0.04, 'questionable': 0.02, 'explicit': 0.01},
        }, 'wd-vit-tagger-v3'

    async def no_r34_categories(*args, **kwargs):
        return {'post_id': None, 'post_date': None}

    monkeypatch.setattr(iqdb_replace, 'resolve_hit', fake_resolve_hit)
    monkeypatch.setattr(download_original, '_validate_download_url', lambda _url: True)
    monkeypatch.setattr(download_post, 'fetch_original', fake_fetch)
    monkeypatch.setattr(content_search_download, '_ensure_r34_download_categories', no_r34_categories)
    monkeypatch.setattr(sfw_job, '_classify_row', fake_classify_row)
    monkeypatch.setattr(iqdb_replace.sfw_classify, 'tagger_status', lambda: {'available': False})


def test_replace_trashes_the_sample_downloads_and_classifies(auth_client, media, stub_remote):
    response = auth_client.post(
        '/api/content-mgmt/iqdb/replace-sample',
        json={'sample_id': sample_id_for(REL), 'site': 'rule34', 'post_id': '123456'},
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data['ok'] is True
    assert data['trashed'] is True
    assert data['row_removed'] is True
    assert data['downloaded'] is True
    assert data['classified'] is True
    assert data['content_rating'] == 'general'
    assert data['source_site'] == 'rule34'
    assert data['source_id'] == '123456'
    assert data['path'] == ORIGINAL_REL
    assert data['steps']['trashed']['trash_id'] is not None
    assert data['steps']['downloaded']['path'] == ORIGINAL_REL
    assert data['steps']['classified']['rating'] == 'general'

    # If the `trash_file` call is removed, both of these fail.
    assert not (media / REL).exists()
    assert _trash_rows()
    assert (media / ORIGINAL_REL).exists()

    assert _row(REL) is None
    row = _row(ORIGINAL_REL)
    assert row is not None
    assert row[1] == 'rule34'
    assert row[2] == '123456'
    assert '1girl' in (row[3] or '')
    assert row[4] == 'general'


def test_blocked_url_leaves_the_sample_and_its_row_untouched(auth_client, media, stub_remote, monkeypatch):
    monkeypatch.setattr(download_original, '_validate_download_url', lambda _url: False)

    response = auth_client.post(
        '/api/content-mgmt/iqdb/replace-sample',
        json={'sample_id': sample_id_for(REL), 'site': 'rule34', 'post_id': '123456'},
    )
    assert response.status_code == 502
    assert response.json()['error'] == 'blocked_url'

    # The guard runs BEFORE the destructive step; if it is removed, the sample
    # is trashed and the download attempted.
    assert (media / REL).exists()
    assert _row(REL) is not None
    assert _trash_rows() == []


def test_unsupported_site_is_refused_before_anything_moves(auth_client, media, stub_remote):
    response = auth_client.post(
        '/api/content-mgmt/iqdb/replace-sample',
        json={'sample_id': sample_id_for(REL), 'site': 'konachan', 'post_id': '318223'},
    )
    assert response.status_code == 400
    assert response.json()['error'] == 'unsupported_site'
    assert (media / REL).exists()


def test_download_failure_after_trash_is_reported_as_partial(auth_client, media, stub_remote, monkeypatch):
    async def broken_fetch(*args, **kwargs):
        from app.services.download_post import DownloadError

        raise DownloadError('HTTP 404')

    monkeypatch.setattr(download_post, 'fetch_original', broken_fetch)

    response = auth_client.post(
        '/api/content-mgmt/iqdb/replace-sample',
        json={'sample_id': sample_id_for(REL), 'site': 'rule34', 'post_id': '123456'},
    )
    assert response.status_code == 200
    data = response.json()
    assert data['ok'] is False
    assert data['trashed'] is True
    assert data['downloaded'] is False
    assert data['classified'] is False
    assert data['error'] == 'download_failed'
    assert data['steps']['downloaded']['error'] == 'HTTP 404'
    assert not (media / REL).exists()
