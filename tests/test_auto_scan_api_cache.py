"""Auto scan must WRITE the api_cache entries save_all_fetched() reads.

`save_all_fetched` (src/app/services/tagfetch_save.py:178-179) resolves tags
only through `api_cache[f'{md5}_r34']` / `api_cache[f'{md5}_dan']`, and `md5` is
whatever `auto_scan_generator` put in `md5_cache[rel_path]` — the filename md5
when the basename carries one. The batch writer
(`_gallery_auto_tagfetch_bg`) cached every fetch under those keys; the lookup
worker `_do_lookup` — the one the SSE auto scan actually runs — fetched the
same data and cached NOTHING, so every path came back `saved: False` and the
scan's findings were discarded.

These tests pin the cache writes at each fetch point (primary, content-md5
fallback, filename-md5 fallback) and the SSE payload contract that must not
move. No network: `backends.fetch_tags` is stubbed (imported inside `_do_lookup`
at call time, so patching the module attribute is enough).
"""

import asyncio
import contextlib
import os
import sqlite3
from types import SimpleNamespace

import pytest

from app.config import _DB_PATH

REL_DIR = 'apicache-scope'
FNAME_MD5 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
REL_SEAM = f'{REL_DIR}/{FNAME_MD5}_seam.jpg'
CONTENT_MD5 = '0f1e2d3c4b5a69788796a5b4c3d2e1f0'


def _r34(tags, info=None):
    return {'tags': tags, 'file_url': '', 'preview_url': '', 'tag_info': info or {}}


def _dan(tags):
    return {
        'tags': tags, 'tag_artist': tags, 'tag_character': [],
        'tag_copyright': [], 'tag_meta': [], 'tag_general': [],
    }


@pytest.fixture
def cache(monkeypatch):
    """Isolate the cache `_do_lookup` writes into; assert against this dict."""
    from app.tasks import tagfetch_gallery as gallery_mod

    fresh = {}
    monkeypatch.setattr(gallery_mod, 'api_cache', fresh)
    monkeypatch.setattr(gallery_mod, 'API_DELAY', 0)
    monkeypatch.setattr(gallery_mod, '_content_md5_sync', lambda _path: CONTENT_MD5)
    return fresh


@pytest.fixture
def stub_fetch(monkeypatch):
    """Replace backends.fetch_tags with a (site, md5) → result table."""
    import backends

    stub = SimpleNamespace(table={}, calls=[])

    async def _fetch(site, md5, settings):
        stub.calls.append((site, md5))
        return stub.table.get((site, md5), {})

    monkeypatch.setattr(backends, 'fetch_tags', _fetch)
    return stub


@pytest.fixture
def media(tmp_path):
    d = tmp_path / 'media' / REL_DIR
    d.mkdir(parents=True)
    return tmp_path / 'media'


def _item(rel_path, filepath, md5, fname_md5):
    from app import state as app_state

    return {
        'rel_path': rel_path, 'filepath': filepath, 'md5': md5,
        'fname_md5': fname_md5, 'settings': app_state.settings,
    }


async def test_do_lookup_caches_primary_results_under_md5_keys(cache, stub_fetch, media):
    """Given both sites hit on the scan md5, When _do_lookup runs, Then both
    cache entries exist and the SSE payload is unchanged."""
    from app.tasks.tagfetch_gallery import _do_lookup

    rel = f'{REL_DIR}/{FNAME_MD5}_primary.jpg'
    filepath = str(media / rel)
    r34_hit = _r34(['r34_primary'], {'r34_primary': 'artist'})
    dan_hit = _dan(['dan_primary'])
    stub_fetch.table[('rule34', FNAME_MD5)] = r34_hit
    stub_fetch.table[('danbooru', FNAME_MD5)] = dan_hit

    result = await _do_lookup(_item(rel, filepath, FNAME_MD5, FNAME_MD5))

    assert cache[f'{FNAME_MD5}_r34'] == r34_hit
    assert cache[f'{FNAME_MD5}_dan'] == dan_hit
    assert sorted(result) == [
        'all_tags', 'dan_result', 'dan_tags', 'has_tags', 'r34_result', 'r34_tags', 'rel_path',
        # 'unreachable' (2026-10-13) lets the generator tell "the source did not answer"
        # from "the source has no matching post" — a contract, so new keys are
        # declared here on purpose.
        'unreachable',
    ], f'SSE payload keys changed: {sorted(result)}'
    assert result['unreachable'] == [], 'both sites answered — nothing is unreachable'
    assert result['rel_path'] == rel
    assert result['r34_result'] == r34_hit
    assert result['dan_result'] == dan_hit
    assert result['r34_tags'] == ['r34_primary']
    assert result['dan_tags'] == ['dan_primary']
    assert sorted(result['all_tags']) == ['dan_primary', 'r34_primary']
    assert result['has_tags'] is True


