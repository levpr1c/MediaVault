"""Fast startup scan must reconcile the index with the filesystem.

Regression for the live failure (2026-12-26): after a startup / quick scan the
gallery still showed rows whose files were gone from the media directory (404
thumbnails / black tiles). Two causes are pinned here:

1. quick_scan skipped the whole walk whenever the total media file count matched
   the previous startup count — a swap (one deleted, one added) kept the count
   identical and left the deleted row in the DB forever;
2. `_is_dir_empty_sync` only inspected root files and one level of children, so
   a media tree whose files live deeper (`Downloads/<Site>/<pack>/...`) was
   misread as empty/unmounted and stale-row deletion was skipped.
"""

import pytest
from PIL import Image
from sqlalchemy import text

from app.database import get_async_session
from app.tasks import scan_quick

_PREFIX = 'qa_scan_reconcile/'


def _png(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new('RGB', (8, 8), (20, 120, 200)).save(path, 'PNG')


async def _seed_file(path: str, tags: str = '') -> None:
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': path})
        await session.execute(
            text(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, '
                'created_at, folder_type) VALUES (:path, :name, :type, 1, 1, :tags, 8, 8, 1, :ft)'
            ),
            {'path': path, 'name': path.rsplit('/', 1)[-1], 'type': 'image', 'tags': tags,
             'ft': 'gallery'},
        )
        await session.commit()


async def _paths() -> set[str]:
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT path FROM files WHERE path LIKE :p'), {'p': f'{_PREFIX}%'}
        )).fetchall()
    return {row[0] for row in rows}


@pytest.fixture
async def clean_rows():
    async def _cleanup():
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM file_tags WHERE path LIKE :p'), {'p': f'{_PREFIX}%'})
            await session.execute(text('DELETE FROM files WHERE path LIKE :p'), {'p': f'{_PREFIX}%'})
            await session.commit()
    await _cleanup()
    yield
    await _cleanup()


async def _run_quick(media: str, monkeypatch, *, prev_count: int) -> dict:
    settings = {
        'media_dir': media,
        'startup_scan_count': prev_count,
        'startup_scan_dir': media,
        'gallery_dir': 'Gallery',
        'comics_dir': 'Comics',
        'downloads_dir': 'Downloads',
    }
    saved: dict = {}
    monkeypatch.setattr(scan_quick, 'load_settings', lambda: dict(settings))
    monkeypatch.setattr(scan_quick, 'save_settings', lambda s: saved.update(s))
    await scan_quick.quick_scan(force=False)
    return saved


@pytest.mark.asyncio
async def test_quick_scan_prunes_missing_and_adds_new_even_when_count_matches(
    tmp_path, monkeypatch, clean_rows
):
    media = tmp_path / 'media'
    _png(media / f'{_PREFIX}present.png')
    stale = f'{_PREFIX}missing.png'
    await _seed_file(stale, tags='photo')

    # Old shortcut: prev_count == current_count (1) returned early and left the
    # deleted row in the DB while never indexing the new file.
    await _run_quick(str(media), monkeypatch, prev_count=1)

    assert await _paths() == {f'{_PREFIX}present.png'}
    assert stale not in await _paths()


@pytest.mark.asyncio
async def test_quick_scan_still_prunes_when_files_live_deeper_than_two_levels(
    tmp_path, monkeypatch, clean_rows
):
    media = tmp_path / 'media'
    # Depth 5: root/Downloads/Rule34/pack/deep/file.png. The old depth-2
    # _is_dir_empty returned True here and skipped stale deletion.
    _png(media / 'qa_scan_reconcile' / 'Downloads' / 'Rule34' / 'pack' / 'deep' / 'present.png')
    stale = f'{_PREFIX}missing_deep.png'
    await _seed_file(stale)

    await _run_quick(str(media), monkeypatch, prev_count=99)

    assert stale not in await _paths()
    assert 'qa_scan_reconcile/Downloads/Rule34/pack/deep/present.png' in await _paths()


@pytest.mark.asyncio
async def test_quick_scan_relocation_claims_target_and_moves_file_tags(
    tmp_path, monkeypatch, clean_rows
):
    """Two stale rows with one surviving basename: relocate once, prune the other."""
    media = tmp_path / 'media'
    _png(media / f'{_PREFIX}new' / 'dup.png')
    first_stale = f'{_PREFIX}old1/dup.png'
    second_stale = f'{_PREFIX}old2/dup.png'
    await _seed_file(first_stale, tags='photo')
    await _seed_file(second_stale)
    async with get_async_session() as session:
        await session.execute(
            text('INSERT INTO file_tags (path, tag) VALUES (:path, :tag)'),
            {'path': first_stale, 'tag': 'photo'},
        )
        await session.commit()

    await _run_quick(str(media), monkeypatch, prev_count=2)

    assert await _paths() == {f'{_PREFIX}new/dup.png'}
    async with get_async_session() as session:
        tags = (await session.execute(text('SELECT path, tag FROM file_tags WHERE path LIKE :p'),
                                      {'p': f'{_PREFIX}%'})).fetchall()
    assert set(tags) == {(f'{_PREFIX}new/dup.png', 'photo')}


@pytest.mark.asyncio
async def test_is_dir_empty_sees_files_at_any_depth(tmp_path):
    from app.tasks.scan_helpers import _is_dir_empty_sync

    media = tmp_path / 'media'
    deep = media / 'Downloads' / 'Site' / 'pack' / 'deep'
    _png(deep / 'x.png')
    assert _is_dir_empty_sync(str(media)) is False

    empty = tmp_path / 'empty'
    (empty / 'Downloads' / 'Site').mkdir(parents=True)
    assert _is_dir_empty_sync(str(empty)) is True
