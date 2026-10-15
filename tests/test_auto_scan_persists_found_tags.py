"""Auto tagfetch must PERSIST the tags it found (RED-first, manual path as control).

Owner report: «при фетче тегов они не сохраняются, хотя находятся (при manual
норм всё». The automatic SSE scan (`POST /api/auto_scan` →
`services/tagfetch_scan.auto_scan_generator` → `tasks/tagfetch_gallery._do_lookup`)
streams `status: "ok"` frames carrying the tags it found, but it writes NOTHING
to `files.tags`. Persistence is a SECOND request (`POST /api/save_all_fetched` →
`services/tagfetch_save.save_all_fetched`), and that function resolves tags ONLY
through `api_cache[f'{md5}_r34' / f'{md5}_dan']`.

`api_cache` is a `TTLCache(ttl=300s, max_entries=512)` (src/app/state.py:55-56,
src/app/services/cache.py:22-24). One scanned file costs TWO api_cache entries,
so a scan of more than 256 files silently evicts the results of the earlier ones
(`_enforce_cap` evicts the earliest-expiring = earliest-written), and anything
older than 300 s of wall clock is swept on the next write. Both bound the cache;
neither bounds the number of files a scan may cover. When the owner finally
presses «Сохранить», `save_all_fetched` finds no cache entry, `chosen` is empty,
and `tagfetch_save.py:184-186` appends the result and `continue`s — reported as
`saved: False` with `tags_count: 0` for a file the scan demonstrably found.

The MANUAL path never loses data: `GET /api/fetch_file` stages one file's two
entries and `POST /api/save_file` persists it in the same breath, so the cache
always holds exactly one file. That is the asymmetry the owner reports.

These tests pin: every path an auto scan reported as `ok` is present in
`files.tags` after `save_all_fetched`, for a scan larger than the api_cache cap,
and the single-file manual save still persists.
"""

import asyncio
import contextlib
import json
import os
import sqlite3

import pytest

from app.config import _DB_PATH
from app.services.cache import DEFAULT_MAX_ENTRIES
from app.services.tagfetch_save import save_all_fetched, save_file

