"""GET /api/auto_scanned_paths — read-only listing of the auto_scan marker table.

The auto-mode "save all from cache" button needs a scope that outlives a single
scan run: every path the auto scanner has ever marked, not just the current
run's streamed results. is_auto_scanned() only ever answered per-path, so the
table's contents were unreadable; this endpoint is the read twin.

Covers: empty table → [], rows present (across sessions), _admin_required
gating (anonymous → 401, user role → 403), and that the listing is scoped to
auto_scan only (a scan_results row must not leak in).
"""

import sqlite3
import time

import pytest

from app.config import _DB_PATH

SCAN_PREFIX = 'asp-test-scope'


def _mark_scanned(rels):
    """Write rows straight into auto_scan (same DDL as ensure_auto_scan_table)."""
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            'CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)'
        )
        for i, rel in enumerate(rels):
            conn.execute(
                'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)',
                (rel, int(time.time()) + i),
            )
        conn.commit()


def _unmark_scanned(rels):
    with sqlite3.connect(_DB_PATH) as conn:
        for rel in rels:
            conn.execute('DELETE FROM auto_scan WHERE path = ?', (rel,))
        conn.commit()


@pytest.fixture
def marked_paths():
    """Three auto-scanned rows, cleaned up afterwards."""
    rels = [f'{SCAN_PREFIX}/older.jpg', f'{SCAN_PREFIX}/newer.jpg', f'{SCAN_PREFIX}/mid.webp']
    _mark_scanned(rels)
    yield rels
    _unmark_scanned(rels)


def _get(client):
    resp = client.get('/api/auto_scanned_paths')
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_returns_empty_list_when_no_auto_scanned_rows(auth_client):
    """Table may be empty (or absent) before the first auto scan."""
    assert _get(auth_client)['paths'] == []


def test_lists_marked_paths_across_sessions(auth_client, marked_paths):
    """Every marked path is returned — the whole point is cross-session scope."""
    assert set(_get(auth_client)['paths']) >= set(marked_paths)


def test_ordered_oldest_scan_first(auth_client, marked_paths):
    """Ordering is stable (scanned_at, path) so the button is reproducible."""
    paths = _get(auth_client)['paths']
    assert paths.index(marked_paths[0]) < paths.index(marked_paths[1])
    assert paths.index(marked_paths[1]) < paths.index(marked_paths[2])


def test_scoped_to_auto_scan_only(auth_client, marked_paths):
    """A scan_results-only path (marked not_found, never auto-scanned) stays out."""
    rel = f'{SCAN_PREFIX}/not-found-only.jpg'
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            'CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)'
        )
        conn.execute(
            'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, ?)',
            (rel, int(time.time())),
        )
        conn.commit()
    try:
        assert rel not in _get(auth_client)['paths']
    finally:
        with sqlite3.connect(_DB_PATH) as conn:
            conn.execute('DELETE FROM scan_results WHERE path = ?', (rel,))
            conn.commit()


def test_requires_auth(client):
    """Anonymous caller is rejected — same gate as /api/save_all_fetched."""
    resp = client.get('/api/auto_scanned_paths')
    assert resp.status_code in (401, 403)


def test_forbidden_for_user_role(user_client):
    """Non-admin role is rejected — _admin_required, exactly like its neighbours."""
    resp = user_client.get('/api/auto_scanned_paths')
    assert resp.status_code == 403
