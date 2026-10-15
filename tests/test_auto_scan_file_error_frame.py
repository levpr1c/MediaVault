"""Per-file lookup-error SSE frame for tagfetch auto_scan (T7).

RED-first: proves zero `file_error` frames exist before the fix.
Covers the NEW frame yielded alongside the pre-existing log_error +
errors+=1 in the lookup-error branch of
`app.services.tagfetch_scan.auto_scan_generator`:

    {"type": "file_error", "index": idx, "total": total,
     "path": rel_path, "name": basename, "error": "<exc-class-only>"}

No real network: `_do_lookup` is monkeypatched to raise; no-ops stand
in for the DB marker/category writers. No `state.settings` mutation
beyond save/restore via monkeypatch (isolated_media fixture).
"""

import asyncio
import contextlib
import json
import os

import app.services.tagfetch_scan as scan_mod
from app.services.tagfetch_scan import auto_scan_generator
from app.state import md5_cache

REL_DIR = 'fef-scope'
FNAME = 'd41d8cd98f00b204e9800998ecf8427e_fef.jpg'
REL = f'{REL_DIR}/{FNAME}'


def _isolated_media(tmp_path, monkeypatch):
    from app import state as app_state

    media = str(tmp_path / 'media')
    os.makedirs(os.path.join(media, REL_DIR), exist_ok=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    return media


def _scan_file(media):
    d = os.path.join(media, REL_DIR)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, FNAME), 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpg')
    return REL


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


async def _drain(paths):
    out = []
    async for chunk in auto_scan_generator(paths, 'all', len(paths), asyncio.Lock()):
        out.append(chunk)
    return out


def _frames(chunks):
    frames = []
    for chunk in chunks:
        assert chunk.startswith('data: ')
        frames.append(json.loads(chunk[len('data: '):]))
    return frames


async def test_lookup_error_yields_file_error_frame(tmp_path, monkeypatch):
    media = _isolated_media(tmp_path, monkeypatch)
    rel = _scan_file(media)
    _no_db_writes(monkeypatch)

    async def _boom(item):
        raise RuntimeError('boom')

    monkeypatch.setattr(scan_mod, '_do_lookup', _boom)
    try:
        chunks = await _drain([rel])
    finally:
        with contextlib.suppress(OSError):
            os.unlink(os.path.join(media, REL_DIR, FNAME))
        with contextlib.suppress(Exception):
            md5_cache.pop(rel, None)
    frames = _frames(chunks)
    file_errors = [f for f in frames if f.get('type') == 'file_error']
    assert len(file_errors) == 1
    fe = file_errors[0]
    assert fe['index'] == 1
    assert fe['total'] == 1
    assert fe['path'] == rel
    assert fe['name'] == os.path.basename(rel)
    assert fe['error'] == 'RuntimeError'
    assert set(fe.keys()) == {'type', 'index', 'total', 'path', 'name', 'error'}
    raw = '\n'.join(chunks)
    assert 'boom' not in raw
    assert 'Traceback' not in raw
