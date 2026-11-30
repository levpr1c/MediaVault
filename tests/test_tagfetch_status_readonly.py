"""Finding (coverage sweep, LOW): a status read deleted stale scan verdicts.

The scan said: «The status lookup lets any authenticated user delete stale scan
verdicts.»

`POST /api/auto_status` answered «is there a fresh negative verdict?» by calling
`tasks.scan_markers.should_skip_scan`, which is the ADMISSION predicate: on a
stale verdict it DELETEs the row from `scan_results` AND `auto_scan`, then says
"stale". So a read-only request, open to any authenticated account, was also a
write — press «statuses» and every expired verdict evaporates, so the next scan
walks the network again for files whose answer was already known.

Split now: `services.tagfetch_ops.negative_verdict_active` answers the same
question and writes nothing; the mutating admission stays where a MUTATION
belongs — the admins' `auto_scan` / `retry`, both behind `admin`.

Pinned here (a plain status read mutates nothing):

1. A STALE negative verdict keeps its `scan_results` row and its `auto_scan`
   row; the answer degrades to `no_tags` (nothing known), not `not_found`.
   Mutation: call `should_skip_scan` again → both rows are gone, red.
2. A FRESH negative verdict still answers `not_found` (the read keeps its
   meaning — the fix must not change what the endpoint reports).
"""

import sqlite3
import time

import pytest

from app.config import _DB_PATH
from app.tasks.scan_markers import NEGATIVE_VERDICT_TTL_SECONDS

_ENDPOINT = '/api/auto_status'
_PREFIX = 'zzro'
_STALE = f'{_PREFIX}/stale.png'
_FRESH = f'{_PREFIX}/fresh.png'


def _seed(path: str, found_at: int) -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) '
            "VALUES (?, ?, 'image', 1, 0, '')",
            (path, path.rsplit('/', 1)[-1]),
        )
        conn.execute(
            'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, ?)',
            (path, found_at),
        )
        conn.execute(
            'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)',
            (path, found_at),
        )
        conn.commit()
    finally:
        conn.close()


def _count(table: str, path: str) -> int:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute(f'SELECT COUNT(*) FROM {table} WHERE path = ?', (path,)).fetchone()[0]
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _clean_rows():
    yield
    conn = sqlite3.connect(_DB_PATH)
    try:
        for table in ('files', 'scan_results', 'auto_scan'):
            conn.execute(f'DELETE FROM {table} WHERE path LIKE ?', (f'{_PREFIX}/%',))
        conn.commit()
    finally:
        conn.close()


def test_a_plain_status_read_does_not_delete_a_stale_verdict(auth_client):
    _seed(_STALE, int(time.time()) - NEGATIVE_VERDICT_TTL_SECONDS - 60)

    resp = auth_client.post(_ENDPOINT, json={'paths': [_STALE]})

    assert resp.status_code == 200, resp.text
    assert resp.json() == {_STALE: {'status': 'no_tags'}}, 'a stale verdict is not a miss'
    assert _count('scan_results', _STALE) == 1, 'the verdict must survive a status read'
    assert _count('auto_scan', _STALE) == 1, 'the admission marker must survive too'


def test_a_fresh_negative_verdict_still_answers_not_found(auth_client):
    _seed(_FRESH, int(time.time()) - 60)

    resp = auth_client.post(_ENDPOINT, json={'paths': [_FRESH]})

    assert resp.status_code == 200, resp.text
    assert resp.json() == {_FRESH: {'status': 'not_found'}}
    assert _count('scan_results', _FRESH) == 1, 'a fresh verdict is not stale, but must still survive'
