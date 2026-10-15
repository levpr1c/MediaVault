"""S4 fault-injection disconnect gate test (T10 / Wave 4).

Cancels `auto_scan_generator` mid-stream — after N progress frames, while a
later lookup hangs inside monkeypatched `_do_lookup` — and asserts the
disconnect gate holds:

- stream ends with NO terminal `done` frame (cancel re-raised, never
  swallowed as `done`/success);
- caplog holds ZERO `OperationalError` / `Traceback` / `no active
  connection` at ERROR level;
- `_DBGate` reader counter is back at baseline (no leak, writer notify
  intact);
- pending drained: every in-flight hanging lookup observed CancelledError.

Mocks only: controllable `_do_lookup` (fast canned results, then hanging
future — no network), `no_db_writes` no-ops from
tests/test_auto_scan_terminal_log.py:77-92. Temp-DB conftest; never DROP
TABLE; `state.settings` save/restore via monkeypatch (isolated_media).
"""

import asyncio
import contextlib
import logging
import os

import pytest

import app.services.tagfetch_scan as scan_mod
from app.database import _db_gate
from app.services.tagfetch_scan import auto_scan_generator
from app.state import md5_cache

REL_DIR = 'dm-scope'
FNAMES = (
    'd41d8cd98f00b204e9800998ecf8427e_dm1.jpg',
    'e41d8cd98f00b204e9800998ecf8427e_dm2.jpg',
    'f41d8cd98f00b204e9800998ecf8427e_dm3.jpg',
    'a41d8cd98f00b204e9800998ecf8427e_dm4.jpg',
)
RELS = [f'{REL_DIR}/{f}' for f in FNAMES]
FAST_RELS = RELS[:2]  # N=2 progress frames before the hanging tail
HANG_RELS = RELS[2:]


def _canned(rel):
    return {
        'rel_path': rel,
        'r34_result': {'tags': ['r34a'], 'tag_info': {'r34a': 'artist'}},
        'dan_result': {
            'tags': ['d1'],
            'tag_general': ['d1'],
            'tag_artist': [],
            'tag_character': [],
            'tag_copyright': [],
            'tag_meta': [],
        },
        'r34_tags': ['r34a'],
        'dan_tags': ['d1'],
        'all_tags': ['r34a', 'd1'],
        'has_tags': True,
    }


@pytest.fixture(autouse=True)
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
    for fname in FNAMES:
        with open(os.path.join(d, fname), 'wb') as f:
            f.write(b'\xff\xd8\xff\xe0fakejpg')
    yield list(RELS)
    for fname in FNAMES:
        with contextlib.suppress(OSError):
            os.unlink(os.path.join(d, fname))
    for rel in RELS:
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


async def test_disconnect_midstream_no_operationalerror_traceback(
    monkeypatch, scan_files, no_db_writes, caplog
):
    started = {rel: asyncio.Event() for rel in RELS}
    cancelled: list = []

    async def _lookup(item):
        rel = item['rel_path']
        started[rel].set()
        if rel in FAST_RELS:
            return _canned(rel)
        try:
            await asyncio.Future()  # hang mid-stream: disconnect lands here
        except asyncio.CancelledError:
            cancelled.append(rel)
            raise
        raise AssertionError('hanging lookup must never return')

    monkeypatch.setattr(scan_mod, '_do_lookup', _lookup)
    caplog.set_level(logging.INFO, logger='mediavault')
    caplog.clear()

    baseline = _db_gate._readers
    saved_waiting = _db_gate._writer_waiting

    gen = auto_scan_generator(scan_files, 'all', len(scan_files), asyncio.Lock())
    seen: list = []
    try:
        first = await gen.__anext__()
        assert '"info"' in first

        async def _drain():
            async for chunk in gen:
                seen.append(chunk)

        consumer = asyncio.create_task(_drain())
        for rel in scan_files:  # all lookups spawned (fast done, tail hanging)
            assert await asyncio.wait_for(started[rel].wait(), timeout=5)
        # N progress frames must land before the disconnect injection.
        for _ in range(100):
            if sum('"status": "ok"' in c for c in seen) >= len(FAST_RELS):
                break
            await asyncio.sleep(0.05)
        assert sum('"status": "ok"' in c for c in seen) >= len(FAST_RELS), (
            f'pre-disconnect progress frames missing: {seen!r}'
        )
        await asyncio.sleep(0.05)
        consumer.cancel()  # fault injection: client disconnect mid-stream
        with pytest.raises(asyncio.CancelledError):
            await consumer
        assert consumer.cancelled(), 'cancel re-raised, never swallowed as done/success'
        assert not any('"done"' in c for c in seen), 'no terminal done frame on cancel'
    finally:
        with contextlib.suppress(Exception):
            await gen.aclose()

    assert sorted(cancelled) == sorted(HANG_RELS), (
        f'pending not drained on mid-stream disconnect: cancelled={cancelled}'
    )
    assert _db_gate._readers == baseline, (
        f'RED: _readers leaked on mid-stream disconnect: {_db_gate._readers!r} != baseline {baseline!r}'
    )
    assert _db_gate._writer_waiting == saved_waiting
    error_lines = [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR]
    for needle in ('OperationalError', 'Traceback', 'no active connection'):
        assert not any(needle in m for m in error_lines), (
            f'RED: {needle!r} leaked at ERROR on disconnect: {[m for m in error_lines if needle in m]!r}'
        )
    assert not any('auto_scan done' in r.getMessage() for r in caplog.records)
    with pytest.raises(StopAsyncIteration):
        await gen.__anext__()
    await asyncio.sleep(0)
