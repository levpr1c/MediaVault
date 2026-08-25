"""Contract tests: server-side pagination + search for GET /api/gallery (plan task 3, 7).

Locks the NEW query contract BEFORE implementation (TDD red-first):
  - page        : 1-based; <1 or non-integer → 400
  - per_page    : >200 clamped to 200 (documented choice); <=0 = legacy fetch-all
                  (deprecated, kept until frontend migrates in plan task 7)
  - q           : case-insensitive substring on name OR tags — parity with the old
                  TagManagerView.applyFilters() client-side predicate
  - untagged    : mirrors frontend noTagsOnly → NOT _has_non_meta_tags(tags)
  - sort        : 'name' (COLLATE NOCASE ASC), 'newest' (mtime DESC), 'oldest' (mtime ASC);
                  unknown/missing → fallback 'name'
  - response    : existing keys kept; adds `pages` = ceil(total/per_page), 1 when legacy

Seed rows use the unique 'pgseed-' name prefix so assertions stay deterministic
even though conftest shares one temp DB across the whole pytest run.
"""

import math
import sqlite3

import pytest

from app.config import _DB_PATH
from app.database import _has_non_meta_tags

_PREFIX = 'pgseed_dir/'

# (file name, tags) — names carry the unique 'pgseed-' marker used by q-scoping.
# Untagged rows (no real tags): alpha, beta, gamma, epsilon.
_SEED_ROWS = [
    ('alpha.jpg', ''),
    ('beta.png', 'photo'),
    ('gamma.jpg', '16:9'),
    ('delta_a.jpg', 'cat,dog'),
    ('delta_b.jpg', 'CAT, bird'),
    ('epsilon.webm', 'video,sound'),
    ('zeta.mp4', 'fox'),
]

_SEED_NAMES = [f'pgseed-{name}' for name, _ in _SEED_ROWS]


@pytest.fixture
def seeded_gallery():
    """Insert pgseed- rows into the shared temp DB; delete them on teardown."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        for idx, (name, tags) in enumerate(_SEED_ROWS):
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
                (f'{_PREFIX}{name}', f'pgseed-{name}', 'image', 100 + idx, 1_700_000_000 + idx, tags),
            )
        conn.commit()
    finally:
        conn.close()
    yield _SEED_ROWS
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.commit()
    finally:
        conn.close()


def _client_side_filter(files: list[dict], q: str) -> list[str]:
    """Old TagManagerView.applyFilters() predicate: substring on lowered name OR tags."""
    ql = q.strip().lower()
    return [f['name'] for f in files if ql in f['name'].lower() or ql in f['tags'].lower()]


def _seed_names(payload: dict) -> list[str]:
    return sorted(f['name'] for f in payload['files'] if f['path'].startswith(_PREFIX))


# ── Validation ───────────────────────────────────────────────────────────


def test_per_page_above_cap_is_clamped_to_200(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 seeded rows. When: per_page=999. Then: 200 OK with effective per_page=200."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 999})
    assert resp.status_code == 200
    data = resp.json()
    assert data['per_page'] == 200
    assert len(data['files']) == 7


def test_negative_page_returns_400(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: seeded rows. When: page=-1. Then: 400 (page is 1-based)."""
    resp = auth_client.get('/api/gallery', params={'page': -1})
    assert resp.status_code == 400


def test_non_integer_page_returns_400(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: seeded rows. When: page=abc. Then: 400, not a 500 from int()."""
    resp = auth_client.get('/api/gallery', params={'page': 'abc'})
    assert resp.status_code == 400


# ── Totals / pages math ──────────────────────────────────────────────────


def test_total_and_pages_match_seeded_rows_when_paginated(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 scoped rows. When: per_page=3 across pages. Then: total=7, pages=3, last page holds 1."""
    first = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 3, 'page': 1})
    assert first.status_code == 200
    body = first.json()
    assert body['total'] == 7
    assert body['pages'] == 3
    assert len(body['files']) == 3

    last = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 3, 'page': 3})
    assert last.status_code == 200
    tail = last.json()
    assert tail['total'] == 7
    assert len(tail['files']) == 1


