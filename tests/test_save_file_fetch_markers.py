"""A manual tag save must not assert anything about the FETCH pipeline.

THE DEFECT
----------
`services/tagfetch_save.save_file` ends every save with::

    # Mark persistent found status
    await ensure_scan_results_table()
    if api_tags:
        await mark_tags_found(rel_path)
    else:
        await mark_tags_not_found(rel_path)

`api_tags` is only ever populated for `source in ('r34', 'dan', 'both')` — the
three API-backed sources (`tagfetch_save.py:55-69`). For every OTHER source the
list is empty, so the `else` branch fired and a MANUAL save wrote
`scan_results.tags_found = 0`.

That row is not cosmetic. `tasks/scan_markers.was_tags_not_found` reads it, and
`POST /api/auto_scan` consults it at `tagfetch_scan.py:120`:

    if await was_tags_not_found(rel_path):
        yield ... "reason": "no_tags_found" ...
        skipped += 1
        continue

So: type a tag into the lightbox, press save, and the file is permanently
excluded from every future auto-scan, with a reason that blames the sources for
a miss they were never asked about. Manual tagging cannot make a file "not
found"; it just makes it tagged.

THE FIX
-------
Only the API-backed sources write a marker, because only they performed a lookup
whose outcome the marker records. A manual save touches `files.tags` and nothing
else. The debt that remains: nothing ever CLEARS a stale `tags_found = 0` once a
file acquires tags by hand, so a file marked before the fix stays skipped until
its `scan_results` row is removed by hand. Recorded, not fixed here —
`scan_results` has no write-path that models "no longer applicable".
"""

import asyncio
import contextlib
import os
import sqlite3

import pytest

import app.state as app_state
from app.config import _DB_PATH
from app.services.media_helpers import compute_md5
from app.services.tagfetch_save import save_file

_REL = 'zzm_save_markers/manual.jpg'

# Set per test by the fixture below. NOT read from ambient `state.settings`:
# `tests/test_account.py` runs first alphabetically and leaves `media_dir`
# blanked (documented pre-existing leak), which would make this file
# order-dependent — and `_safe_media_path` returns None for an empty root, so
# `save_file` would 400 and every assertion would pass vacuously.
_MEDIA_DIR: list[str] = ['']


def _on_disk(rel: str = _REL) -> str:
    path = os.path.join(_MEDIA_DIR[0], rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(b'\xff\xd8\xff\xd9')
    return path


def _marker(rel: str = _REL):
    with contextlib.suppress(sqlite3.Error):
        conn = sqlite3.connect(_DB_PATH)
        try:
            return conn.execute(
                'SELECT tags_found FROM scan_results WHERE path = ?', (rel,)
            ).fetchone()
        finally:
            conn.close()
    return None


def _seed_miss_marker(rel: str = _REL) -> None:
    """Pre-existing "the sources found nothing" verdict — the thing to protect."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, 0)', (rel,))
        conn.commit()
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    media = tmp_path / 'media'
    media.mkdir()
    _MEDIA_DIR[0] = str(media)
    monkeypatch.setitem(app_state.settings, 'media_dir', _MEDIA_DIR[0])
    _on_disk()
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path = ?', (_REL,))
        conn.execute('DELETE FROM scan_results WHERE path = ?', (_REL,))
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
            "VALUES (?, ?, 'image', 4, 0, '', 1, 1, 0)",
            (_REL, os.path.basename(_REL)),
        )
        conn.commit()
    finally:
        conn.close()
    yield
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path = ?', (_REL,))
        conn.execute('DELETE FROM scan_results WHERE path = ?', (_REL,))
        conn.commit()
    finally:
        conn.close()
    with contextlib.suppress(FileNotFoundError):
        os.unlink(os.path.join(_MEDIA_DIR[0], _REL))


def test_manual_tag_editor_save_does_not_mark_tags_not_found():
    """`source='tag_editor'` must not write `tags_found = 0`.

    Red before the fix: the `else` branch ran for every non-API source, so a
    hand-typed tag produced a durable "the sources found nothing here" record.
    """
    out = asyncio.run(save_file(_REL, 'hand_typed_tag', 'tag_editor'))
    assert out['ok'] is True, out
    assert 'hand_typed_tag' in out['tags'], out
    assert _marker() is None, f'manual save wrote a fetch verdict: {_marker()}'


def test_manual_save_does_not_overwrite_an_existing_miss_marker():
    """A pre-existing `tags_found = 0` must survive a manual save untouched.

    This is the shape the bug actually takes in production: the file was already
    judged "not found" by an earlier scan, then the operator tagged it by hand.
    Overwriting is the damage — the manual save turns a source verdict into a
    fact about the operator's own work.
    """
    _seed_miss_marker()
    out = asyncio.run(save_file(_REL, 'hand_typed_tag', 'tag_editor'))
    assert out['ok'] is True, out
    row = _marker()
    assert row is not None, 'the existing miss verdict was deleted'
    assert row[0] == 0, f'miss verdict mutated by a manual save: {row}'


def test_bulk_tag_string_source_does_not_mark_tags_not_found():
    """The lightbox bulk form posts `{tags: 'a,b'}` with NO `source`.

    `routes/tagfetch.py:259-261` folds a missing `source` into the tag string
    itself, so `save_file` reaches the same final `else`. It must behave like
    `tag_editor`, not like a failed API lookup.
    """
    source = 'bulk_a,bulk_b'  # what api_save_file computes for a sourceless payload
    out = asyncio.run(save_file(_REL, 'bulk_a,bulk_b', source))
    assert out['ok'] is True, out
    assert 'bulk_a' in out['tags'] and 'bulk_b' in out['tags'], out
    assert _marker() is None, f'bulk save wrote a fetch verdict: {_marker()}'


def test_api_source_still_records_a_miss_when_the_lookup_found_nothing():
    """`source='r34'` with an empty lookup DOES mean "not found" — keep writing it.

    Guards against over-correcting: only sources that performed a lookup may
    record its outcome, and this one did.
    """
    md5 = compute_md5(os.path.join(_MEDIA_DIR[0], _REL))
    app_state.md5_cache[_REL] = md5
    app_state.api_cache[f'{md5}_r34'] = {'tags': [], 'tag_info': {}}
    try:
        out = asyncio.run(save_file(_REL, '', 'r34'))
    finally:
        app_state.api_cache.pop(f'{md5}_r34', None)
        app_state.md5_cache.pop(_REL, None)
    assert out['ok'] is True, out
    assert _marker() == (0,), f'API miss not recorded: {_marker()}'


def test_api_source_still_records_a_hit_when_the_lookup_found_tags():
    """`source='r34'` with a non-empty lookup still writes `tags_found = 1`."""
    md5 = compute_md5(os.path.join(_MEDIA_DIR[0], _REL))
    app_state.md5_cache[_REL] = md5
    app_state.api_cache[f'{md5}_r34'] = {'tags': ['fetched_tag'], 'tag_info': {}}
    try:
        out = asyncio.run(save_file(_REL, '', 'r34'))
    finally:
        app_state.api_cache.pop(f'{md5}_r34', None)
        app_state.md5_cache.pop(_REL, None)
    assert out['ok'] is True, out
    assert 'fetched_tag' in out['tags'], out
    assert _marker() == (1,), f'API hit not recorded: {_marker()}'