# Two api_cache entries per scanned file (f'{md5}_r34' + f'{md5}_dan').
FILES_PER_CACHE = 2
# Enough to overrun DEFAULT_MAX_ENTRIES with room to spare, without being so
# large that the suite crawls.
N_FILES = (DEFAULT_MAX_ENTRIES // FILES_PER_CACHE) + 44
REL_DIR = 'autosave-persistence'

_md5_counter = 0


def _r34(tags):
    return {'tags': tags, 'file_url': '', 'preview_url': '', 'tag_info': {}}


def _dan(tags):
    return {
        'tags': tags, 'tag_artist': [], 'tag_character': [],
        'tag_copyright': [], 'tag_meta': [], 'tag_general': [],
    }


def _next_md5():
    """32-hex md5-shaped string, unique per call (filename md5 path)."""
    global _md5_counter
    _md5_counter += 1
    return f'{_md5_counter:032x}'


@pytest.fixture
def media(tmp_path, monkeypatch):
    from app import state as app_state

    root = tmp_path / 'media' / REL_DIR
    root.mkdir(parents=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', str(tmp_path / 'media'))
    monkeypatch.setattr('app.tasks.tagfetch_gallery.API_DELAY', 0)
    return str(tmp_path / 'media')


def _write_files(media, count):
    rels = []
    for _ in range(count):
        md5 = _next_md5()
        rel = f'{REL_DIR}/{md5}_auto.jpg'
        with open(os.path.join(media, rel), 'wb') as f:
            f.write(b'\xff\xd8\xff\xe0fakejpg')
        rels.append((rel, md5))
    return rels


@pytest.fixture(autouse=True)
def _clean_tables():
    yield
    with contextlib.suppress(sqlite3.Error), sqlite3.connect(_DB_PATH) as conn:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{REL_DIR}/%',))
        conn.execute('DELETE FROM scan_results WHERE path LIKE ?', (f'{REL_DIR}/%',))
        conn.execute('DELETE FROM auto_scan WHERE path LIKE ?', (f'{REL_DIR}/%',))
        conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', ('autosave_%',))
        conn.commit()


@pytest.fixture
def offline_backend(monkeypatch):
    """Stub backends.fetch_tags so every md5 resolves to two known tags."""
    import backends

    async def _fetch(site, md5, settings):
        return _r34([f'autosave_r34_{md5}']) if site == 'rule34' else _dan([f'autosave_dan_{md5}'])

    monkeypatch.setattr(backends, 'fetch_tags', _fetch)


@pytest.fixture
def no_side_effects(monkeypatch):
    """Silence category writes / markers / dimensions; keep the files.tags write."""
    import app.services.tagfetch_save as save_mod
    import app.services.tagfetch_scan as scan_mod

    async def _noop(*args, **kwargs):
        return None

    async def _noop_cats(*args, **kwargs):
        return ({}, {})

    for mod in (scan_mod, save_mod):
        monkeypatch.setattr(mod, '_ensure_categories', _noop_cats)
        monkeypatch.setattr(mod, '_ensure_r34_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, 'mark_auto_scanned', _noop)
    monkeypatch.setattr(scan_mod, 'mark_tags_found', _noop)
    monkeypatch.setattr(scan_mod, 'mark_tags_not_found', _noop)
    monkeypatch.setattr(scan_mod, '_get_tag_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, '_get_image_dimensions', lambda *args: (0, 0))
    monkeypatch.setattr(save_mod, '_get_image_dimensions', lambda *args: (0, 0))
    return scan_mod


async def test_auto_scan_persists_every_tag_it_reported_found(media, offline_backend, no_side_effects):
    """Given an auto scan larger than the api_cache cap, When it reports `ok`
    for every file and the owner saves, Then EVERY reported file is in
    `files.tags`. Manual (single file) save is the green control."""
    from app import state as app_state
    from app.services.tagfetch_scan import auto_scan_generator

    api_cache = app_state.api_cache
    md5_cache = app_state.md5_cache
    api_cache.clear()
    md5_cache.clear()

    written = _write_files(media, N_FILES)
    rels = [rel for rel, _ in written]
    md5_by_rel = dict(written)

    frames = [
        chunk async for chunk in auto_scan_generator(rels, 'gallery', len(rels), asyncio.Lock())
    ]
    reported_ok = [
        json.loads(c[len('data: '):])['path']
        for c in frames
        if c.startswith('data: ') and json.loads(c[len('data: '):]).get('status') == 'ok'
    ]
    assert len(reported_ok) == N_FILES, f'scan did not report every file: {len(reported_ok)}/{N_FILES}'

    out = await save_all_fetched(rels, dry_run=False)
    unsaved = [r['path'] for r in out['results'] if not r['saved']]

    with sqlite3.connect(_DB_PATH) as conn:
        rows = dict(
            conn.execute(
                'SELECT path, tags FROM files WHERE path LIKE ?', (f'{REL_DIR}/%',)
            ).fetchall()
        )

    missing_from_db = [rel for rel in reported_ok if rel not in rows]
    assert not missing_from_db, (
        f'{len(missing_from_db)}/{N_FILES} auto-scanned files never reached `files`: '
        f'first 5 = {missing_from_db[:5]}'
    )
    assert not unsaved, (
        f'{len(unsaved)}/{N_FILES} reported saved:False; api_cache holds '
        f'{len(api_cache)} entries (cap {DEFAULT_MAX_ENTRIES}). '
        f'first 5 = {unsaved[:5]}'
    )
    for rel, md5 in md5_by_rel.items():
        assert f'autosave_r34_{md5}' in rows[rel], f'{rel} persisted without its r34 tag'
        assert f'autosave_dan_{md5}' in rows[rel], f'{rel} persisted without its danbooru tag'


async def test_manual_single_file_save_still_persists(media, offline_backend, no_side_effects):
    """Control: the manual path (one file, fetch then save) persists — this is
    the half of the owner's report that works, so it must stay working."""
    from app import state as app_state

    api_cache = app_state.api_cache
    md5_cache = app_state.md5_cache
    api_cache.clear()
    md5_cache.clear()

    (rel, md5), = _write_files(media, 1)

    from app.services.media_fetch import fetch_file_tags

    filepath = os.path.join(media, rel)
    fetched = await fetch_file_tags(rel, filepath, app_state.settings)
    assert fetched['r34'] == [f'autosave_r34_{md5}'], fetched
    assert fetched['dan'] == [f'autosave_dan_{md5}'], fetched

    out = await save_file(rel, '', 'both')
    assert out['ok'] is True, out

    with sqlite3.connect(_DB_PATH) as conn:
        row = conn.execute('SELECT tags FROM files WHERE path = ?', [rel]).fetchone()
    assert row is not None, 'manual save wrote no row'
    assert f'autosave_r34_{md5}' in row[0], row[0]
    assert f'autosave_dan_{md5}' in row[0], row[0]
