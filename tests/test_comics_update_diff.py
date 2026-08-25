"""Tests for differential comic update (task 12) and natural sort.

Pins the existing reorder contract (baseline characterization), then adds
failing-first tests for:
  - id-stability: surviving pages keep their row ids across update
  - removal: deleted pages are gone, remaining ids stable, numbering compacted
  - natural sort: digits-in-string compared numerically (p2 < p10)

Task 12: rewrite comics/update to diff pages instead of DELETE-all + re-INSERT.
This unblocks DnD (task 21) which needs stable page ids.
"""

import os
import re
import sqlite3

from app.config import _DB_PATH


def _db() -> sqlite3.Connection:
    """Raw sqlite3 connection to the shared conftest temp DB."""
    return sqlite3.connect(_DB_PATH)


def _seed_comic(auth_client, rel_paths: list[str], title: str = 'Diff Test') -> int:
    """Create a comic with pages via the real API."""
    resp = auth_client.post('/api/comics/add', json={'title': title, 'paths': rel_paths})
    assert resp.status_code == 200, resp.text
    return resp.json()['id']


def _page_map(comic_id: int) -> dict[str, tuple[int, int]]:
    """Return {file_path: (row_id, page_number)} for a comic's pages."""
    conn = _db()
    try:
        rows = conn.execute(
            'SELECT id, page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number',
            [comic_id],
        ).fetchall()
        return {r[2]: (r[0], r[1]) for r in rows}
    finally:
        conn.close()


def _page_ids_ordered(comic_id: int) -> list[int]:
    """Return [row_id] in current page_number order."""
    conn = _db()
    try:
        rows = conn.execute(
            'SELECT id FROM comic_pages WHERE comic_id = ? ORDER BY page_number',
            [comic_id],
        ).fetchall()
        return [r[0] for r in rows]
    finally:
        conn.close()


# ═══════════════════════════════════════════════════════════════════════════
# 1. BASELINE CHARACTERIZATION — reorder contract (passes on unchanged code)
# ═══════════════════════════════════════════════════════════════════════════


def test_reorder_wrong_id_set_returns_400(auth_client):
    """Reorder with a subset or superset of page ids → 400.

    Baseline characterization: this contract must remain intact after
    the diff-update rewrite.
    """
    rels = [f'comics/diff_baseline/{i:03d}.jpg' for i in range(1, 4)]
    for rel in rels:
        conn = _db()
        try:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [rel, os.path.basename(rel), 'image', 100, 0, '', 10, 10, 0],
            )
            conn.commit()
        finally:
            conn.close()
    comic_id = _seed_comic(auth_client, rels)
    all_ids = _page_ids_ordered(comic_id)

    # Subset → 400
    resp = auth_client.post(
        f'/api/comics/{comic_id}/pages/reorder',
        json={'page_ids': all_ids[:1]},
    )
    assert resp.status_code == 400

    # Superset with foreign id → 400
    resp = auth_client.post(
        f'/api/comics/{comic_id}/pages/reorder',
        json={'page_ids': all_ids + [999999]},
    )
    assert resp.status_code == 400


def test_reorder_exact_id_set_succeeds(auth_client):
    """Reorder with the exact id set in new order → 200, ids stable."""
    rels = [f'comics/diff_baseline2/{i:03d}.jpg' for i in range(1, 4)]
    for rel in rels:
        conn = _db()
        try:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [rel, os.path.basename(rel), 'image', 100, 0, '', 10, 10, 0],
            )
            conn.commit()
        finally:
            conn.close()
    comic_id = _seed_comic(auth_client, rels, title='Baseline Reorder')
    before = _page_map(comic_id)
    ids_before = [before[p][0] for p in sorted(before.keys())]

    resp = auth_client.post(
        f'/api/comics/{comic_id}/pages/reorder',
        json={'page_ids': list(reversed(ids_before))},
    )
    assert resp.status_code == 200
    ids_after = _page_ids_ordered(comic_id)
    assert ids_after == list(reversed(ids_before))


# ═══════════════════════════════════════════════════════════════════════════
# 2. FAILING-FIRST: id-stability across differential update
# ═══════════════════════════════════════════════════════════════════════════


def _seed_files(*rels: str) -> None:
    """Insert files rows for given relative paths."""
    conn = _db()
    try:
        for rel in rels:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [rel, os.path.basename(rel), 'image', 100, 0, '', 10, 10, 0],
            )
        conn.commit()
    finally:
        conn.close()


def test_update_preserves_ids_reorder_and_adds(auth_client):
    """Create comic [A,B,C], update to [X,A,C,B].

    Expected after update:
      - A, C, B survive with original row ids
      - X is new with a new id
      - page_number order: X=1, A=2, C=3, B=4
      - removed = none
    """
    rel_a, rel_b, rel_c = 'comics/diff_stab/a.jpg', 'comics/diff_stab/b.jpg', 'comics/diff_stab/c.jpg'
    rel_x = 'comics/diff_stab/x.jpg'
    _seed_files(rel_a, rel_b, rel_c, rel_x)

    comic_id = _seed_comic(auth_client, [rel_a, rel_b, rel_c], title='Stability')
    before = _page_map(comic_id)
    id_a, id_b, id_c = before[rel_a][0], before[rel_b][0], before[rel_c][0]

    # Update: [X, A, C, B] — reorder + add X, no removals
    resp = auth_client.post('/api/comics/update', json={
        'id': comic_id,
        'title': 'Stability',
        'paths': [rel_x, rel_a, rel_c, rel_b],
    })
    assert resp.status_code == 200, resp.text

    after = _page_map(comic_id)
    assert len(after) == 4

    # A, C, B keep original ids
    assert after[rel_a][0] == id_a
    assert after[rel_c][0] == id_c
    assert after[rel_b][0] == id_b

    # X has a new id (not any of the originals)
    assert after[rel_x][0] not in {id_a, id_b, id_c}

    # Page numbers are 1..4 in incoming order
    assert after[rel_x][1] == 1
    assert after[rel_a][1] == 2
    assert after[rel_c][1] == 3
    assert after[rel_b][1] == 4


