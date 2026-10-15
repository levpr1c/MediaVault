"""Gallery scans must never touch nhentai/hentaichan pages (content-based exclusion).

Those galleries are identified by the `metadata.json` file their folder carries,
not by a folder name — the old prefix check only knew `Comics/` and
`Downloads/nHentai/`, so any managed gallery living elsewhere was walked and every
numbered page file (1.jpg, 2.webm, ...) burned two MD5 lookups that can never hit.

Covers, through POST /api/auto_scan scoped to a parent folder so the counts are
deterministic:
  - gallery mode (default) drops every file of a metadata.json folder
  - comics mode keeps exactly those files
  - an explicit folder selection cannot re-admit them
"""

import json
import os
import shutil
import sqlite3
import time

import pytest

from app.config import _DB_PATH
from app.state import settings

ROOT = 'mg-root'
PLAIN = f'{ROOT}/plain'
MANAGED = f'{ROOT}/managed'
MANAGED_FILES = [f'{MANAGED}/metadata.json', f'{MANAGED}/1.jpg', f'{MANAGED}/2.webm']
PLAIN_FILES = [f'{PLAIN}/photo.jpg']


@pytest.fixture
def managed_tree():
    media = settings.get('media_dir')
    plain_abs = os.path.join(media, PLAIN)
    managed_abs = os.path.join(media, MANAGED)
    os.makedirs(plain_abs, exist_ok=True)
    os.makedirs(managed_abs, exist_ok=True)
    with open(os.path.join(plain_abs, 'photo.jpg'), 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpg')
    with open(os.path.join(managed_abs, 'metadata.json'), 'w') as f:
        json.dump({'title': 'managed gallery'}, f)
    for name in ('1.jpg', '2.webm'):
        with open(os.path.join(managed_abs, name), 'wb') as f:
            f.write(b'\xff\xd8\xff\xe0fakejpg')
    yield
    shutil.rmtree(os.path.join(media, ROOT), ignore_errors=True)


@pytest.fixture(autouse=True)
def _premark_autoscanned(managed_tree):
    """Pre-mark fixture files auto-scanned so the SSE loop skips them pre-HTTP."""
    rels = PLAIN_FILES + MANAGED_FILES
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute('CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)')
        for rel in rels:
            conn.execute('INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)', (rel, int(time.time())))
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        for rel in rels:
            conn.execute('DELETE FROM auto_scan WHERE path = ?', (rel,))


@pytest.fixture
def sse_post(auth_client, monkeypatch):
    async def _ok_internet():
        return True

    monkeypatch.setattr('app.routes.tagfetch._check_internet', _ok_internet)

    def _post(payload):
        resp = auth_client.post('/api/auto_scan', json=payload)
        assert resp.status_code == 200, resp.text
        events = []
        for line in resp.text.splitlines():
            if line.startswith('data: '):
                events.append(json.loads(line[len('data: '):]))
        return events

    return _post


def test_gallery_mode_excludes_managed_gallery_pages(sse_post):
    events = sse_post({'folders': [ROOT]})
    info = next(e for e in events if e['type'] == 'info')
    done = next(e for e in events if e['type'] == 'done')
    assert info['total_filtered'] == len(PLAIN_FILES)
    assert done['total'] == len(PLAIN_FILES)
    # Nothing from the managed gallery may be reported as a result either.
    paths = [e['path'] for e in events if e.get('type') == 'progress' and 'path' in e]
    assert not [p for p in paths if p.startswith(MANAGED + '/')]


def test_comics_mode_keeps_managed_gallery_pages(sse_post):
    events = sse_post({'folders': [ROOT], 'scan_type': 'comics'})
    info = next(e for e in events if e['type'] == 'info')
    assert info['total_filtered'] == len(MANAGED_FILES)


def test_walk_all_gallery_mode_also_excludes_them(sse_post):
    """No folder scope: exclusion must still apply to the full walk."""
    events = sse_post({})
    info = next(e for e in events if e['type'] == 'info')
    assert info['total_filtered'] == info['total_all'] - len(MANAGED_FILES)
