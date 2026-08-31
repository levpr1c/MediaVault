"""Folder-scoped auto scan (cm-restyle-v2 task 21): include-only filtering.

Covers:

- Pure helper ``_filter_paths_by_folders``: equal match, subdir match,
  non-match excluded (incl. path-boundary safety: 'gallery' must NOT
  match 'gallery2/...'), multi-prefix union, bare '' bypass, empty list.
- Integration through POST /api/auto_scan: ``folders`` param narrows the
  walked file set (SSE info/done totals), empty body and bare '' keep the
  legacy walk-all behavior. Fixture files are pre-marked auto-scanned so
  the SSE loop skips them BEFORE any external HTTP lookup; the real
  network check is patched to True — no internet in tests.
"""

import json
import os
import shutil
import sqlite3
import time

import pytest

from app.config import _DB_PATH
from app.services.tagfetch_helpers import _filter_paths_by_folders
from app.state import settings

# ── Pure function ────────────────────────────────────────────────────────

ALL_FILES = [
    'gallery/a.jpg',
    'gallery/sub/b.jpg',
    'downloads/c.jpg',
    'root.png',
]


def test_filter_equal_match():
    assert _filter_paths_by_folders(ALL_FILES, ['gallery']) == [
        'gallery/a.jpg',
        'gallery/sub/b.jpg',
    ]


def test_filter_subdir_match_nested_prefix():
    assert _filter_paths_by_folders(ALL_FILES, ['gallery/sub']) == ['gallery/sub/b.jpg']


def test_filter_non_match_excluded():
    assert _filter_paths_by_folders(ALL_FILES, ['downloads']) == ['downloads/c.jpg']


def test_filter_prefix_is_path_boundary():
    # 'gallery' must not swallow 'gallery2/...' (no bare startswith).
    assert _filter_paths_by_folders(['gallery2/x.jpg'], ['gallery']) == []


def test_filter_multiple_prefixes_union():
    result = _filter_paths_by_folders(ALL_FILES, ['gallery', 'downloads'])
    assert result == ['gallery/a.jpg', 'gallery/sub/b.jpg', 'downloads/c.jpg']


def test_filter_bare_empty_string_bypasses():
    # Root «/» checked ⇒ select-all, no filtering.
    assert _filter_paths_by_folders(ALL_FILES, ['']) == ALL_FILES


def test_filter_empty_list_walk_all():
    assert _filter_paths_by_folders(ALL_FILES, []) == ALL_FILES


# ── Integration through POST /api/auto_scan ─────────────────────────────

SCOPE_DIR = 'fp-scope-task21'
OUTSIDE_DIR = 'outside-task21'


@pytest.fixture
def scoped_tree():
    """<media_dir>/fp-scope-task21/{a,b}.jpg + outside-task21/c.jpg."""
    media = settings.get('media_dir')
    scope_abs = os.path.join(media, SCOPE_DIR)
    outside_abs = os.path.join(media, OUTSIDE_DIR)
    os.makedirs(scope_abs, exist_ok=True)
    os.makedirs(outside_abs, exist_ok=True)
    for name in ('a.jpg', 'b.jpg'):
        with open(os.path.join(scope_abs, name), 'wb') as f:
            f.write(b'\xff\xd8\xff\xe0fakejpg')
    with open(os.path.join(outside_abs, 'c.jpg'), 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpg')
    yield {
        'in_scope': [f'{SCOPE_DIR}/a.jpg', f'{SCOPE_DIR}/b.jpg'],
        'outside': [f'{OUTSIDE_DIR}/c.jpg'],
    }
    shutil.rmtree(scope_abs, ignore_errors=True)
    shutil.rmtree(outside_abs, ignore_errors=True)


@pytest.fixture(autouse=True)
def _premark_autoscanned(scoped_tree):
    """Pre-mark fixture files auto-scanned → SSE loop skips pre-HTTP.

    is_auto_scanned() is checked before MD5/API lookup in api_auto_scan,
    so marking every file keeps the integration test network-free.
    """
    rels = scoped_tree['in_scope'] + scoped_tree['outside']
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            'CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)'
        )
        for rel in rels:
            conn.execute('INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)', (rel, int(time.time())))
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        for rel in rels:
            conn.execute('DELETE FROM auto_scan WHERE path = ?', (rel,))


@pytest.fixture
def sse_post(auth_client, monkeypatch):
    """POST /api/auto_scan and return parsed SSE data events."""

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


def test_auto_scan_filters_by_folder(sse_post, scoped_tree):
    events = sse_post({'folders': [SCOPE_DIR]})
    info = next(e for e in events if e['type'] == 'info')
    done = next(e for e in events if e['type'] == 'done')
    assert info['total_filtered'] == len(scoped_tree['in_scope'])
    assert info['total_all'] >= len(scoped_tree['in_scope']) + len(scoped_tree['outside'])
    assert done['total'] == len(scoped_tree['in_scope'])


def test_auto_scan_empty_folders_walks_all(sse_post, scoped_tree):
    events = sse_post({})
    info = next(e for e in events if e['type'] == 'info')
    assert info['total_filtered'] == info['total_all']
    assert info['total_all'] >= len(scoped_tree['in_scope']) + len(scoped_tree['outside'])


def test_auto_scan_root_select_all_walks_all(sse_post, scoped_tree):
    events = sse_post({'folders': ['']})
    info = next(e for e in events if e['type'] == 'info')
    assert info['total_filtered'] == info['total_all']
