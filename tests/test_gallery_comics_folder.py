"""The comics axis in the `folder` filter (owner, 2026-11-04).

Comic frames must not appear in the gallery until comics are explicitly selected.
The axis is implemented INSIDE the existing `folder`/`folders` predicate rather
than as a second query parameter, so the assertions here are about the BUILT
predicate — its text and, more importantly, its BOUND PARAMETERS — not about a
live database:

  * ``folder=comics`` binds exactly the ids of
    ``sources.registry.comics_source_ids()`` and interpolates none of them.
  * ``folder=all`` (and the two path chips) is the NEGATION of that predicate,
    with ``source_site IS NULL`` written out explicitly, because a NULL
    ``source_site`` is NOT comics — 1810 of the 2832 live rows, and they must keep
    behaving exactly as before.
  * the client's mirrored constant and the registry cannot drift apart.

The predicate is also EXECUTED against a throwaway in-memory SQLite database, so
the NULL arithmetic is proved rather than asserted from the text: ``NOT (NULL IN
(...))`` is NULL, not TRUE, and that is the trap the explicit NULL branch exists
for.
"""

import re
import sqlite3
from pathlib import Path

import pytest

from app.config import _DB_PATH
from app.services.media_helpers import (
    _comics_sql_clause,
    _folder_sql_clause,
    _not_comics_sql_clause,
)
from sources import comics_source_ids

_REPO_ROOT = Path(__file__).resolve().parents[1]
_PREFS_TS = (
    _REPO_ROOT / 'static' / 'vue' / 'src' / 'mediavault' / 'views' / 'gallery' / 'core' / 'store' / 'prefs.ts'
)


def _run(clause: str, params: dict, rows: list[tuple[str, str | None]]) -> list[str]:
    """Evaluate *clause* against a throwaway DB holding `(path, source_site)` rows."""
    conn = sqlite3.connect(':memory:')
    try:
        conn.execute('CREATE TABLE files (path TEXT, source_site TEXT)')
        conn.executemany('INSERT INTO files (path, source_site) VALUES (?, ?)', rows)
        return [row[0] for row in conn.execute(f'SELECT path FROM files WHERE {clause}', dict(params))]
    finally:
        conn.close()


_ROWS = [
    ('loose.jpg', None),
    ('Downloads/rule34/a.jpg', 'rule34'),
    ('Downloads/nhentai/n.jpg', 'nhentai'),
    ('Downloads/hentaichan/h.jpg', 'hentaichan'),
    ('Downloads/x.jpg', None),
]


# ── the predicate's text and its parameters ──────────────────────────


def test_comics_clause_binds_exactly_the_registry_ids():
    """Given: the source registry. When: folder=comics. Then: ids are bound, not interpolated."""
    clause, params = _folder_sql_clause('comics', {})

    assert set(params.values()) == set(comics_source_ids())
    assert len(params) == len(comics_source_ids())
    # No name reaches the SQL text: every id is a bound parameter.
    for source_id in comics_source_ids():
        assert source_id not in clause
    # One placeholder per id, and the column read is `source_site`.
    assert clause.count(':') == len(params)
    assert 'LOWER(source_site) IN (' in clause


def test_all_is_the_negation_and_calls_out_nulls():
    """Given: folder=all. When: compiled. Then: it is NOT-comics, with NULLs kept."""
    clause, params = _folder_sql_clause('all', {})

    assert set(params.values()) == set(comics_source_ids())
    assert 'source_site IS NULL' in clause
    assert 'NOT (' in clause
    assert '1=0' not in clause


def test_path_chips_exclude_comics_too():
    """Given: the two path chips. When: compiled. Then: both carry the same exclusion."""
    gallery_clause, gallery_params = _folder_sql_clause('gallery', {})
    assert "folder_type = 'gallery'" in gallery_clause
    assert 'source_site IS NULL' in gallery_clause
    assert set(gallery_params.values()) == set(comics_source_ids())

    downloads_clause, downloads_params = _folder_sql_clause('downloads', {'downloads_dir': 'Downloads'})
    assert "folder_type = 'downloads'" in downloads_clause
    assert 'source_site IS NULL' in downloads_clause
    assert set(comics_source_ids()) <= set(downloads_params.values())


def test_unknown_folder_still_matches_nothing():
    """Given: an id outside the vocabulary. When: compiled. Then: `1=0`, as before."""
    assert _folder_sql_clause('nope', {}) == ('1=0', {})


def test_not_comics_helper_is_the_exact_inverse_on_non_null_rows():
    """Given: any bound id set. When: both predicates run. Then: they partition the rows."""
    comics_clause, comics_params = _comics_sql_clause()
    other_clause, other_params = _not_comics_sql_clause('nc')

    comics = set(_run(comics_clause, comics_params, _ROWS))
    others = set(_run(other_clause, other_params, _ROWS))
    everything = {row[0] for row in _ROWS}

    assert comics.isdisjoint(others)
    assert comics | others == everything


# ── the predicate's MEANING, executed ────────────────────────────────


def test_null_source_site_is_not_comics():
    """Given: rows with a NULL site. When: folder=comics. Then: they are absent, and All keeps them."""
    comics_clause, comics_params = _comics_sql_clause()
    assert _run(comics_clause, comics_params, _ROWS) == [
        'Downloads/nhentai/n.jpg',
        'Downloads/hentaichan/h.jpg',
    ]

    all_clause, all_params = _folder_sql_clause('all', {})
    assert _run(all_clause, all_params, _ROWS) == [
        'loose.jpg',
        'Downloads/rule34/a.jpg',
        'Downloads/x.jpg',
    ]


