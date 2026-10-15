"""POST /api/reset_negative_verdicts — selective remediation of poisoned scan verdicts.

The live DB measured 2832 files, of which 403 carry REAL tags, and 495
``scan_results`` rows of which 91 are ``tags_found = 0``. Those 91 are not a
record of "this file has no tags" — they are the artifact of a network that
answered nothing, and every one of them is ALSO present in ``auto_scan`` (the
second latch: once ``was_tags_not_found`` is true the file is never retried).

Neither existing clear can fix that without destroying the 403 real files:

* ``POST /api/clear_tag_cache`` (``db_mgmt.py:436``) does an UNSCOPED
  ``DELETE FROM scan_results`` — it wipes the 404 positive verdicts (the fetched
  progress that must survive) and never touches ``auto_scan``, so it does not
  actually unblock the retry latch either.
* ``POST /api/clear_tags`` (``db_mgmt.py:508``) destroys ``files.tags``,
  ``file_tags`` and ``tag_category_members`` — exactly the data to keep.

So the shape under test is a SELECTIVE endpoint. Every assertion below reads
REAL post-state back out of the shared temp DB; none asserts a status code
alone, because "200 OK that wiped nothing" is the failure this whole feature
exists to avoid.

Isolation: conftest shares ONE temp DB across the whole run and several other
suites (``test_auto_scanned_paths``, ``test_tagfetch_check_status``) seed their
own ``tags_found = 0`` rows. ``restored_scan_tables`` snapshots the three tables
this endpoint can reach and puts the rows back with DELETE + re-INSERT (never
DROP TABLE), so a run of this file cannot corrupt a neighbour.

The endpoint is deliberately NOT an Alembic migration: these rows are per-vault
DATA whose poisonedness is a property of network history at a moment in time,
and a revision would fire on every future clone at upgrade time with no way to
know which verdicts were poisoned.
"""

import sqlite3

import pytest

from app.config import _DB_PATH

# Seeded rows use this prefix so they cannot collide with another suite's data.
_PREFIX = 'nvreset/'

# Three real fetched verdicts, each with its auto_scan partner and its files row.
_POSITIVE = (
    ('pos_0.jpg', 'solo,big_breasts,photo'),
    ('pos_1.jpg', '1girl,cat,photo'),
    ('pos_2.jpg', 'blush,solo,photo'),
)

# Two poisoned verdicts that ALSO hold an auto_scan row — the second latch.
_NEGATIVE_WITH_AUTO = ('neg_0.jpg', 'neg_1.jpg')

# One poisoned verdict with no auto_scan partner: the count the response reports
# for auto_scan must be DISTINCT paths deleted, not rows or verdicts.
_NEGATIVE_ORPHAN = 'neg_orphan.jpg'

# An auto_scan row whose path has no verdict at all. The DELETE is scoped by a
# sub-select on tags_found = 0, so this row must survive untouched.
_UNRELATED_AUTO = 'untouched/never_scanned.jpg'


# ── helpers ──────────────────────────────────────────────────────────────


def _rows(sql, params=()):
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def _count(sql, params=()):
    return _rows(sql, params)[0][0]


def _tags_snapshot():
    """Every files row as (path, tags), ordered — the anti-wipe baseline."""
    return _rows('SELECT path, tags FROM files ORDER BY path')


# ── fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture
def restored_scan_tables():
    """Snapshot the three tables this endpoint can reach; put the rows back after.

    The endpoint's DELETEs are scoped by a predicate, not by a prefix, so it WILL
    delete another suite's ``tags_found = 0`` rows if any survive into this test.
    Snapshot + restore is the same isolation device ``test_db_mgmt_mutations``
    uses for the unscoped ``clear_*`` handlers, and it is strictly safer than
    cleaning up only our own prefix.
    """
    snapshot = {}
    conn = sqlite3.connect(_DB_PATH)
    try:
        for table in ('files', 'scan_results', 'auto_scan'):
            cur = conn.execute(f'SELECT * FROM "{table}"')
            snapshot[table] = ([d[0] for d in cur.description], cur.fetchall())
    finally:
        conn.close()
    yield
    conn = sqlite3.connect(_DB_PATH)
    try:
        for table, (cols, rows) in snapshot.items():
            conn.execute(f'DELETE FROM "{table}"')
            marks = ','.join('?' * len(cols))
            quoted = ','.join(f'"{c}"' for c in cols)
            conn.executemany(f'INSERT INTO "{table}" ({quoted}) VALUES ({marks})', rows)
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def verdict_tree(restored_scan_tables):
    """Seed positives (403-analogue) and poisoned verdicts (91-analogue).

    Returns the full relative paths keyed by role so each test asserts against
    named rows rather than re-deriving the seed.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        for suffix, tags in _POSITIVE:
            path = f'{_PREFIX}{suffix}'
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, '
                'width, height, created_at, folder_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (path, suffix, 'image', 10, 1_700_000_000, tags, 100, 200, 1, 'gallery'),
            )
            conn.execute(
                'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 1, ?)',
                (path, 1_700_000_000),
            )
            conn.execute(
                'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)', (path, 1_700_000_000)
            )

        # Poisoned verdicts. Their files rows are meta-only, exactly like the live
        # corpus where 2728 of 2832 rows carry no real tag.
        for suffix in (*_NEGATIVE_WITH_AUTO, _NEGATIVE_ORPHAN):
            path = f'{_PREFIX}{suffix}'
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, '
                'width, height, created_at, folder_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (path, suffix, 'image', 10, 1_700_000_000, 'photo', 100, 200, 1, 'gallery'),
            )
            conn.execute(
                'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, ?)',
                (path, 1_700_000_000),
            )
        for suffix in _NEGATIVE_WITH_AUTO:
            conn.execute(
                'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)',
                (f'{_PREFIX}{suffix}', 1_700_000_000),
            )

        conn.execute(
            'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)', (_UNRELATED_AUTO, 1_700_000_000)
        )
        conn.commit()
    finally:
        conn.close()

    return {
        'positive': [f'{_PREFIX}{suffix}' for suffix, _ in _POSITIVE],
        'negative': [f'{_PREFIX}{s}' for s in (*_NEGATIVE_WITH_AUTO, _NEGATIVE_ORPHAN)],
        'negative_with_auto': [f'{_PREFIX}{s}' for s in _NEGATIVE_WITH_AUTO],
        'unrelated_auto': _UNRELATED_AUTO,
    }


# ── the six tests ────────────────────────────────────────────────────────


def test_reset_clears_negative_rows_and_their_auto_scan_partners(auth_client, verdict_tree):
    """The remediation itself: poisoned verdicts and their retry latches go.

    ``auto_scan`` is pruned BEFORE ``scan_results`` — the sub-select needs the
    negative paths to still exist. Doing it in the other order would delete zero
    auto_scan rows and leave the latch engaged, which is the whole point of the
    endpoint.
    """
    assert _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 0') == 3, 'precondition'

    resp = auth_client.post('/api/reset_negative_verdicts')
    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    assert _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 0') == 0
    for path in verdict_tree['negative']:
        assert _rows('SELECT 1 FROM scan_results WHERE path = ?', (path,)) == [], path
    for path in verdict_tree['negative_with_auto']:
        assert _rows('SELECT 1 FROM auto_scan WHERE path = ?', (path,)) == [], path


def test_reset_preserves_every_positive_verdict(auth_client, verdict_tree):
    """THE anti-wipe assertion for the 403 files that have real tags.

    ``clear_tag_cache`` fails exactly here: it deletes all of scan_results, so
    every fetched verdict is lost and the file is scanned again from scratch.
    """
    before = _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 1')
    assert before >= 3, 'precondition: seeded positives must exist'

    assert auth_client.post('/api/reset_negative_verdicts').status_code == 200

    assert _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 1') == before
    for path in verdict_tree['positive']:
        assert _rows('SELECT tags_found FROM scan_results WHERE path = ?', (path,)) == [(1,)], path


def test_reset_leaves_files_tags_byte_identical(auth_client, verdict_tree):
    """THE second anti-wipe assertion: the 403 real tag CSVs are not rewritten.

    Compared as whole-table (path, tags) tuples, not row by row, so a rewrite
    that preserves content but not identity still fails and a partial write
    cannot hide. ``clear_tags`` fails exactly here.
    """
    before = _tags_snapshot()
    assert len(before) >= 6, 'precondition: seeded files rows must exist'
    assert any(tags and tags != 'photo' for _, tags in before), 'precondition: real tags must exist'

    assert auth_client.post('/api/reset_negative_verdicts').status_code == 200

    assert _tags_snapshot() == before


def test_reset_is_admin_gated(client, verdict_tree):
    """No auth dependency would make a destructive endpoint world-writable."""
    resp = client.post('/api/reset_negative_verdicts')
    assert resp.status_code in (401, 403), resp.text
    # The refusal must also be a refusal of the WORK, not a 200 that did nothing.
    assert _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 0') == 3


def test_reset_preserves_the_auto_scan_rows_of_positive_verdicts(auth_client, verdict_tree):
    """Scoping proof: only the negative sub-select's paths leave auto_scan.

    Also covers an auto_scan row with no verdict at all — a blanket
    ``DELETE FROM auto_scan`` would eat it.
    """
    assert auth_client.post('/api/reset_negative_verdicts').status_code == 200

    for path in [*verdict_tree['positive'], verdict_tree['unrelated_auto']]:
        assert _rows('SELECT 1 FROM auto_scan WHERE path = ?', (path,)) != [], path


def test_reset_reports_the_preserved_positive_count(auth_client, verdict_tree):
    """A count-returning destructive action is auditable; {'ok': True} is not.

    ``preserved_positive`` is the number the admin needs to trust the run: the
    403-analogue must still be there afterwards. It is read from the temp DB, not
    hardcoded to the 3 seeded rows, because the shared DB may hold other suites'
    verdicts.
    """
    positive_before = _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 1')
    negative_before = _count('SELECT COUNT(*) FROM scan_results WHERE tags_found = 0')

    resp = auth_client.post('/api/reset_negative_verdicts')
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert body['preserved_positive'] == positive_before
    assert body['cleared_negative'] == negative_before
    assert body['cleared_auto'] == 2, 'distinct negative paths holding an auto_scan row'
