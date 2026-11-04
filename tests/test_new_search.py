"""Search v2 — unit tests for the local tag index, feeds and watermark.

No network and no live DB: remote clients are monkeypatched, and the
watermark test uses the conftest temp database (migrated to head, so
``search_watermarks`` exists).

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
        'is_ai': sv2.is_ai_post('rule34', tags or ['plain']),
    }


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


# ── fan-out behaviour ───────────────────────────────────────────────────────


async def test_fetch_new_posts_reports_failures_instead_of_raising(monkeypatch):
    async def fake_fetch(source, tag, period, ai_mode, settings):
        if source == 'danbooru':
            raise RuntimeError('boom')
        return [_post(10)]

    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)

    result = await sv2.fetch_new_posts(
        'some_tag', ['rule34', 'danbooru', 'nhentai'], period='all', ai_mode='include', mode='period',
    )

    assert result['posts'][0]['id'] == 10
    assert {'source': 'danbooru', 'error': 'boom'} in result['errors']
    assert {'source': 'nhentai', 'error': 'unsupported_source'} in result['errors']
    assert result['since'] is None


async def test_fetch_new_posts_since_mode_filters_and_reports_watermark(monkeypatch):
    async def fake_load_watermarks(tag, source_ids):
        return {'rule34': 5}

    async def fake_fetch(source, tag, period, ai_mode, settings):
        return [_post(4), _post(6)]

    monkeypatch.setattr(sv2, 'load_watermarks', fake_load_watermarks)
    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)

    result = await sv2.fetch_new_posts('some_tag', ['rule34'], ai_mode='include', mode='since')

    assert [post['id'] for post in result['posts']] == [6]
    assert result['since'] == 5
    assert result['errors'] == []


async def test_fetch_new_posts_caps_total_and_flags_truncated(monkeypatch):
    async def fake_fetch(source, tag, period, ai_mode, settings):
        return [_post(i, created_at=i) for i in range(1, 121)]

    monkeypatch.setattr(sv2, '_fetch_one', fake_fetch)

    result = await sv2.fetch_new_posts('some_tag', ['rule34', 'danbooru'], period='all', ai_mode='include',
                                       mode='period')

    assert len(result['posts']) == sv2.MAX_RESULTS
    assert result['truncated'] is True


# ── watermark upsert (real temp DB) ─────────────────────────────────────────


async def test_advance_watermark_upserts_and_only_moves_forward():
    tag = f'test-watermark-{uuid.uuid4().hex}'
    try:
        await sv2.advance_watermark(tag, 'rule34', 100)
        await sv2.advance_watermark(tag, 'rule34', 50)
        await sv2.advance_watermark(tag, 'rule34', 150)

        async with get_async_session() as session:
            row = (await session.execute(
                text('SELECT last_id, last_seen FROM search_watermarks WHERE tag = :tag AND source = :source'),
                {'tag': tag, 'source': 'rule34'},
            )).fetchone()

        assert row is not None
        assert row[0] == 150
        assert row[1]
    finally:
        async with get_async_session() as session:
            await session.execute(
                text('DELETE FROM search_watermarks WHERE tag = :tag'), {'tag': tag},
            )
            await session.commit()


# ── auth gate ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize('method,path', [
    ('get', '/api/new/top-tags'),
    ('get', '/api/new/tags?q=blue'),
    ('get', '/api/new/posts?tag=blue_eyes'),
    ('post', '/api/new/advance'),
])
def test_new_endpoints_require_auth(client, method, path):
    if method == 'post':
        response = client.post(path, json={})
    else:
        response = client.get(path)
    assert response.status_code == 401, response.text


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
    assert auth_client.get('/api/new/posts?tag=x&mode=forever').json()['error'] == 'invalid_mode'
