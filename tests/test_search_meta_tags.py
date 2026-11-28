"""The META-TAG mapping (`video` / `photo`) and the local-library search it feeds.

«Я не могу чё-то делать поиск по мета-тегу VIDEO и photo» — the owner's words.
`video` and `photo` are META tags (`config.META_TAGS`): `photo` is stamped on
every untagged image, `video` on every video. Every tag LIST drops them on
purpose, so they were unsearchable. They are now answered as PREDICATES over
`files` by `search_v2.LOCAL_META_QUERIES`:

    video → type = 'video'
    photo → type = 'image' AND <the canonical untagged predicate>

These tests fail if that table is removed or reworded — the mapping is the
feature, so it is pinned at both ends: the pure plan and the live rows.

Rows are inserted into the conftest temp DB (migrated to head) and removed
again; the DB is shared by the whole session, so every test cleans up.
"""

from __future__ import annotations

import uuid

from sqlalchemy import text

from app.database import get_async_session
from app.services import search_v2 as sv2


async def _insert(*, ftype: str, tags: str, name: str) -> str:
    """One ``files`` row with a unique path; returns the path for cleanup."""
    path = f'Tests/metatags/{uuid.uuid4().hex}/{name}'
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, '
                'folder_type, phash, source_site, post_date, post_id) '
                "VALUES (:path, :name, :type, 0, :mtime, :tags, 0, 0, :created_at, "
                "'downloads', '', NULL, NULL, NULL)"
            ),
            {
                'path': path, 'name': name, 'type': ftype, 'mtime': 1_700_000_000,
                'tags': tags, 'created_at': 1_700_000_000,
            },
        )
        await session.commit()
    return path


async def _cleanup(paths: list[str]) -> None:
    async with get_async_session() as session:
        for path in paths:
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': path})
        await session.commit()


# ── The table itself ────────────────────────────────────────────────────────


def test_video_is_a_type_predicate_not_a_substring():
    """Given the word video, When planned, Then it is a SQL type predicate."""
    plan = sv2.local_query_plan('video')

    assert plan['kind'] == 'meta'
    assert plan['where'] == "type = 'video'"
    # No bound parameter: the predicate is a literal over `files`, so it cannot
    # degrade into a `LIKE '%video%'` guess.
    assert plan['params'] == {}


def test_photo_is_the_untagged_image_predicate():
    """Given the word photo, When planned, Then it is image AND untagged."""
    plan = sv2.local_query_plan('photo')

    assert plan['kind'] == 'meta'
    assert plan['where'].startswith("type = 'image' AND ")
    # The untagged half is the canonical SQL twin of `_has_non_meta_tags`
    # (media_helpers._UNTAGGED_SQL) — reusing it is what makes `photo` mean
    # exactly what the gallery's «без тегов» filter means.
    assert plan['where'] == sv2.LOCAL_META_QUERIES['photo']
    assert 'NOT EXISTS' in plan['where']
    assert '_sp' in plan['where']


def test_meta_words_are_case_and_space_insensitive():
    """Given ' VIDEO ', When planned, Then it still resolves to the predicate."""
    assert sv2.local_query_plan(' VIDEO ')['kind'] == 'meta'
    assert sv2.local_query_plan('Photo\n')['kind'] == 'meta'


def test_other_words_stay_text_searches():
    """Given a normal tag, When planned, Then it is a bound LIKE over name/tags."""
    plan = sv2.local_query_plan('solo')

    assert plan['kind'] == 'text'
    assert plan['tag'] is None
    assert plan['params'] == {'q_like': '%solo%'}
    assert ':q_like' in plan['where']


def test_empty_query_matches_nothing():
    """Given nothing typed, When planned, Then the predicate is false by construction."""
    assert sv2.local_query_plan('   ')['where'] == '1 = 0'


# ── The live rows ───────────────────────────────────────────────────────────


async def test_search_video_returns_only_videos():
    """Given one video and one image, When searching video, Then only the video comes back."""
    video = await _insert(ftype='video', tags='animated,sound,video', name='clip.mp4')
    image = await _insert(ftype='image', tags='photo', name='untagged.png')
    try:
        answer = await sv2.search_local_library('video')

        paths = [row['path'] for row in answer['results']]
        types = {row['type'] for row in answer['results']}
        assert video in paths
        assert image not in paths
        assert types == {'video'}
        assert answer['kind'] == 'meta'
        # The count is a COUNT over the same predicate, so it can never describe
        # a different set than the page it summarises.
        assert answer['total'] >= 1
    finally:
        await _cleanup([video, image])


async def test_search_photo_returns_only_untagged_images():
    """Given an untagged image and a tagged one, When searching photo, Then only the untagged."""
    untagged = await _insert(ftype='image', tags='photo', name='naked.png')
    tagged = await _insert(ftype='image', tags='photo,solo', name='tagged.png')
    video = await _insert(ftype='video', tags='video', name='clip2.mp4')
    try:
        answer = await sv2.search_local_library('photo')

        paths = [row['path'] for row in answer['results']]
        assert untagged in paths
        assert tagged not in paths
        # `photo` is an IMAGE predicate: a video is not an untagged photo.
        assert video not in paths
        assert {row['type'] for row in answer['results']} == {'image'}
    finally:
        await _cleanup([untagged, tagged, video])


async def test_local_cards_carry_no_meta_chips():
    """Given a video row, When it becomes a card, Then its chips hold no meta token."""
    video = await _insert(ftype='video', tags='animated,video,sound', name='clip3.mp4')
    try:
        answer = await sv2.search_local_library('video')
        card = next(row for row in answer['results'] if row['path'] == video)

        assert 'video' not in card['tags']
        assert 'animated' not in card['tags']
        # The type survives as its own field — that is what the card's badge reads.
        assert card['type'] == 'video'
        # Both URLs are the app's own relative surfaces, thumbnail first.
        assert card['preview_url'].startswith('/api/thumbnail?path=')
        assert card['file_url'].startswith('/api/media?path=')
    finally:
        await _cleanup([video])


async def test_unknown_word_is_a_text_search_over_name_and_tags():
    """Given a word nobody tagged, When it shares a file name, Then the row is found."""
    marker = 'zzmetatag' + uuid.uuid4().hex[:8]
    path = await _insert(ftype='image', tags='photo', name=f'{marker}.png')
    try:
        answer = await sv2.search_local_library(marker)

        assert answer['kind'] == 'text'
        assert [row['path'] for row in answer['results']] == [path]
    finally:
        await _cleanup([path])
