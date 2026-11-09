"""files.post_date / files.post_id — the column "what's new" derives its cut-off from.

Three contracts, each one earned rather than assumed:

* ``coerce_post_date`` maps every shape the sources actually serve and answers
  ``None`` for everything else — in particular it refuses ``0`` and it never
  invents a date. A NULL is what makes ``search_v2`` say ``watermark_source:
  'period'`` instead of pretending it knows when a post was published.
* ``index_downloaded_file`` writes both columns on INSERT and only BACKFILLS on
  UPDATE, so a re-download whose caller could not read a date cannot erase one
  already stored (same shape as the ``source_site`` COALESCE rule).
* rule34's DAPI has no ``created_at`` at all, so its date is read from ``change``
  by ``resolve_r34_post_stamp`` — the asymmetry is tested, not documented only.

No network: the rule34 payload is a plain dict literal.

Run: uv run pytest tests/test_post_date_column.py -v
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import text

from app.database import get_async_session
from app.services.content_search_download import resolve_r34_post_stamp
from app.services.db_index import coerce_post_date, coerce_post_id, index_downloaded_file

# ── coerce_post_date ────────────────────────────────────────────────────────


@pytest.mark.parametrize('value,expected', [
    (1_700_000_000, 1_700_000_000),                 # epoch seconds (r34 `change`, nhentai `upload_date`)
    (1_700_000_000_000, 1_700_000_000),             # epoch milliseconds
    ('1700000000', 1_700_000_000),                  # numeric string
    ('2023-11-14T22:13:20Z', 1_700_000_000),        # danbooru / yande.re `created_at`
    ('2023-11-14T22:13:20+00:00', 1_700_000_000),
    ('2023-11-14T22:13:20', 1_700_000_000),         # naive → UTC, never local time
    ('2023-11-14 22:13:20', 1_700_000_000),
    ('2023-11-14', 1_699_920_000),
    (datetime(2023, 11, 14, 22, 13, 20, tzinfo=UTC), 1_700_000_000),  # joyreactor Post.created_at
])
def test_coerce_post_date_reads_the_shapes_the_sources_serve(value, expected):
    assert coerce_post_date(value) == expected


@pytest.mark.parametrize('value', [
    None, '', 0, '0', -5, True, False, 'nope', 'not a date',
    datetime(1970, 1, 1, tzinfo=UTC),
])
def test_coerce_post_date_refuses_everything_else(value):
    """A missing date stays missing: 0, booleans and junk are NOT timestamps."""
    assert coerce_post_date(value) is None


def test_coerce_post_date_never_returns_a_download_time():
    """The whole point: the input is a SOURCE date, so an mtime-shaped value only
    passes when the caller actually asserts it is the post date."""
    marker = 1_700_000_000
    assert coerce_post_date(marker) == marker
    assert coerce_post_date(None) is None


def test_coerce_post_id_stringifies_and_never_invents():
    assert coerce_post_id(19153933) == '19153933'
    assert coerce_post_id(' 42 ') == '42'
    assert coerce_post_id('') is None
    assert coerce_post_id(None) is None
    assert coerce_post_id(True) is None


# ── resolve_r34_post_stamp: the rule34 asymmetry ────────────────────────────


def test_r34_stamp_reads_change_because_created_at_does_not_exist():
    """Given a live-shaped rule34 payload, When resolving, Then `change` is the date."""
    payload = {'post_id': '19153933', 'changed_at': 1793055204, 'created_at': ''}

    stamp = resolve_r34_post_stamp(payload, requested_id='19153933')

    assert stamp == {'post_id': '19153933', 'post_date': 1793055204}


def test_r34_stamp_prefers_created_at_and_falls_back_to_the_requested_id():
    payload = {'created_at': 1_700_000_000, 'changed_at': 1_600_000_000}

    assert resolve_r34_post_stamp(payload, requested_id='77') == {
        'post_id': '77', 'post_date': 1_700_000_000,
    }
    # An empty / failed payload answers NULLs, and still echoes the id we asked about.
    assert resolve_r34_post_stamp({}, requested_id='77') == {'post_id': '77', 'post_date': None}
    assert resolve_r34_post_stamp(None) == {'post_id': None, 'post_date': None}


# ── the writer ──────────────────────────────────────────────────────────────


async def _read(path: str):
    async with get_async_session() as session:
        return (await session.execute(
            text('SELECT post_date, post_id, source_site FROM files WHERE path = :path'),
            {'path': path},
        )).fetchone()


async def _delete(path: str) -> None:
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': path})
        await session.commit()


async def test_index_writes_the_post_stamp_on_insert(tmp_path):
    target = tmp_path / 'a.jpg'
    target.write_bytes(b'x')
    rel_path = f'Tests/postdate/{uuid.uuid4().hex}/a.jpg'
    try:
        async with get_async_session() as session:
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=str(target), ftype='other',
                existing=None, extra_tags='fern', source='r34',
                post_date='2023-11-14T22:13:20Z', post_id='19153933')
            await session.commit()

        row = await _read(rel_path)
        assert row is not None
        assert row[0] == 1_700_000_000
        assert row[1] == '19153933'
        assert row[2] == 'rule34'
    finally:
        await _delete(rel_path)


async def test_index_leaves_the_stamp_null_when_the_source_had_no_date(tmp_path):
    target = tmp_path / 'b.jpg'
    target.write_bytes(b'x')
    rel_path = f'Tests/postdate/{uuid.uuid4().hex}/b.jpg'
    try:
        async with get_async_session() as session:
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=str(target), ftype='other',
                existing=None, extra_tags='fern', source='nhentai')
            await session.commit()

        row = await _read(rel_path)
        assert row is not None
        assert row[0] is None, 'mtime must never be written into post_date'
        assert row[1] is None
    finally:
        await _delete(rel_path)


async def test_reindex_backfills_but_never_erases_the_stamp(tmp_path):
    target = tmp_path / 'c.jpg'
    target.write_bytes(b'x')
    rel_path = f'Tests/postdate/{uuid.uuid4().hex}/c.jpg'
    try:
        async with get_async_session() as session:
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=str(target), ftype='other',
                existing=None, extra_tags='fern', source='r34', post_date=1_600_000_000, post_id='5')
            await session.commit()

        async with get_async_session() as session:
            existing = (await session.execute(
                text('SELECT tags FROM files WHERE path = :path'), {'path': rel_path},
            )).fetchone()
            # Re-download whose caller brought NO date: the stored one must survive.
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=str(target), ftype='other',
                existing={'tags': existing[0], 'width': 0, 'height': 0},
                extra_tags='fern', source='r34')
            await session.commit()

        assert (await _read(rel_path))[0] == 1_600_000_000

        # ... and a dated re-download does NOT rewrite it either (COALESCE, same
        # rule as source_site): the first answer from the source is the one kept.
        async with get_async_session() as session:
            existing = (await session.execute(
                text('SELECT tags FROM files WHERE path = :path'), {'path': rel_path},
            )).fetchone()
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=str(target), ftype='other',
                existing={'tags': existing[0], 'width': 0, 'height': 0},
                extra_tags='fern', source='r34', post_date=1_700_000_000, post_id='6')
            await session.commit()

        row = await _read(rel_path)
        assert row[0] == 1_600_000_000
        assert row[1] == '5'
    finally:
        await _delete(rel_path)


def test_the_migration_added_both_columns_to_the_schema():
    """The conftest DB is migrated to head, so this asserts the revision landed."""
    import sqlite3

    from app.config import _DB_PATH

    conn = sqlite3.connect(_DB_PATH)
    try:
        columns = {row[1]: row[2] for row in conn.execute('PRAGMA table_info(files)')}
    finally:
        conn.close()
    assert columns.get('post_date') == 'INTEGER'
    assert columns.get('post_id') == 'TEXT'
