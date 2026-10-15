"""Auto-scan must stream results without a per-item sleep (RED-first).

`auto_scan_generator` used to `await asyncio.sleep(API_DELAY)` after spawning
each lookup task. `_do_lookup` already paces itself with the same API_DELAY
between site calls, so the extra sleep added no rate limiting — it only delayed
the FIRST result frame by `len(items) * API_DELAY` (~40 min on a 2400-file
vault) while the lookups themselves completed in memory, unwritten and unlogged.

The other auto_scan test pinned `scan_mod.API_DELAY = 0`, which made the
redundant sleep free and hid the stall. This test deliberately keeps the real
API_DELAY, so it fails against the old spawning loop.
"""

import asyncio
import contextlib
import json
import os
import time

import app.services.tagfetch_scan as scan_mod
from app.services.tagfetch_scan import auto_scan_generator
from app.state import md5_cache

N_FILES = 5
REL_DIR = 'pacing-scope'


def _isolated_media(tmp_path, monkeypatch):
    from app import state as app_state

    media = str(tmp_path / 'media')
    os.makedirs(os.path.join(media, REL_DIR), exist_ok=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    return media


def _write_files(media):
    rels = []
    for i in range(N_FILES):
        fname = f'{i:032x}_pace.jpg'
        with open(os.path.join(media, REL_DIR, fname), 'wb') as f:
            f.write(b'\xff\xd8\xff\xe0fakejpg')
        rels.append(f'{REL_DIR}/{fname}')
    return rels


def _no_db_writes(monkeypatch):
    async def _noop(*args, **kwargs):
        return None

    async def _noop_cats(*args, **kwargs):
        return ({}, {})

    monkeypatch.setattr(scan_mod, '_ensure_categories', _noop)
    monkeypatch.setattr(scan_mod, '_ensure_r34_categories', _noop)
    monkeypatch.setattr(scan_mod, 'mark_auto_scanned', _noop)
    monkeypatch.setattr(scan_mod, 'mark_tags_found', _noop)
    monkeypatch.setattr(scan_mod, 'mark_tags_not_found', _noop)
    monkeypatch.setattr(scan_mod, '_persist_found_tags', _noop)
    monkeypatch.setattr(scan_mod, '_get_tag_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, '_get_image_dimensions', lambda *args: (0, 0))


async def _instant_lookup(item):
    return {
        'rel_path': item['rel_path'],
        'r34_result': {'tags': ['a_tag']},
        'dan_result': {'tags': ['b_tag']},
        'r34_tags': ['a_tag'],
        'dan_tags': ['b_tag'],
        'all_tags': ['a_tag', 'b_tag'],
        'has_tags': True,
    }


def _parse(chunk):
    assert chunk.startswith('data: ')
    return json.loads(chunk[len('data: '):])


async def test_first_result_frame_is_not_delayed_by_per_item_sleep(tmp_path, monkeypatch):
    media = _isolated_media(tmp_path, monkeypatch)
    rels = _write_files(media)
    _no_db_writes(monkeypatch)
    monkeypatch.setattr(scan_mod, '_do_lookup', _instant_lookup)

    # Guard the premise: the redundant sleep only shows up with a real delay.
    assert scan_mod._LOOKUP_WINDOW > 0

    started = time.monotonic()
    first_result_at = None
    ok_indexes = []
    done_frame = None
    try:
        async for chunk in auto_scan_generator(rels, 'all', len(rels), asyncio.Lock()):
            frame = _parse(chunk)
            if frame.get('type') == 'progress' and frame.get('status') == 'ok':
                if first_result_at is None:
                    first_result_at = time.monotonic() - started
                ok_indexes.append(frame['index'])
            elif frame.get('type') == 'done':
                done_frame = frame
    finally:
        for rel in rels:
            with contextlib.suppress(OSError):
                os.unlink(os.path.join(media, REL_DIR, os.path.basename(rel)))
            with contextlib.suppress(Exception):
                md5_cache.pop(rel, None)

    assert first_result_at is not None, 'no ok progress frame emitted'
    # Old loop slept API_DELAY (1.0s) per item before consuming: >= 5s here.
    assert first_result_at < 1.0, f'first result took {first_result_at:.2f}s'
    # Creation-order consumption must survive the windowed spawn.
    assert ok_indexes == list(range(1, N_FILES + 1))
    assert done_frame is not None
    assert done_frame['saved'] == N_FILES
    assert done_frame['errors'] == 0
