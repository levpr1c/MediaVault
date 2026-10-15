"""Contract tests: site filter for GET /api/gallery (plan W4-T17).

Locks the NEW query contract:
  - site / sites : single value AND comma multi (mirrors folder/folders idiom);
                  unknown site → 200 + empty list (never 4xx/5xx).
  - per-file    : every file carries `source_site: str | None`.
  - site_counts : ALWAYS present (even empty); computed over the SAME filtered
                  base as the listing; NULL rows are not counted.
  - current_site: normalized filter or 'all'.
  - all existing keys untouched.

Seed rows use the unique 'gsite-' name prefix so assertions stay deterministic
even though conftest shares one temp DB across the whole pytest run.
"""

import sqlite3

import pytest

from app.config import _DB_PATH

_PREFIX = 'gsite_dir/'

# (file name, source_site) — NULL rows model pre-backfill files.
_SEED_ROWS = [
    ('r1.jpg', 'rule34'),
    ('r2.jpg', 'rule34'),
    ('d1.jpg', 'danbooru'),
    ('n1.jpg', None),
    ('local1.jpg', None),
]


@pytest.fixture
def seeded_site_gallery():
    """Insert gsite- rows into the shared temp DB; delete them on teardown."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        for idx, (name, site) in enumerate(_SEED_ROWS):
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, source_site) VALUES (?, ?, ?, ?, ?, ?, ?)',
                (f'{_PREFIX}{name}', f'gsite-{name}', 'image', 100 + idx, 1_700_000_000 + idx, '', site),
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


def _seed_names(payload: dict) -> list[str]:
    return sorted(f['name'] for f in payload['files'] if f['path'].startswith(_PREFIX))


# ── Single-value filter ──────────────────────────────────────────────


def test_site_single_returns_only_matching_rows(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: 2 rule34 + 1 danbooru + 2 NULL seeds. When: site=rule34. Then: only the 2 rule34 rows."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'site': 'rule34'})
    assert resp.status_code == 200
    body = resp.json()
    assert _seed_names(body) == ['gsite-r1.jpg', 'gsite-r2.jpg']
    assert body['total'] == 2


def test_site_filter_is_case_insensitive(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: site=Rule34 (mixed case). Then: same 2 rows as lowercase."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'site': 'Rule34'})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == ['gsite-r1.jpg', 'gsite-r2.jpg']


# ── Multi-value filter (folders/folder idiom) ────────────────────────


def test_sites_multi_returns_union(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: sites=rule34,danbooru. Then: all 3 sited rows, NULLs excluded."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'sites': 'rule34,danbooru'})
    assert resp.status_code == 200
    body = resp.json()
    assert _seed_names(body) == ['gsite-d1.jpg', 'gsite-r1.jpg', 'gsite-r2.jpg']
    assert body['total'] == 3


def test_site_singular_accepts_comma_multi(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: site=rule34,danbooru (singular, comma). Then: same union as plural."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'site': 'rule34,danbooru'})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == ['gsite-d1.jpg', 'gsite-r1.jpg', 'gsite-r2.jpg']


def test_sites_plural_takes_precedence_over_singular(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: sites=danbooru&site=rule34. Then: plural wins (danbooru only)."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'sites': 'danbooru', 'site': 'rule34'})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == ['gsite-d1.jpg']


# ── Unknown site ─────────────────────────────────────────────────────


def test_unknown_site_returns_200_empty(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: site=nosuchsite. Then: 200 + empty list + empty site_counts (never 4xx/5xx)."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'site': 'nosuchsite'})
    assert resp.status_code == 200
    body = resp.json()
    assert body['files'] == []
    assert body['total'] == 0
    assert body['site_counts'] == {}


# ── Response shape ───────────────────────────────────────────────────


def test_source_site_present_per_file(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows incl. NULLs. When: unfiltered q=gsite. Then: every seed file has source_site (str or None)."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite'})
    assert resp.status_code == 200
    by_name = {f['name']: f for f in resp.json()['files'] if f['path'].startswith(_PREFIX)}
    assert by_name['gsite-r1.jpg']['source_site'] == 'rule34'
    assert by_name['gsite-d1.jpg']['source_site'] == 'danbooru'
    assert by_name['gsite-n1.jpg']['source_site'] is None
    assert by_name['gsite-local1.jpg']['source_site'] is None


def test_site_counts_always_present_unfiltered(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: no site param. Then: site_counts counts all rows; NULLs skipped; current_site='all'."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite'})
    assert resp.status_code == 200
    body = resp.json()
    assert 'site_counts' in body
    assert body['site_counts'].get('rule34') == 2
    assert body['site_counts'].get('danbooru') == 1
    assert None not in body['site_counts']
    assert body['current_site'] == 'all'


def test_site_counts_match_filtered_base(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: seeded rows. When: site=rule34. Then: site_counts computed over the same filtered base ({rule34: 2})."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'site': 'rule34'})
    assert resp.status_code == 200
    body = resp.json()
    assert body['site_counts'] == {'rule34': 2}
    assert body['current_site'] == 'rule34'


def test_legacy_keys_untouched(auth_client, seeded_site_gallery):  # noqa: ARG001
    """Given: site filter. When: GET with site. Then: all pre-existing keys intact plus new ones."""
    resp = auth_client.get('/api/gallery', params={'q': 'gsite', 'site': 'danbooru'})
    assert resp.status_code == 200
    body = resp.json()
    for key in ('files', 'categories', 'total', 'pages', 'page', 'per_page', 'media_dir_set', 'folder_counts', 'current_folder', 'site_counts', 'current_site'):
        assert key in body, f'key {key} missing'
    assert body['current_site'] == 'danbooru'
