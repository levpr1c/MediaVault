"""Search v2 — unit tests for the local tag index, feeds and the LIBRARY watermark.

No network and no live DB: remote clients are monkeypatched. Watermark tests use
the conftest temp database (migrated to head, so ``files.post_date`` exists) and
clean up every row they insert — the temp DB is shared by the whole session.

Run: uv run pytest tests/test_new_search.py -v
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from app.database import get_async_session
from app.services import search_v2 as sv2


def _post(post_id: int, created_at: int = 1_700_000_000, tags: list[str] | None = None) -> dict:
    return {
        'source': 'rule34',
        'id': post_id,
        'url': f'https://example.test/{post_id}',
        'preview_url': '',
        'file_url': '',
        'tags': tags or ['plain'],
        'score': 0,
        'created_at': created_at,
        'width': 0,
        'height': 0,
        'is_ai': sv2.is_ai_post('rule34', tags or ['plain']),
    }


async def _insert_file(*, tag: str, name: str, mtime: int, post_date=None, post_id=None,
                       source_site='rule34') -> str:
    """One ``files`` row with a unique path; returns the path for cleanup."""
    path = f'Tests/newsearch/{uuid.uuid4().hex}/{name}'
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, '
                'folder_type, phash, source_site, post_date, post_id) '
                'VALUES (:path, :name, :type, 0, :mtime, :tags, 0, 0, :created_at, '
                "'downloads', '', :source_site, :post_date, :post_id)"
            ),
            {
                'path': path, 'name': name, 'type': 'image', 'mtime': mtime,
                'tags': f'photo,{tag}', 'created_at': mtime,
                'source_site': source_site, 'post_date': post_date, 'post_id': post_id,
            },
        )
        await session.commit()
    return path


async def _cleanup(paths: list[str]) -> None:
    async with get_async_session() as session:
        for path in paths:
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': path})
        await session.commit()


# ── top-tags ────────────────────────────────────────────────────────────────


def test_top_tags_spreads_categories_and_excludes_meta_tags():
    """Given skewed category counts, When picking 6, Then several categories appear and photo is gone."""
    counts = {
        'general_a': 500, 'general_b': 400, 'general_c': 300, 'general_d': 200,
        'photo': 999, 'artist_a': 5, 'character_a': 7, 'copyright_a': 6,
    }
    categories = {
        'general_a': 'general', 'general_b': 'general', 'general_c': 'general',
        'general_d': 'general', 'photo': 'meta', 'artist_a': 'artist',
        'character_a': 'character', 'copyright_a': 'copyright',
    }

    picked = sv2.select_top_tags(counts, categories, limit=6)

    tags = [item['tag'] for item in picked]
    assert 'photo' not in tags
    assert len(picked) == 6
    assert {'artist', 'character', 'copyright'} <= {item['category'] for item in picked}
    per_category: dict[str, int] = {}
    for item in picked:
        per_category[item['category']] = per_category.get(item['category'], 0) + 1
    assert all(count <= sv2.TOP_TAGS_PER_CATEGORY for count in per_category.values())


def test_top_tags_fills_from_global_counts_when_categories_are_thin():
    counts = {f'general_{i}': 100 - i for i in range(10)}
    categories = {tag: 'general' for tag in counts}

    picked = sv2.select_top_tags(counts, categories, limit=7)

    assert len(picked) == 7
    assert [item['count'] for item in picked] == sorted((item['count'] for item in picked), reverse=True)


def test_top_tags_clamps_limit():
    counts = {'a': 2, 'b': 1}
    assert len(sv2.select_top_tags(counts, {}, limit=0)) == 1
    assert len(sv2.select_top_tags(counts, {}, limit=9999)) == 2


# ── local tag search ────────────────────────────────────────────────────────


def test_match_local_tags_shape_and_cap():
    counts = {f'tag_{i:02d}': i for i in range(30)}
    categories = {f'tag_{i:02d}': 'general' for i in range(30)}

    found = sv2.match_local_tags(counts, categories, 'TAG_', limit=5)

    assert len(found) == 5
    assert set(found[0]) == {'tag', 'category', 'count'}
    assert found[0]['tag'] == 'tag_29'
    assert found[0]['count'] == 29


def test_match_local_tags_excludes_meta_and_keeps_unknown_counts():
    counts = {'photo': 50, 'blue_eyes': 4}
    categories = {'blue_eyes': 'general', 'not_seen_locally': 'general'}

    found = sv2.match_local_tags(counts, categories, 'e', limit=20)

    by_tag = {item['tag']: item for item in found}
    assert 'photo' not in by_tag
    assert by_tag['blue_eyes'] == {'tag': 'blue_eyes', 'category': 'general', 'count': 4}
    assert by_tag['not_seen_locally']['count'] == 0


# ── AI mapping ──────────────────────────────────────────────────────────────


def test_ai_mapping_is_per_source_and_normalized():
    """rule34 spells it with underscores, Danbooru with hyphens; one place holds both."""
    assert 'ai_generated' in sv2.AI_TAGS_BY_SOURCE['rule34']
    assert 'ai_generated' not in sv2.AI_TAGS_BY_SOURCE['danbooru']
    assert 'ai-generated' in sv2.AI_TAGS_BY_SOURCE['danbooru']

    assert sv2.is_ai_post('rule34', ['ai_generated'])
    assert sv2.is_ai_post('danbooru', ['ai-generated'])
    assert sv2.is_ai_post('danbooru', ['AI-Generated'])
    assert not sv2.is_ai_post('danbooru', ['blue_eyes'])
    assert not sv2.is_ai_post('unknown_source', ['ai_generated'])

    assert sv2.ai_query_suffix('rule34', 'exclude') == '-ai_generated -ai-assisted -deepfake'
    assert sv2.ai_query_suffix('danbooru', 'exclude') == '-ai-generated -ai-assisted'
    assert sv2.ai_query_suffix('danbooru', 'include') == ''
    assert sv2.ai_query_suffix('danbooru', 'only') == ''


# ── since / period / AI filtering ───────────────────────────────────────────


def test_filter_source_posts_uses_since_and_drops_old_posts():
    posts = [_post(1), _post(2), _post(3)]

    kept = sv2.filter_source_posts('rule34', posts, since=2)

    assert [post['id'] for post in kept] == [3]


def test_filter_source_posts_period_and_ai_modes():
    posts = [_post(1, 100), _post(2, 300), _post(3, 500, tags=['ai_generated'])]

    assert [p['id'] for p in sv2.filter_source_posts('rule34', posts, cutoff=200)] == [3, 2]
    assert [p['id'] for p in sv2.filter_source_posts('rule34', posts, ai_mode='exclude')] == [2, 1]
    assert [p['id'] for p in sv2.filter_source_posts('rule34', posts, ai_mode='only')] == [3]


def test_filter_source_posts_caps_and_sorts_newest_first():
    posts = [_post(i, created_at=i) for i in range(10)]

    kept = sv2.filter_source_posts('rule34', posts, cap=3)

    assert [post['id'] for post in kept] == [9, 8, 7]


def test_a_post_without_a_date_survives_the_period_filter():
    """rule34 posts carry created_at=0 (the API has no such field) — they must not vanish."""
    posts = [_post(1, 0), _post(2, 5_000)]

    kept = sv2.filter_source_posts('rule34', posts, cutoff=1_000)

    assert [post['id'] for post in kept] == [2, 1]


# ── the watermark: max of the newest local files ────────────────────────────


async def test_watermark_is_the_max_post_date_of_the_newest_ten():
    """Given 12 local files for a tag, When summarizing, Then the newest 10 are read and the MAX date wins."""
    tag = f'wmtag_max_{uuid.uuid4().hex[:8]}'
    paths = []
    # Oldest row carries the LATEST post date: order by mtime must not decide the
    # answer, the max of `post_date` must.
    paths.append(await _insert_file(tag=tag, name='old_but_newest_post.jpg',
                                    mtime=1_000, post_date=1_700_000_900, post_id='999'))
    for i in range(11):
        paths.append(await _insert_file(tag=tag, name=f'f{i}.jpg', mtime=2_000 + i,
                                        post_date=1_700_000_000 + i, post_id=str(100 + i)))
    try:
        rows = await sv2.recent_local_files(tag)
        assert len(rows) == sv2.WATERMARK_SAMPLE == 10

        summary = sv2.summarize_watermark(rows, ['rule34'])
        assert summary['source'] == 'library'
        assert summary['post_date'] == 1_700_000_900
        assert summary['post_id'] == '999'
        assert summary['from_source'] == 'rule34'
        assert summary['sampled'] == 10
        assert summary['dated'] == 10
    finally:
        await _cleanup(paths)


async def test_watermark_uses_what_exists_when_fewer_than_ten():
    """Given 3 dated files, When summarizing, Then all three are read and the max still wins."""
    tag = f'wmtag_few_{uuid.uuid4().hex[:8]}'
    paths = [
        await _insert_file(tag=tag, name='a.jpg', mtime=1, post_date=1_600_000_000, post_id='1'),
        await _insert_file(tag=tag, name='b.jpg', mtime=2, post_date=1_650_000_000, post_id='2'),
        await _insert_file(tag=tag, name='c.jpg', mtime=3, post_date=1_640_000_000, post_id='3'),
    ]
    try:
        rows = await sv2.recent_local_files(tag)
        summary = sv2.summarize_watermark(rows, ['rule34'])

        assert summary['sampled'] == 3
        assert summary['dated'] == 3
        assert summary['post_date'] == 1_650_000_000
        assert summary['post_id'] == '2'
    finally:
        await _cleanup(paths)


async def test_undated_rows_report_how_many_contributed():
    """Given 4 files where only 1 has a post date, When summarizing, Then dated=1 of 4 is stated."""
    tag = f'wmtag_part_{uuid.uuid4().hex[:8]}'
    paths = [
        await _insert_file(tag=tag, name='dated.jpg', mtime=1, post_date=1_600_000_000, post_id='7'),
        *[
            await _insert_file(tag=tag, name=f'undated{i}.jpg', mtime=10 + i)
            for i in range(3)
        ],
    ]
    try:
        summary = sv2.summarize_watermark(await sv2.recent_local_files(tag), ['rule34'])

        assert summary['source'] == 'library'
        assert summary['post_date'] == 1_600_000_000
        assert summary['dated'] == 1
        assert summary['sampled'] == 4
    finally:
        await _cleanup(paths)


async def test_no_local_files_falls_back_to_period():
    """Given a tag with no local file at all, When summarizing, Then source='period' and no date is invented."""
    tag = f'wmtag_none_{uuid.uuid4().hex[:8]}'

    rows = await sv2.recent_local_files(tag)
    summary = await sv2.library_watermark(tag, ['rule34', 'danbooru'])

    assert rows == []
    assert summary['source'] == 'period'
    assert summary['post_date'] is None
    assert summary['post_id'] is None
    assert summary['sampled'] == 0
    assert summary['dated'] == 0


async def test_all_undated_files_fall_back_to_period():
    """Given local files that carry no post date, When summarizing, Then mtime is NEVER substituted."""
    tag = f'wmtag_undated_{uuid.uuid4().hex[:8]}'
    paths = [
        await _insert_file(tag=tag, name=f'u{i}.jpg', mtime=1_700_000_000 + i)
        for i in range(5)
    ]
    try:
        summary = sv2.summarize_watermark(await sv2.recent_local_files(tag), ['rule34'])

        assert summary['source'] == 'period'
        assert summary['post_date'] is None
        assert summary['sampled'] == 5
        assert summary['dated'] == 0
        # The download time IS reported, labelled as such — it is a fact, just
        # not the post date.
        assert summary['downloaded_at'] is not None
    finally:
        await _cleanup(paths)


async def test_bare_tag_matches_the_disambiguated_source_tag():
    """Given files tagged `fern_(sousou_no_frieren)`, When asking for `fern`, Then they are found."""
    base = f'fern_{uuid.uuid4().hex[:8]}'
    tag = f'{base}_(sousou_no_frieren)'
    paths = [await _insert_file(tag=tag, name='f.jpg', mtime=1, post_date=1_700_000_000, post_id='42')]
    try:
        rows = await sv2.recent_local_files(base)
        assert [row['path'] for row in rows] == paths

        # ... and the exact token still matches, and an unrelated tag does not.
        assert await sv2.recent_local_files(tag) != []
        assert await sv2.recent_local_files(f'{base}_other') == []
    finally:
        await _cleanup(paths)


def test_since_for_source_prefers_the_id_only_from_the_same_site():
    watermark = {
        'source': 'library', 'post_date': 1_700_000_000, 'post_id': '19153933',
        'from_source': 'rule34',
    }

    assert sv2.since_for_source(watermark, 'rule34') == 19_153_933
    # A different site's ids are a different sequence: fall back to the date.
    assert sv2.since_for_source(watermark, 'danbooru') is None
    # A non-numeric id cannot be compared with `<=`.
    assert sv2.since_for_source({**watermark, 'post_id': 'abc'}, 'rule34') is None
    # No library watermark at all.
    assert sv2.since_for_source({'source': 'period', 'post_id': '1', 'from_source': 'rule34'}, 'rule34') is None


# ── pagination: the cap of 50 ───────────────────────────────────────────────


def test_paginate_caps_a_page_at_fifty():
    """Given 387 posts, When asking for a page, Then no page is larger than 50 and counts describe the whole."""
    posts = [{'id': i} for i in range(387)]

    first = sv2.paginate(posts, 1)
    assert first['per_page'] == sv2.NEW_PAGE_SIZE == 50
    assert len(first['posts']) == 50
    assert first['total'] == 387
    assert first['pages'] == 8

    last = sv2.paginate(posts, 8)
    assert len(last['posts']) == 37

    # A caller cannot buy a bigger page.
    assert sv2.paginate(posts, 1, per_page=1000)['per_page'] == sv2.MAX_PAGE_SIZE == 50


def test_paginate_clamps_the_page_number():
    posts = [{'id': i} for i in range(120)]

    assert sv2.paginate(posts, 0)['page'] == 1
    assert sv2.paginate(posts, 99)['page'] == 3
    assert sv2.paginate([], 5) == {'posts': [], 'total': 0, 'page': 1, 'per_page': 50, 'pages': 0}


def test_the_library_budget_is_larger_than_the_window_budget():
    """A known cut-off can be walked completely; a window cannot, so it gets less.

    Measured on the live fern tag: 387 posts in 4 pages between the library
    watermark and "now" (53 with the default AI filter), against 20 055 posts in
    the whole tag. Ten pages of the latter is 15 s of somebody's evening.
    """
    assert sv2.MAX_PAGES_PERIOD < sv2.MAX_PAGES_PER_SOURCE
    assert sv2.PER_SOURCE_CAP == sv2.MAX_PAGES_PER_SOURCE * sv2.BOORU_PAGE_SIZE


# ── fan-out behaviour ───────────────────────────────────────────────────────


async def test_fetch_new_posts_reports_failures_instead_of_raising(monkeypatch):
    async def fake_watermark(tag, source_ids):
        return {'source': 'period', 'post_date': None, 'post_id': None, 'from_source': None,
                'sampled': 0, 'dated': 0, 'downloaded_at': None}

    async def fake_fetch(source, tag, settings, **kwargs):
        if source == 'danbooru':
            raise RuntimeError('boom')
        return [_post(10)], False

    monkeypatch.setattr(sv2, 'library_watermark', fake_watermark)
    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)
    sv2.clear_feed_cache()

    result = await sv2.fetch_new_posts(
        'some_tag', ['rule34', 'danbooru', 'nhentai'], period='all', ai_mode='include',
    )

    assert result['posts'][0]['id'] == 10
    assert {'source': 'danbooru', 'error': 'boom'} in result['errors']
    assert {'source': 'nhentai', 'error': 'unsupported_source'} in result['errors']
    assert result['watermark']['source'] == 'period'
    assert result['page'] == 1
    assert result['per_page'] == 50


async def test_fetch_new_posts_filters_by_the_library_watermark(monkeypatch):
    async def fake_watermark(tag, source_ids):
        return {'source': 'library', 'post_date': 1_700_000_000, 'post_id': '5',
                'from_source': 'rule34', 'sampled': 10, 'dated': 10, 'downloaded_at': None}

    seen: dict = {}

    async def fake_fetch(source, tag, settings, **kwargs):
        seen.update(kwargs)
        return [_post(4), _post(6)], False

    monkeypatch.setattr(sv2, 'library_watermark', fake_watermark)
    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)
    sv2.clear_feed_cache()

    result = await sv2.fetch_new_posts('some_tag', ['rule34'], ai_mode='include')

    # The id cut, taken from the watermark's own row, reaches the fetcher AND the filter.
    assert seen['stop_at_id'] == 5
    assert [post['id'] for post in result['posts']] == [6]
    assert result['watermark']['post_date'] == 1_700_000_000
    assert result['watermark']['post_id'] == '5'


async def test_fetch_new_posts_marks_a_page_budget_exhaustion_as_truncated(monkeypatch):
    async def fake_watermark(tag, source_ids):
        return {'source': 'period', 'post_date': None, 'post_id': None, 'from_source': None,
                'sampled': 0, 'dated': 0, 'downloaded_at': None}

    async def fake_fetch(source, tag, settings, **kwargs):
        return [_post(i, created_at=i) for i in range(1, 121)], True

    monkeypatch.setattr(sv2, 'library_watermark', fake_watermark)
    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)
    sv2.clear_feed_cache()

    result = await sv2.fetch_new_posts('some_tag', ['rule34'], period='all', ai_mode='include')

    assert result['truncated'] is True
    assert result['total'] == 120
    assert len(result['posts']) == 50


async def test_fetch_new_posts_caps_the_total_and_flags_truncated(monkeypatch):
    async def fake_watermark(tag, source_ids):
        return {'source': 'period', 'post_date': None, 'post_id': None, 'from_source': None,
                'sampled': 0, 'dated': 0, 'downloaded_at': None}

    async def fake_fetch(source, tag, settings, **kwargs):
        # 1200 > MAX_RESULTS, so the merge cap must bite.
        return [_post(i, created_at=i) for i in range(1, 1201)], False

    monkeypatch.setattr(sv2, 'library_watermark', fake_watermark)
    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)
    sv2.clear_feed_cache()

    result = await sv2.fetch_new_posts('some_tag', ['rule34', 'danbooru'], period='all', ai_mode='include')

    assert result['total'] == sv2.MAX_RESULTS
    assert result['truncated'] is True


async def test_paging_does_not_ask_the_sources_twice(monkeypatch):
    """Given a feed already fetched, When page 2 is requested, Then the sources are not asked again."""
    calls = {'n': 0}

    async def fake_watermark(tag, source_ids):
        return {'source': 'period', 'post_date': None, 'post_id': None, 'from_source': None,
                'sampled': 0, 'dated': 0, 'downloaded_at': None}

    async def fake_fetch(source, tag, settings, **kwargs):
        calls['n'] += 1
        return [_post(i, created_at=i) for i in range(1, 121)], False

    monkeypatch.setattr(sv2, 'library_watermark', fake_watermark)
    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)
    sv2.clear_feed_cache()

    first = await sv2.fetch_new_posts('cache_tag', ['rule34'], period='all', ai_mode='include')
    second = await sv2.fetch_new_posts('cache_tag', ['rule34'], period='all', ai_mode='include', page=2)

    assert calls['n'] == 1
    assert len(first['posts']) == 50
    assert len(second['posts']) == 50
    assert second['page'] == 2
    assert first['posts'][0]['id'] != second['posts'][0]['id']
    sv2.clear_feed_cache()


# ── auth gate ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize('method,path', [
    ('get', '/api/new/top-tags'),
    ('get', '/api/new/tags?q=blue'),
    ('get', '/api/new/posts?tag=blue_eyes'),
])
def test_new_endpoints_require_auth(client, method, path):
    response = client.get(path)
    assert response.status_code == 401, response.text


def test_the_mark_as_seen_endpoint_is_gone(auth_client):
    """The manual watermark was removed: the cut-off comes from the library now."""
    response = auth_client.post('/api/new/advance', json={'tag': 'x', 'source': 'rule34', 'last_id': 1})
    assert response.status_code in (404, 405), response.text


def test_new_tag_endpoints_return_the_contract_shape(auth_client):
    top = auth_client.get('/api/new/top-tags?limit=5')
    assert top.status_code == 200
    assert isinstance(top.json()['tags'], list)
    assert all(set(item) == {'tag', 'category', 'count'} for item in top.json()['tags'])

    search = auth_client.get('/api/new/tags?q=a&limit=5')
    assert search.status_code == 200
    assert isinstance(search.json()['tags'], list)
    assert all(set(item) == {'tag', 'category', 'count'} for item in search.json()['tags'])


def test_new_posts_validates_its_parameters(auth_client):
    assert auth_client.get('/api/new/posts').json()['error'] == 'tag_required'
    assert auth_client.get('/api/new/posts?tag=x&period=decade').json()['error'] == 'invalid_period'
    assert auth_client.get('/api/new/posts?tag=x&ai=maybe').json()['error'] == 'invalid_ai_mode'
    # A page size above the cap is CLAMPED, not rejected — the counter it feeds
    # must still describe the page it actually returned.
    assert sv2.MAX_PAGE_SIZE == 50


def test_tag_frequencies_endpoint_requires_auth(client):
    response = client.get('/api/tags/frequencies')
    assert response.status_code == 401, response.text


def test_tag_frequencies_endpoint_returns_counts_and_total(auth_client):
    response = auth_client.get('/api/tags/frequencies')
    assert response.status_code == 200
    payload = response.json()
    assert isinstance(payload.get('counts'), dict)
    assert isinstance(payload.get('total'), int)
    assert payload['total'] >= 0