# ── client/backend parity ────────────────────────────────────────────


def test_client_comics_constant_matches_the_registry():
    """Given: the mirror in `prefs.ts`. When: read. Then: it equals `comics_source_ids()`.

    The client cannot ask the server which ids are comics — `site_counts` only
    carries sites that occur, so a fresh install would have no answer — so the
    list is a mirrored constant. This is the guard that keeps it from drifting.
    """
    source = _PREFS_TS.read_text(encoding='utf-8')
    match = re.search(r'COMICS_SOURCE_IDS[^=]*=\s*\[([^\]]*)\]', source)
    assert match is not None, 'COMICS_SOURCE_IDS not found in prefs.ts'

    mirrored = re.findall(r"'([^']+)'", match.group(1))
    assert set(mirrored) == set(comics_source_ids()), (
        'prefs.ts and sources.registry.comics_source_ids() disagree — a comics source '
        'added on the backend would leak into the gallery\'s "All" chip'
    )
    # Sorted, so the two lists compare equal as well as as sets.
    assert mirrored == sorted(mirrored)


# ── the predicate is actually REACHED by the endpoint ────────────────

_SEED_DIR = 'gcomics_dir/'
_DL_RULE34 = 'Downloads/Rule34/dl.jpg'
_DL_NHENTAI = 'Downloads/nhentai/dlc.jpg'
# (path, source_site, folder_type) — one row per case the four chips must separate.
_SEED_ROWS = [
    (f'{_SEED_DIR}plain.jpg', None, 'gallery'),
    (f'{_SEED_DIR}r34.jpg', 'rule34', 'gallery'),
    (f'{_SEED_DIR}nh.jpg', 'nhentai', 'gallery'),
    (f'{_SEED_DIR}hc.jpg', 'hentaichan', 'gallery'),
    (_DL_RULE34, 'rule34', 'downloads'),
    (_DL_NHENTAI, 'nhentai', 'downloads'),
]


@pytest.fixture
def seeded_comics_gallery():
    """Insert `gcomics-` rows into the shared temp DB; delete them on teardown."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        for idx, (path, site, folder_type) in enumerate(_SEED_ROWS):
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, source_site, folder_type)'
                ' VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                (
                    path,
                    'gcomics-' + path.rsplit('/', 1)[-1],
                    'image',
                    100 + idx,
                    1_700_000_000 + idx,
                    '',
                    site,
                    folder_type,
                ),
            )
        conn.commit()
    finally:
        conn.close()
    yield _SEED_ROWS
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            "DELETE FROM files WHERE path LIKE ? OR path LIKE ? OR path LIKE ?",
            (f'{_SEED_DIR}%', _DL_RULE34, _DL_NHENTAI),
        )
        conn.commit()
    finally:
        conn.close()


def _seeded_names(payload: dict) -> list[str]:
    return sorted(f['name'] for f in payload['files'] if f['name'].startswith('gcomics-'))


def test_endpoint_comics_returns_only_comics_rows(auth_client, seeded_comics_gallery):  # noqa: ARG001
    """Given: NULL, rule34 and two comics sources. When: folder=comics. Then: the comics rows only."""
    resp = auth_client.get('/api/gallery', params={'q': 'gcomics', 'folder': 'comics'})

    assert resp.status_code == 200
    body = resp.json()
    assert _seeded_names(body) == ['gcomics-dlc.jpg', 'gcomics-hc.jpg', 'gcomics-nh.jpg']
    assert body['total'] == 3


def test_endpoint_all_excludes_comics_but_keeps_nulls(auth_client, seeded_comics_gallery):  # noqa: ARG001
    """Given: the same seeds. When: folder=all. Then: no comics row, and the NULL one survives."""
    resp = auth_client.get('/api/gallery', params={'q': 'gcomics', 'folder': 'all'})

    assert resp.status_code == 200
    body = resp.json()
    assert _seeded_names(body) == ['gcomics-dl.jpg', 'gcomics-plain.jpg', 'gcomics-r34.jpg']
    assert body['total'] == 3


def test_endpoint_gallery_chip_excludes_comics(auth_client, seeded_comics_gallery):  # noqa: ARG001
    """Given: the same seeds. When: folder=gallery. Then: the gallery rows minus both comics."""
    resp = auth_client.get('/api/gallery', params={'q': 'gcomics', 'folder': 'gallery'})

    assert resp.status_code == 200
    assert _seeded_names(resp.json()) == ['gcomics-plain.jpg', 'gcomics-r34.jpg']


def test_endpoint_downloads_chip_excludes_comics(auth_client, seeded_comics_gallery):  # noqa: ARG001
    """Given: a comics row UNDER `Downloads/nhentai/`. When: folder=downloads. Then: it is gone."""
    resp = auth_client.get('/api/gallery', params={'q': 'gcomics', 'folder': 'downloads'})

    assert resp.status_code == 200
    # The row exists and is a downloads row by path — the only thing that removes
    # it is the comics axis. Without that, this chip would return it.
    assert _seeded_names(resp.json()) == ['gcomics-dl.jpg']