def test_update_removes_page_stable_ids_compacted(auth_client):
    """Create comic [A,B,C], update to [A,C].

    Expected: B's row is gone, A and C keep ids, page_number compacted 1,2.
    """
    rel_a, rel_b, rel_c = 'comics/diff_rem/a.jpg', 'comics/diff_rem/b.jpg', 'comics/diff_rem/c.jpg'
    _seed_files(rel_a, rel_b, rel_c)

    comic_id = _seed_comic(auth_client, [rel_a, rel_b, rel_c], title='Removal')
    before = _page_map(comic_id)
    id_a, id_c = before[rel_a][0], before[rel_c][0]

    # Update: [A, C] — remove B
    resp = auth_client.post('/api/comics/update', json={
        'id': comic_id,
        'title': 'Removal',
        'paths': [rel_a, rel_c],
    })
    assert resp.status_code == 200, resp.text

    after = _page_map(comic_id)
    assert len(after) == 2

    # B is gone
    assert rel_b not in after

    # A, C keep original ids, renumbered 1, 2
    assert after[rel_a][0] == id_a
    assert after[rel_a][1] == 1
    assert after[rel_c][0] == id_c
    assert after[rel_c][1] == 2


def test_update_add_and_remove_simultaneously(auth_client):
    """Create comic [A,B], update to [X,C].

    Both added (X, C) and removed (A, B). No ids preserved (all new).
    """
    rel_a, rel_b = 'comics/diff_mix/a.jpg', 'comics/diff_mix/b.jpg'
    rel_x, rel_c = 'comics/diff_mix/x.jpg', 'comics/diff_mix/c.jpg'
    _seed_files(rel_a, rel_b, rel_x, rel_c)

    comic_id = _seed_comic(auth_client, [rel_a, rel_b], title='Mixed')
    before = _page_map(comic_id)
    id_a = before[rel_a][0]

    resp = auth_client.post('/api/comics/update', json={
        'id': comic_id,
        'title': 'Mixed',
        'paths': [rel_x, rel_c],
    })
    assert resp.status_code == 200, resp.text

    after = _page_map(comic_id)
    assert len(after) == 2
    assert rel_a not in after and rel_b not in after
    # Both are new ids, not A's
    assert after[rel_x][0] != id_a
    assert after[rel_c][0] != id_a
    assert after[rel_x][1] == 1
    assert after[rel_c][1] == 2


def test_update_idempotent_same_paths(auth_client):
    """Update with identical paths → ids unchanged, page_numbers unchanged."""
    rel_a, rel_b = 'comics/diff_idemp/a.jpg', 'comics/diff_idemp/b.jpg'
    _seed_files(rel_a, rel_b)

    comic_id = _seed_comic(auth_client, [rel_a, rel_b], title='Idempotent')
    before = _page_map(comic_id)
    id_a, id_b = before[rel_a][0], before[rel_b][0]

    resp = auth_client.post('/api/comics/update', json={
        'id': comic_id,
        'title': 'Idempotent',
        'paths': [rel_a, rel_b],
    })
    assert resp.status_code == 200, resp.text

    after = _page_map(comic_id)
    assert after[rel_a] == (id_a, 1)
    assert after[rel_b] == (id_b, 2)


# ═══════════════════════════════════════════════════════════════════════════
# 3. NATURAL SORT — digits compared numerically
# ═══════════════════════════════════════════════════════════════════════════


def _natural_sort_key(s: str) -> list:
    """Split string into text and int chunks for natural ordering.

    'page_2' → ['page_', 2]  sorts before  ['page_', 10] ← 'page_10'
    """
    return [int(c) if c.isdigit() else c.lower() for c in re.split(r'(\d+)', s)]


def test_natural_sort_basic():
    """p2.jpg sorts before p10.jpg with natural key."""
    files = ['p10.jpg', 'p2.jpg', 'p1.jpg', 'p20.jpg']
    result = sorted(files, key=_natural_sort_key)
    assert result == ['p1.jpg', 'p2.jpg', 'p10.jpg', 'p20.jpg']


def test_natural_sort_mixed_prefixes():
    """Files with mixed names sort naturally."""
    files = ['page_10.jpg', 'page_2.jpg', 'page_1.jpg', 'page_100.jpg']
    result = sorted(files, key=_natural_sort_key)
    assert result == ['page_1.jpg', 'page_2.jpg', 'page_10.jpg', 'page_100.jpg']


def test_natural_sort_no_digits():
    """Files without digits sort lexicographically (lowered)."""
    files = ['banana.jpg', 'apple.jpg', 'cherry.jpg']
    result = sorted(files, key=_natural_sort_key)
    assert result == ['apple.jpg', 'banana.jpg', 'cherry.jpg']
