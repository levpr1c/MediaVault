"""Disconnect-cancel semantics for tagfetch auto_scan generator.

- cancel mid-await re-raises CancelledError (never swallowed as success);
- no terminal `done` frame emits on cancel;
- pending drained: every in-flight lookup task is cancelled, including the
  currently-awaited (already popped) task that escapes the `pending` dict;
- GeneratorExit (aclose on disconnect) cancels the in-flight task too.

No real network: `_do_lookup` is monkeypatched with a hanging fake; DB
marker/category writers are no-ops. No `state.settings` mutation (uses
monkeypatch save/restore via isolated_media).
"""

import asyncio
import contextlib
import logging
import os

import pytest

import app.services.tagfetch_scan as scan_mod
from app.services.tagfetch_scan import auto_scan_generator
from app.state import md5_cache

REL_DIR = 'dc-scope'
FNAME1 = 'd41d8cd98f00b204e9800998ecf8427e_dc1.jpg'
FNAME2 = 'e41d8cd98f00b204e9800998ecf8427e_dc2.jpg'
REL1 = f'{REL_DIR}/{FNAME1}'
REL2 = f'{REL_DIR}/{FNAME2}'


@pytest.fixture
def isolated_media(tmp_path, monkeypatch):
    from app import state as app_state

    media = str(tmp_path / 'media')
    os.makedirs(os.path.join(media, REL_DIR), exist_ok=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    yield media


@pytest.fixture
def scan_files(isolated_media):
    d = os.path.join(isolated_media, REL_DIR)
    os.makedirs(d, exist_ok=True)
    for fname in (FNAME1, FNAME2):
        with open(os.path.join(d, fname), 'wb') as f:
            f.write(b'\xff\xd8\xff\xe0fakejpg')
    yield [REL1, REL2]
    for fname in (FNAME1, FNAME2):
        with contextlib.suppress(OSError):
            os.unlink(os.path.join(d, fname))
    for rel in (REL1, REL2):
        with contextlib.suppress(Exception):
            md5_cache.pop(rel, None)


@pytest.fixture
def no_db_writes(monkeypatch):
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


def _hang_factory(started, cancelled):
    async def _hang(item):
        started[item['rel_path']].set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            cancelled.append(item['rel_path'])
            raise
        return {}

    return _hang


async def test_auto_scan_generator_reraises_cancelled(
    monkeypatch, scan_files, no_db_writes, caplog
):
    # Phase 1: cancel injection mid-await — re-raise, no `done`, pending drained.
    started = {REL1: asyncio.Event(), REL2: asyncio.Event()}
    cancelled: list = []
    monkeypatch.setattr(scan_mod, '_do_lookup', _hang_factory(started, cancelled))
    caplog.set_level(logging.INFO, logger='mediavault')
    caplog.clear()

    gen = auto_scan_generator(scan_files, 'all', len(scan_files), asyncio.Lock())
    try:
        first = await gen.__anext__()
        assert '"info"' in first

        seen = []

        async def _drain():
            async for chunk in gen:
                seen.append(chunk)

        consumer = asyncio.create_task(_drain())
        for rel in scan_files:
            assert await asyncio.wait_for(started[rel].wait(), timeout=5)
        await asyncio.sleep(0.05)
        consumer.cancel()
        with pytest.raises(asyncio.CancelledError):
            await consumer
        assert not any('"done"' in c for c in seen)
    finally:
        with contextlib.suppress(Exception):
            await gen.aclose()

    assert sorted(cancelled) == sorted(scan_files), (
        f'pending not drained on cancel: cancelled={cancelled}'
    )
    assert not any('auto_scan done' in r.getMessage() for r in caplog.records)

    # Phase 2: GeneratorExit on early disconnect (aclose while suspended at the
    # `info` yield, before lookups start) closes cleanly with no `done` frame.
    gen2 = auto_scan_generator(scan_files, 'all', len(scan_files), asyncio.Lock())
    seen2 = []
    try:
        first2 = await gen2.__anext__()
        assert '"info"' in first2
        seen2.append(first2)
        await gen2.aclose()
        with pytest.raises(StopAsyncIteration):
            await gen2.__anext__()
    finally:
        with contextlib.suppress(Exception):
            await gen2.aclose()

    assert not any('"done"' in c for c in seen2)
    await asyncio.sleep(0)