async def test_do_lookup_caches_only_the_refetched_content_md5_side(cache, stub_fetch, media):
    """Given the filename md5 hit r34 but not danbooru, When the content-md5
    fallback runs, Then only the danbooru fallback key is cached."""
    from app.tasks.tagfetch_gallery import _do_lookup

    rel = f'{REL_DIR}/{FNAME_MD5}_contentfallback.jpg'
    filepath = str(media / rel)
    r34_hit = _r34(['r34_only'])
    dan_hit = _dan(['dan_content'])
    stub_fetch.table[('rule34', FNAME_MD5)] = r34_hit
    stub_fetch.table[('danbooru', CONTENT_MD5)] = dan_hit

    result = await _do_lookup(_item(rel, filepath, FNAME_MD5, FNAME_MD5))

    assert stub_fetch.calls == [
        ('rule34', FNAME_MD5), ('danbooru', FNAME_MD5), ('danbooru', CONTENT_MD5),
    ], f'rule34 was not re-fetched, so its content-md5 key must not be claimed: {stub_fetch.calls}'
    assert cache[f'{CONTENT_MD5}_dan'] == dan_hit
    assert f'{CONTENT_MD5}_r34' not in cache
    assert cache[f'{FNAME_MD5}_r34'] == r34_hit
    assert result['r34_tags'] == ['r34_only']
    assert result['dan_tags'] == ['dan_content']
    assert result['has_tags'] is True


async def test_do_lookup_caches_filename_md5_fallback_both_sides(cache, stub_fetch, media):
    """Given the scan md5 found nothing anywhere, When the filename-md5 fallback
    runs, Then both fallback sides are cached under fname_md5."""
    from app.tasks.tagfetch_gallery import _do_lookup

    rel = f'{REL_DIR}/{FNAME_MD5}_fnamefallback.jpg'
    filepath = str(media / rel)
    r34_hit = _r34(['r34_fname'])
    dan_hit = _dan(['dan_fname'])
    stub_fetch.table[('rule34', FNAME_MD5)] = r34_hit
    stub_fetch.table[('danbooru', FNAME_MD5)] = dan_hit

    result = await _do_lookup(_item(rel, filepath, CONTENT_MD5, FNAME_MD5))

    assert stub_fetch.calls == [
        ('rule34', CONTENT_MD5), ('danbooru', CONTENT_MD5),
        ('rule34', FNAME_MD5), ('danbooru', FNAME_MD5),
    ]
    assert cache[f'{FNAME_MD5}_r34'] == r34_hit
    assert cache[f'{FNAME_MD5}_dan'] == dan_hit
    assert sorted(result['all_tags']) == ['dan_fname', 'r34_fname']
    assert result['has_tags'] is True


@pytest.fixture
def live_media_dir(tmp_path, monkeypatch):
    from app import state as app_state

    media = tmp_path / 'media'
    os.makedirs(os.path.join(media, REL_DIR), exist_ok=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', str(media))
    monkeypatch.setattr('app.tasks.tagfetch_gallery.API_DELAY', 0)
    monkeypatch.setattr('app.tasks.tagfetch_gallery._content_md5_sync', lambda _p: CONTENT_MD5)
    yield str(media)
    from app.state import api_cache, md5_cache

    md5_cache.pop(REL_SEAM, None)
    for md5 in (FNAME_MD5, CONTENT_MD5):
        api_cache.pop(f'{md5}_r34', None)
        api_cache.pop(f'{md5}_dan', None)


async def test_save_all_fetched_persists_what_the_auto_scan_found(live_media_dir, monkeypatch):
    """Given an auto scan found tags for a path, When save_all_fetched runs on
    that path, Then the tags are persisted and the entry reports saved: True."""
    import app.services.tagfetch_scan as scan_mod
    import backends
    from app.services import tagfetch_save as save_mod
    from app.services.tagfetch_save import save_all_fetched
    from app.state import api_cache, md5_cache

    rel = REL_SEAM
    filepath = os.path.join(live_media_dir, rel)
    with open(filepath, 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpg')

    async def _fetch(site, md5, settings):
        if md5 != FNAME_MD5:
            return {}
        return _r34(['r34_seam']) if site == 'rule34' else _dan(['dan_seam'])

    monkeypatch.setattr(backends, 'fetch_tags', _fetch)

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
    monkeypatch.setattr(scan_mod, '_get_image_dimensions', lambda *a: (0, 0))

    try:
        frames = [chunk async for chunk in
                  scan_mod.auto_scan_generator([rel], 'all', 1, asyncio.Lock())]
        assert sum('"status": "ok"' in f for f in frames) == 1, f'scan did not complete: {frames}'
        assert md5_cache.get(rel) == FNAME_MD5
        assert api_cache.get(f'{FNAME_MD5}_r34'), 'auto scan left the cache empty'

        out = await save_all_fetched([rel], dry_run=False)
        assert out['results'][0]['saved'] is True, out
        assert out['saved'] == 1, out
        with sqlite3.connect(_DB_PATH) as conn:
            row = conn.execute('SELECT tags FROM files WHERE path = ?', [rel]).fetchone()
        assert row is not None, 'auto-scan path was never inserted'
        assert 'r34_seam' in row[0] and 'dan_seam' in row[0], row[0]
    finally:
        with sqlite3.connect(_DB_PATH) as conn:
            conn.execute('DELETE FROM files WHERE path = ?', [rel])
            conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', ('%seam%',))
            conn.commit()
        md5_cache.pop(rel, None)
        with contextlib.suppress(OSError):
            os.unlink(filepath)