def test_pages_math_rounds_up(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 scoped rows. When: per_page=4&page=2. Then: pages=ceil(7/4)=2 and page 2 has 3 items."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 4, 'page': 2})
    assert resp.status_code == 200
    body = resp.json()
    assert body['total'] == 7
    assert body['pages'] == math.ceil(7 / 4) == 2
    assert len(body['files']) == 3


def test_combined_q_and_pagination_second_page(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: two delta rows. When: q=pgseed-delta&per_page=1&page=2. Then: total=2, pages=2, item=delta_b."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed-delta', 'per_page': 1, 'page': 2})
    assert resp.status_code == 200
    body = resp.json()
    assert body['total'] == 2
    assert body['pages'] == 2
    assert [f['name'] for f in body['files']] == ['pgseed-delta_b.jpg']


# ── q parity with the removed client-side filter ─────────────────────────


def test_q_filter_matches_old_client_side_behavior(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: full table. When: server q=cat vs old client predicate on fetch-all. Then: identical name sets."""
    everything = auth_client.get('/api/gallery')
    assert everything.status_code == 200
    expected = sorted(_client_side_filter(everything.json()['files'], 'cat'))

    filtered = auth_client.get('/api/gallery', params={'q': 'cat'})
    assert filtered.status_code == 200
    got_all = sorted(f['name'] for f in filtered.json()['files'])
    assert got_all == expected

    scoped = auth_client.get('/api/gallery', params={'q': 'pgseed-delta'})
    assert scoped.status_code == 200
    assert _seed_names(scoped.json()) == ['pgseed-delta_a.jpg', 'pgseed-delta_b.jpg']


# ── untagged parity with _has_non_meta_tags ──────────────────────────────


def test_untagged_filter_matches_has_non_meta_tags_parity(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: mixed tagged/untagged seeds. When: untagged=true. Then: exactly rows where NOT _has_non_meta_tags."""
    expected_by_helper = sorted(
        f'pgseed-{name}' for name, tags in _SEED_ROWS if not _has_non_meta_tags(tags)
    )
    assert expected_by_helper == [
        'pgseed-alpha.jpg',
        'pgseed-beta.png',
        'pgseed-epsilon.webm',
        'pgseed-gamma.jpg',
    ]

    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'untagged': 'true'})
    assert resp.status_code == 200
    body = resp.json()
    assert _seed_names(body) == expected_by_helper
    assert body['total'] == 4


# ── Legacy per_page=0 shape ──────────────────────────────────────────────


def test_per_page_zero_legacy_shape_unchanged(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: legacy caller contract. When: per_page=0. Then: all prior keys intact plus pages=1, full list."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 0})
    assert resp.status_code == 200
    body = resp.json()
    for key in ('files', 'categories', 'total', 'page', 'per_page', 'media_dir_set', 'folder_counts', 'current_folder'):
        assert key in body, f'legacy key {key} missing'
    assert body['total'] == 7
    assert len(body['files']) == 7
    assert body['pages'] == 1


# ── sort param (plan task 7) ────────────────────────────────────────────────
# Seed mtimes are 1_700_000_000 + idx (0..6) → zeta.mp4 is newest (idx=6),
# alpha.jpg is oldest (idx=0).  Name-ASC ≠ mtime-DESC order.

def test_sort_newest_returns_mtime_desc(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 seeded rows. When: sort=newest. Then: returned in mtime DESC (zeta first, alpha last)."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7, 'sort': 'newest'})
    assert resp.status_code == 200
    names = [f['name'] for f in resp.json()['files']]
    assert names[0] == 'pgseed-zeta.mp4'
    assert names[-1] == 'pgseed-alpha.jpg'


def test_sort_oldest_returns_mtime_asc(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 seeded rows. When: sort=oldest. Then: returned in mtime ASC (alpha first, zeta last)."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7, 'sort': 'oldest'})
    assert resp.status_code == 200
    names = [f['name'] for f in resp.json()['files']]
    assert names[0] == 'pgseed-alpha.jpg'
    assert names[-1] == 'pgseed-zeta.mp4'


def test_sort_name_returns_name_nocase_asc(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 seeded rows. When: sort=name. Then: name COLLATE NOCASE ASC (alpha before zeta)."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7, 'sort': 'name'})
    assert resp.status_code == 200
    names = [f['name'] for f in resp.json()['files']]
    assert names == sorted(names, key=str.casefold)


def test_sort_invalid_fallback_to_name(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 seeded rows. When: sort=banana (invalid). Then: fallback to name ASC order."""
    good = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7, 'sort': 'name'})
    bad = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7, 'sort': 'banana'})
    assert bad.status_code == 200
    assert [f['name'] for f in bad.json()['files']] == [f['name'] for f in good.json()['files']]


def test_sort_missing_fallback_to_name(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 seeded rows. When: no sort param. Then: same as sort=name (default)."""
    good = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7, 'sort': 'name'})
    none = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 7})
    assert none.status_code == 200
    assert [f['name'] for f in none.json()['files']] == [f['name'] for f in good.json()['files']]


def test_sort_newest_with_pagination(auth_client, seeded_gallery):  # noqa: ARG001
    """Given: 7 rows sorted newest. When: per_page=3&page=2. Then: 2nd page of mtime-desc order."""
    resp = auth_client.get('/api/gallery', params={'q': 'pgseed', 'per_page': 3, 'page': 2, 'sort': 'newest'})
    assert resp.status_code == 200
    names = [f['name'] for f in resp.json()['files']]
    # Page 2 of mtime-desc (zeta,epsilon,delta_b | delta_a,gamma,beta | alpha)
    assert names == ['pgseed-delta_a.jpg', 'pgseed-gamma.jpg', 'pgseed-beta.png']
