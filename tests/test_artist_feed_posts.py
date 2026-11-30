"""Artist feed — the NETWORK half (``services/artist_feed_posts.py``).

Covered, per the lane's contract:

* danbooru is cut SERVER-SIDE (the ``date:>=`` metatag reaches the URL);
* rule34 is cut CLIENT-SIDE (a full page whose oldest post is at/below the
  boundary stops the walk instead of reading five more pages);
* three sources merge into one list ordered by ``post_date`` DESC;
* ``already_local`` matches ``(post_id, source_site)`` and the md5 in a filename,
  and an owned post stays in the list;
* a failing source only costs its own entry in ``per_source``;
* ``boundary.source='none'`` keeps undated posts and marks them ``date_known``;
* the cursor continues each source where it stopped;
* rule34 without credentials answers ``no_credentials`` without an HTTP call;
* the route's auth gate and ``invalid_cursor``.

HTTP is faked with ``httpx.MockTransport`` + ``monkeypatch`` only. The temp DB
is the conftest one; every row this file inserts is removed again.

Run: uv run pytest tests/test_artist_feed_posts.py -v
"""

from __future__ import annotations

import asyncio
import contextlib
import threading
import time
import uuid
from urllib.parse import unquote

import httpx
import pytest
from sqlalchemy import text

from app.database import get_async_session
from app.services import artist_feed_posts as afp

_REAL_ASYNC_CLIENT = httpx.AsyncClient

_PREFIX = 'Tests/artistfeednet/'


# ── fixtures / helpers ─────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _no_cached_pages(monkeypatch):
    # A refill between pages waits API_DELAY (1 s) for real etiquette; tests do
    # not need to spend it.
    monkeypatch.setattr(afp, 'API_DELAY', 0)
    afp.clear_feed_cache()
    yield
    afp.clear_feed_cache()


def _unique_tag() -> str:
    return f'zzfeednet_{uuid.uuid4().hex[:10]}'


def _boundary(date: int | None) -> dict:
    return {'post_date': date, 'source': 'library' if date else 'none'}


@pytest.fixture
def boundary(monkeypatch):
    """Patch the library boundary (and return a setter)."""

    def _set(date: int | None):
        async def fake(tag: str) -> dict:
            return _boundary(date)

        monkeypatch.setattr(afp, 'library_boundary', fake)
        return _boundary(date)

    return _set


@pytest.fixture
def page_fetch(monkeypatch):
    """Patch one page fetch; returns the call log.

    ``pages`` maps ``{site: {page: [posts]}}``; a missing page is a short (empty)
    page, which the production code treats as "this source is done".
    """
    calls: list[tuple[str, int]] = []

    def _install(pages: dict, *, exhausted: bool = False, undated: int = 0, raises=None):
        async def fake(site, tag, page, limit, boundary_date, settings):
            calls.append((site, page))
            if raises and site in raises:
                raise raises[site]
            posts = list((pages.get(site) or {}).get(page, []))
            return posts, exhausted or not posts, undated

        monkeypatch.setattr(afp, '_fetch_page', fake)
        return calls

    return _install


def _post(source: str, post_id: str, date: int | None, md5: str = '', tags: str = 'tag') -> dict:
    digest = md5 or uuid.uuid4().hex
    return afp._post(
        source,
        post_id,
        date,
        thumb=f'https://cdn.test/{digest}_thumb.jpg',
        file_url=f'https://cdn.test/{digest}.jpg',
        tags=tags,
    )


def _settings(creds: dict | None = None) -> dict:
    return {'credentials': creds or {}}


@pytest.fixture
def settings(monkeypatch):
    def _set(creds: dict | None = None):
        monkeypatch.setattr(afp, 'load_settings', lambda: _settings(creds))

    return _set


async def _insert_file(*, name: str, post_id: str | None = None,
                       source_site: str | None = None, tags: str = 'photo',
                       post_date: int | None = None) -> str:
    path = f'{_PREFIX}{uuid.uuid4().hex}/{name}'
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, '
                'created_at, folder_type, phash, source_site, post_date, post_id) '
                'VALUES (:path, :name, :type, 0, 0, :tags, 0, 0, 0, '
                "'downloads', '', :source_site, :post_date, :post_id)"
            ),
            {
                'path': path, 'name': name, 'type': 'image', 'tags': tags,
                'source_site': source_site, 'post_date': post_date, 'post_id': post_id,
            },
        )
        await session.commit()
    return path


async def _cleanup(paths: list[str], *, tags: list[str] | None = None) -> None:
    async with get_async_session() as session:
        for path in paths:
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': path})
        for tag in tags or []:
            await session.execute(
                text('DELETE FROM artist_feeds WHERE tag = :tag'), {'tag': tag}
            )
            await session.execute(
                text('DELETE FROM tag_category_members WHERE tag_name = :tag'), {'tag': tag}
            )
        await session.commit()


def _install_async_transport(monkeypatch, handler):
    """Make every ``httpx.AsyncClient`` in the process use a MockTransport."""
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport)
    )


# ── danbooru: the server does the cut ──────────────────────────────────────


async def test_danbooru_asks_the_server_for_the_date_and_maps_the_contract(
    monkeypatch, boundary, settings,
):
    """Given a library boundary, When danbooru is fetched, Then date:>= is in the URL."""
    boundary(1_767_225_600)  # 2026-01-01T00:00:00Z
    settings()
    urls: list[str] = []
    md5 = 'ab' * 16

    def handler(request):
        urls.append(unquote(str(request.url)))
        return httpx.Response(
            200,
            headers={'x-total-count': '1'},
            json=[{
                'id': 101,
                'tag_string': 'fern_(sousou_no_frieren) blue_eyes',
                'file_url': f'https://cdn.donmai.us/original/ab/cd/{md5}.png',
                'preview_file_url': f'https://cdn.donmai.us/preview/ab/cd/{md5}.jpg',
                'created_at': '2026-01-05T10:00:00-05:00',
                'image_width': 800,
                'image_height': 1200,
                'score': 5,
            }],
        )

    _install_async_transport(monkeypatch, handler)

    result = await afp.feed_posts('fern_(sousou_no_frieren)', ['danbooru'], limit=5)

    assert urls, 'danbooru was never asked'
    assert 'date:>=2026-01-01' in urls[0], urls[0]
    assert result['boundary'] == {'post_date': 1_767_225_600, 'source': 'library'}
    assert [post['id'] for post in result['posts']] == ['101']
    post = result['posts'][0]
    assert set(post) == {'id', 'source', 'post_date', 'thumb', 'file_url', 'page_url',
                         'tags', 'already_local', 'date_known'}
    assert post['source'] == 'danbooru'
    assert post['date_known'] is True and post['post_date'] > 0
    assert post['page_url'] == 'https://danbooru.donmai.us/posts/101'
    assert post['tags'] == 'fern_(sousou_no_frieren) blue_eyes'
    assert post['already_local'] is False
    assert result['per_source'] == {'danbooru': {'ok': True, 'got': 1}}
    assert result['next_cursor'] is None  # one short page = the source is done


# ── rule34: the client does the stopping ───────────────────────────────────


def test_local_stop_keeps_undated_posts_and_never_uses_them_to_stop():
    posts = [
        afp._post('rule34', '1', 500),
        afp._post('rule34', '2', 0),        # no date at all
        afp._post('rule34', '3', 400),      # at the boundary
        afp._post('rule34', '4', 300),
    ]

    kept, stopped, undated = afp.local_stop(posts, 400)

    assert [post['id'] for post in kept] == ['1', '2']
    assert stopped is True
    assert undated == 1
    assert afp.local_stop(posts, None) == (posts, False, 1)


async def test_rule34_stops_inside_a_full_page_at_the_boundary(
    monkeypatch, boundary, settings,
):
    """Given a FULL page whose oldest post is below the boundary, Then the walk stops.

    A short page would end the source anyway; 100 posts prove the STOP is what
    ended it, and that nothing at/below the boundary is emitted.
    """
    boundary(1_749_000_000)  # 2025-06-02T06:00:00Z
    settings({'rule34': {'uid': '1', 'key': 'k'}})
    md5s = [f'{n:032x}' for n in range(100)]
    payload = [
        {
            'id': 10_000 - n,
            'tags': 'fern_(sousou_no_frieren)',
            'file_url': f'https://us.rule34.xxx/images/1/{md5s[n]}.jpeg',
            'preview_url': f'https://us.rule34.xxx/thumbnails/1/{md5s[n]}.jpg',
            # 12 hours apart, newest first: the tail falls below the boundary.
            'created_at': f'2025-06-{max(1, 10 - n // 2):02d} 12:00:00',
            'width': 800,
            'height': 1200,
            'score': 1,
        }
        for n in range(100)
    ]

    def handler(request):
        if 'json=1' in str(request.url):
            return httpx.Response(200, json=payload)
        return httpx.Response(200, text='<posts count="100"></posts>')

    _install_async_transport(monkeypatch, handler)

    result = await afp.feed_posts('fern_(sousou_no_frieren)', ['rule34'], limit=5)

    assert len(result['posts']) == 5
    assert all(post['post_date'] > 1_749_000_000 for post in result['posts'])
    assert result['per_source']['rule34']['ok'] is True
    assert result['per_source']['rule34']['got'] == 5
    # The boundary was hit inside a full page, so rule34 gets no continuation.
    assert result['next_cursor'] is None


async def test_rule34_without_credentials_reports_it_without_asking(
    monkeypatch, boundary, settings,
):
    boundary(1_749_000_000)
    settings()  # no rule34 uid/key

    async def forbidden(*args, **kwargs):
        raise AssertionError('rule34 must not be asked without credentials')

    monkeypatch.setattr('backends.search_tags', forbidden)

    result = await afp.feed_posts('fern_(sousou_no_frieren)', ['rule34'], limit=5)

    assert result['posts'] == []
    assert result['per_source'] == {'rule34': {'ok': False, 'reason': 'no_credentials'}}
    assert result['next_cursor'] is None


async def test_e621_goes_through_the_sync_client_on_a_worker_thread(
    monkeypatch, boundary, settings,
):
    """Given e621, When fetched, Then the booru_client path is used with date:>=.

    The booru_client family is synchronous (its limiter sleeps), so it must be
    off the event loop — this walks the real client, not a stub.
    """
    boundary(1_767_225_600)
    settings({'e621': {'username': 'u', 'api_key': 'k'}})
    seen: list[str] = []
    md5 = 'cd' * 16

    def handler(request):
        seen.append(unquote(str(request.url)))
        return httpx.Response(200, json={'posts': [{
            'id': 202,
            'tag_string': 'fern_(sousou_no_frieren)',
            'created_at': '2026-02-01T00:00:00.000Z',
            'file': {'url': f'https://static1.e621.net/data/cd/cd/{md5}.png',
                     'width': 900, 'height': 1300},
            'sample': {'url': f'https://static1.e621.net/data/sample/{md5}.jpg'},
            'preview': {'url': f'https://static1.e621.net/data/preview/{md5}.jpg'},
        }]})

    transport = httpx.MockTransport(handler)

    def fake_get(url, **kwargs):
        # ``httpx.get`` accepts per-call ``proxy``/``trust_env``; ``Client.get``
        # does not, so they move to the constructor.
        proxy = kwargs.pop('proxy', None)
        trust_env = kwargs.pop('trust_env', True)
        with httpx.Client(transport=transport, proxy=proxy, trust_env=trust_env) as sync_client:
            return sync_client.get(url, **kwargs)

    monkeypatch.setattr(httpx, 'get', fake_get)

    result = await afp.feed_posts('fern_(sousou_no_frieren)', ['e621'], limit=5)

    assert seen and 'date:>=2026-01-01' in seen[0], seen
    assert [post['id'] for post in result['posts']] == ['202']
    post = result['posts'][0]
    assert post['source'] == 'e621'
    assert post['file_url'].endswith(f'{md5}.png')
    assert post['page_url'] == 'https://e621.net/posts/202'
    assert post['date_known'] is True


# ── merge across three sources ─────────────────────────────────────────────


async def test_three_sources_merge_into_one_date_ordered_list(boundary, settings, page_fetch):
    """Given danbooru 10, rule34 9+8 and yandere 6, Then the merged list is by date."""
    boundary(1_000)
    settings()
    page_fetch({
        'danbooru': {1: [_post('danbooru', 'd1', 900)]},
        'rule34': {1: [_post('rule34', 'r1', 800), _post('rule34', 'r2', 700)]},
        'yandere': {1: [_post('yandere', 'y1', 600)]},
    })

    result = await afp.feed_posts('artist', ['danbooru', 'rule34', 'yandere'], limit=10)

    assert [(post['source'], post['post_date']) for post in result['posts']] == [
        ('danbooru', 900),
        ('rule34', 800),
        ('rule34', 700),
        ('yandere', 600),
    ]
    assert [post['post_date'] for post in result['posts']] == sorted(
        (post['post_date'] for post in result['posts']), reverse=True
    )
    assert result['per_source'] == {
        'danbooru': {'ok': True, 'got': 1},
        'rule34': {'ok': True, 'got': 2},
        'yandere': {'ok': True, 'got': 1},
    }


async def test_a_page_is_capped_at_limit_and_keeps_the_newest(boundary, settings, page_fetch):
    boundary(None)
    settings()
    page_fetch({'danbooru': {1: [_post('danbooru', str(n), 1000 - n) for n in range(10)]}})

    result = await afp.feed_posts('artist', ['danbooru'], limit=3)

    assert [post['post_date'] for post in result['posts']] == [1000, 999, 998]
    assert result['per_source']['danbooru'] == {'ok': True, 'got': 3}
    assert result['next_cursor'] is not None


# ── already_local ──────────────────────────────────────────────────────────


async def test_already_local_matches_post_id_and_filename_md5_without_dropping(
    boundary, settings, page_fetch,
):
    boundary(None)
    settings()
    by_id = '11111111111111111111111111111111'
    by_md5 = '22222222222222222222222222222222'
    paths = []
    try:
        paths.append(await _insert_file(
            name='owned.jpg', post_id='501', source_site='danbooru', post_date=1_700_000_000,
        ))
        paths.append(await _insert_file(name=f'{by_md5}.jpg'))
        page_fetch({
            'danbooru': {1: [_post('danbooru', '501', 900, md5=by_id)]},
            'rule34': {1: [_post('rule34', '502', 800, md5=by_md5)]},
        })

        result = await afp.feed_posts('artist', ['danbooru', 'rule34'], limit=10)

        flags = {post['source']: post['already_local'] for post in result['posts']}
        assert flags == {'danbooru': True, 'rule34': True}
        # Owned posts stay in the list — the page labels them, it does not hide them.
        assert len(result['posts']) == 2
    finally:
        await _cleanup(paths)


async def test_a_post_the_owner_does_not_have_is_not_flagged(boundary, settings, page_fetch):
    boundary(None)
    settings()
    page_fetch({'danbooru': {1: [_post('danbooru', '999999', 900)]}})

    result = await afp.feed_posts('artist', ['danbooru'], limit=5)

    assert result['posts'][0]['already_local'] is False


# ── failure isolation ──────────────────────────────────────────────────────


async def test_a_failing_source_does_not_kill_the_page(boundary, settings, page_fetch):
    boundary(None)
    settings()
    page_fetch(
        {'danbooru': {1: [_post('danbooru', '1', 900)]}},
        raises={'rule34': RuntimeError('boom')},
    )

    result = await afp.feed_posts('artist', ['danbooru', 'rule34'], limit=5)

    assert [post['id'] for post in result['posts']] == ['1']
    assert result['per_source']['danbooru'] == {'ok': True, 'got': 1}
    assert result['per_source']['rule34'] == {'ok': False, 'reason': 'boom'}


async def test_an_unknown_source_is_reported_and_never_asked(boundary, settings, page_fetch):
    boundary(None)
    settings()
    calls = page_fetch({'danbooru': {1: [_post('danbooru', '1', 900)]}})

    result = await afp.feed_posts('artist', ['danbooru', 'nope'], limit=5)

    assert result['per_source']['nope'] == {'ok': False, 'reason': 'unknown_source'}
    assert ('nope', 1) not in calls


# ── boundary.source == 'none' ──────────────────────────────────────────────


async def test_boundary_none_falls_back_to_the_newest_source_post(
    monkeypatch, boundary, settings,
):
    """Given no dated local file, When fetching, Then the newest found post is the boundary.

    The page is returned whole with its own ``date_known`` flags, and a
    client-stop source is not walked deeper: there is no library date to cut at,
    so «граница по источнику» is the answer, not five pages of history.
    """
    boundary(None)
    settings()
    seen: list[int | None] = []

    async def fake(site, tag, page, limit, boundary_date, settings):
        seen.append(boundary_date)
        return [
            _post('rule34', '1', 900),
            afp._post('rule34', '2', 0, tags='tag'),  # not a stop signal
        ], False, 1

    monkeypatch.setattr(afp, '_fetch_page', fake)

    result = await afp.feed_posts('artist', ['rule34'], limit=5)

    assert seen == [None]
    assert result['boundary'] == {'post_date': 900, 'source': 'none'}
    assert [post['date_known'] for post in result['posts']] == [True, False]
    assert len(result['posts']) == 2
    assert result['per_source']['rule34']['undated'] == 1
    assert result['per_source']['rule34']['got'] == 2
    assert result['next_cursor'] is None


# ── cursor continuation ────────────────────────────────────────────────────


async def test_cursor_continues_each_source_instead_of_rereading_page_one(
    boundary, settings, page_fetch,
):
    boundary(10)  # a library boundary below every post: nothing stops locally
    settings()
    calls = page_fetch({
        'danbooru': {
            1: [_post('danbooru', 'd1', 100), _post('danbooru', 'd2', 90)],
            2: [_post('danbooru', 'd3', 50)],
        },
        'rule34': {
            1: [_post('rule34', 'r1', 80), _post('rule34', 'r2', 70)],
            2: [],
        },
    })

    first = await afp.feed_posts('artist', ['danbooru', 'rule34'], limit=2)
    assert [post['id'] for post in first['posts']] == ['d1', 'd2']
    assert first['next_cursor'] is not None
    assert calls == [('danbooru', 1), ('rule34', 1)]

    second = await afp.feed_posts(
        'artist', ['danbooru', 'rule34'], limit=2, cursor=first['next_cursor'],
    )

    assert [post['id'] for post in second['posts']] == ['r1', 'r2']
    # page 1 of danbooru is NOT read again; both sources continue where they stopped.
    assert ('danbooru', 1) not in calls[2:]
    assert calls[2:] == [('danbooru', 2), ('rule34', 1)]
    assert not {post['id'] for post in first['posts']} & {post['id'] for post in second['posts']}


async def test_fallback_boundary_is_carried_into_the_cursor(boundary, settings, page_fetch):
    """Given no library date, When continuing, Then the source-derived boundary is kept."""
    boundary(None)
    settings()
    page_fetch({'danbooru': {
        1: [_post('danbooru', 'd1', 900), _post('danbooru', 'd2', 800)],
        2: [_post('danbooru', 'd3', 700)],
    }})

    first = await afp.feed_posts('artist', ['danbooru'], limit=1)
    assert first['boundary'] == {'post_date': 900, 'source': 'none'}
    assert first['next_cursor'] is not None

    second = await afp.feed_posts(
        'artist', ['danbooru'], limit=1, cursor=first['next_cursor'],
    )

    assert [post['id'] for post in second['posts']] == ['d2']
    assert second['boundary'] == {'post_date': 900, 'source': 'none'}


def test_cursor_is_opaque_and_round_trips():
    states = {'danbooru': {'page': 2, 'offset': 3}, 'rule34': {'page': 1, 'offset': 0}}

    token = afp.encode_cursor(states, 1_700_000_000, ['danbooru', 'rule34'], 1_600_000_000)

    assert 'danbooru' not in token  # base64, not a readable query string
    decoded = afp.decode_cursor(token)
    assert decoded['sources'] == states
    assert decoded['requested'] == ['danbooru', 'rule34']
    assert decoded['last'] == 1_700_000_000
    assert decoded['boundary'] == 1_600_000_000
    with pytest.raises(ValueError):
        afp.decode_cursor('not-a-cursor')


# ── boundary wiring (DB) ───────────────────────────────────────────────────


async def test_boundary_comes_from_the_feed_lists_own_calculation(settings):
    """The endpoint reads ``artist_feeds.list_feeds``; it does not recompute it."""
    tag = _unique_tag()
    paths: list[str] = []
    try:
        async with get_async_session() as session:
            await session.execute(
                text(
                    'INSERT OR REPLACE INTO artist_feeds (tag, position, enabled, created_at) '
                    'VALUES (:tag, 0, 1, 0)'
                ),
                {'tag': tag},
            )
            await session.commit()
        paths.append(await _insert_file(
            name='dated.jpg', tags=f'photo,{tag}', post_date=1_760_000_000,
            post_id='1', source_site='danbooru',
        ))

        boundary = await afp.library_boundary(tag)

        assert boundary == {'post_date': 1_760_000_000, 'source': 'library'}
        assert await afp.library_boundary(_unique_tag()) == {
            'post_date': None, 'source': 'none',
        }
    finally:
        await _cleanup(paths, tags=[tag])


# ── route: gate and validation ─────────────────────────────────────────────


def test_feed_endpoint_requires_auth(client):
    assert client.get('/api/new/feed/fern').status_code == 401


def test_feed_endpoint_rejects_a_broken_cursor(auth_client, boundary):
    boundary(None)

    response = auth_client.get('/api/new/feed/fern?cursor=not-a-cursor')

    assert response.status_code == 400
    assert response.json() == {'error': 'invalid_cursor'}


def test_feed_endpoint_returns_the_contract_shape(auth_client, boundary, settings, page_fetch):
    boundary(None)
    settings()
    page_fetch({'danbooru': {1: [_post('danbooru', '1', 900)]}})

    response = auth_client.get('/api/new/feed/fern?sources=danbooru&limit=5')

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {'tag', 'boundary', 'posts', 'next_cursor', 'per_source'}
    assert body['tag'] == 'fern'
    assert body['per_source'] == {'danbooru': {'ok': True, 'got': 1}}
    assert set(body['posts'][0]) == {'id', 'source', 'post_date', 'thumb', 'file_url',
                                     'page_url', 'tags', 'already_local', 'date_known'}


def test_feed_endpoint_clamps_limit_and_defaults_sources(auth_client, boundary, settings, page_fetch):
    boundary(None)
    settings()
    calls = page_fetch({
        'danbooru': {1: [_post('danbooru', '1', 900)]},
        'rule34': {1: [_post('rule34', '2', 800)]},
    })

    response = auth_client.get('/api/new/feed/fern?limit=999')

    assert response.status_code == 200
    assert response.json()['per_source'] == {
        'danbooru': {'ok': True, 'got': 1},
        'rule34': {'ok': True, 'got': 1},
    }
    assert {site for site, _ in calls} == {'danbooru', 'rule34'}


# ── the wall: several tags mixed, each with its own boundary ───────────────


@pytest.fixture
def wall_meta(monkeypatch):
    """Patch the wall's DB half (``tag_stats`` / ``tag_kinds``)."""

    def _set(boundaries: dict[str, int | None], kinds: dict[str, str] | None = None):
        async def fake_stats(tags):
            return {
                tag: {
                    'tag': tag,
                    'local_count': 1 if boundaries.get(tag) else 0,
                    'dated_count': 1 if boundaries.get(tag) else 0,
                    'post_date': boundaries.get(tag),
                }
                for tag in tags
            }

        async def fake_kinds(tags):
            return {tag: (kinds or {}).get(tag, 'artist') for tag in tags}

        monkeypatch.setattr(afp, 'tag_stats', fake_stats)
        monkeypatch.setattr(afp, 'tag_kinds', fake_kinds)

    return _set


@pytest.fixture
def wall_fetch(monkeypatch):
    """Patch one page fetch, keyed by ``(tag, site)``; returns the call log.

    ``pages`` maps ``{(tag, site): {page: [posts]}}``; a missing page is a short
    (empty) page, i.e. that pair has nothing left inside its tag's boundary.
    """
    calls: list[tuple[str, str, int, int | None]] = []

    def _install(pages: dict, *, exhausted: dict | None = None,
                 undated: dict | None = None, raises: dict | None = None):
        async def fake(site, tag, page, limit, boundary_date, settings):
            calls.append((site, tag, page, boundary_date))
            if raises and (tag, site) in raises:
                raise raises[(tag, site)]
            posts = list((pages.get((tag, site)) or {}).get(page, []))
            done = (exhausted or {}).get((tag, site), not posts)
            return posts, done, (undated or {}).get((tag, site), 0)

        monkeypatch.setattr(afp, '_fetch_page', fake)
        return calls

    return _install


def _wall_tag(name: str) -> str:
    return f'zzwall_{name}'


async def test_wall_mixes_tags_and_a_post_matching_two_appears_once(
    settings, wall_meta, wall_fetch,
):
    """Given two selected tags, Then one post answering both is ONE card.

    This is the core of «они смешиваются, а не фильтруют»: the post is not
    duplicated, and ``matched_tags`` says every selected tag it satisfied.
    """
    settings()
    first, second = _wall_tag('artist'), _wall_tag('copyright')
    wall_meta({first: 100, second: 100}, kinds={first: 'artist', second: 'copyright'})
    wall_fetch({
        (first, 'danbooru'): {1: [_post('danbooru', '1', 900), _post('danbooru', '2', 800)]},
        (second, 'danbooru'): {1: [_post('danbooru', '1', 900), _post('danbooru', '3', 700)]},
    })

    result = await afp.wall_posts([first, second], ['danbooru'], limit=10)

    assert [post['id'] for post in result['posts']] == ['1', '2', '3']
    by_id = {post['id']: post for post in result['posts']}
    assert by_id['1']['matched_tags'] == [first, second]
    assert by_id['2']['matched_tags'] == [first]
    assert by_id['3']['matched_tags'] == [second]
    # The merged list is ordered by date across tags, not grouped by tag.
    assert [post['post_date'] for post in result['posts']] == [900, 800, 700]
    assert result['per_source'] == {'danbooru': {'ok': True, 'got': 3}}


async def test_wall_respects_a_different_boundary_per_tag(settings, wall_meta, wall_fetch):
    """One tag cut at 2026-11-08, another at 2026-10-21 → both are respected.

    The boundary travels into the per-source fetch as that tag's own date, so a
    source that supports ``date:>=`` is cut at two different points in the same
    page — not at one shared boundary.
    """
    settings()
    first, second = _wall_tag('a'), _wall_tag('b')
    newest, older = 1_762_560_000, 1_761_000_000
    wall_meta({first: newest, second: older})
    calls = wall_fetch({
        (first, 'danbooru'): {1: [_post('danbooru', '1', newest + 10)]},
        (second, 'danbooru'): {1: [_post('danbooru', '2', older + 10)]},
    })

    result = await afp.wall_posts([first, second], ['danbooru'], limit=10)

    seen = {tag: boundary for _site, tag, _page, boundary in calls}
    assert seen == {first: newest, second: older}
    assert result['tags'] == [
        {'tag': first, 'kind': 'artist',
         'boundary': {'post_date': newest, 'source': 'library'}},
        {'tag': second, 'kind': 'artist',
         'boundary': {'post_date': older, 'source': 'library'}},
    ]
    assert [post['id'] for post in result['posts']] == ['1', '2']


async def test_wall_drops_a_tag_without_a_dated_local_file(
    settings, wall_meta, wall_fetch,
):
    """«Тогда, наверное, не показывать ничего»: no dated file → not asked at all.

    There is no source-side fallback on the wall, so the tag is absent from the
    fetch, from the cursor and from the posts — but it is still REPORTED with
    ``source: 'none'`` so the page can explain the silence.
    """
    settings()
    live, dead = _wall_tag('live'), _wall_tag('dead')
    wall_meta({live: 100, dead: None})
    calls = wall_fetch({(live, 'danbooru'): {1: [_post('danbooru', '1', 900)]}})

    result = await afp.wall_posts([live, dead], ['danbooru'], limit=10)

    assert {tag for _site, tag, _page, _boundary in calls} == {live}
    assert calls[0][:3] == ('danbooru', live, 1)
    assert result['posts'][0]['id'] == '1'
    assert result['tags'][1] == {
        'tag': dead, 'kind': 'artist', 'boundary': {'post_date': None, 'source': 'none'},
    }
    assert result['per_source'] == {'danbooru': {'ok': True, 'got': 1}}


async def test_wall_cursor_continues_each_tag_source_pair(settings, wall_meta, wall_fetch):
    """Continuation re-reads at most the page each pair stopped on."""
    settings()
    first, second = _wall_tag('c1'), _wall_tag('c2')
    wall_meta({first: 10, second: 10})
    calls = wall_fetch({
        (first, 'danbooru'): {
            1: [_post('danbooru', 'd1', 100), _post('danbooru', 'd2', 90)],
            2: [_post('danbooru', 'd4', 50)],
        },
        (second, 'danbooru'): {
            1: [_post('danbooru', 'd3', 95)],
            2: [_post('danbooru', 'd5', 40)],
        },
    })

    first_page = await afp.wall_posts([first, second], ['danbooru'], limit=3)
    assert [post['id'] for post in first_page['posts']] == ['d1', 'd3', 'd2']
    assert first_page['next_cursor'] is not None
    assert calls == [
        ('danbooru', first, 1, 10),
        ('danbooru', second, 1, 10),
    ]

    second_page = await afp.wall_posts(
        [first, second], ['danbooru'], limit=3, cursor=first_page['next_cursor'],
    )

    # Neither pair re-reads page 1: both continue at page 2.
    assert [call[:3] for call in calls[2:4]] == [
        ('danbooru', first, 2),
        ('danbooru', second, 2),
    ]
    assert not [call for call in calls[2:] if call[2] == 1]
    assert [post['id'] for post in second_page['posts']] == ['d4', 'd5']
    assert not {post['id'] for post in first_page['posts']} & {
        post['id'] for post in second_page['posts']
    }


async def test_wall_failing_pairs_are_isolated_per_source(settings, wall_meta, wall_fetch):
    """A dead pair costs its entry in ``per_source``; the other tag still renders."""
    settings()
    good, bad = _wall_tag('good'), _wall_tag('bad')
    wall_meta({good: 10, bad: 10})
    wall_fetch(
        {(good, 'danbooru'): {1: [_post('danbooru', '1', 900)]}},
        raises={(bad, 'danbooru'): RuntimeError('boom')},
    )

    result = await afp.wall_posts([good, bad], ['danbooru'], limit=10)

    assert [post['id'] for post in result['posts']] == ['1']
    assert result['per_source'] == {'danbooru': {'ok': True, 'got': 1, 'failed_tags': 1}}


async def test_wall_source_that_fails_for_every_tag_is_ok_false(settings, wall_meta, wall_fetch):
    settings()
    tag = _wall_tag('only')
    wall_meta({tag: 10})
    wall_fetch({}, raises={(tag, 'rule34'): RuntimeError('boom')})

    result = await afp.wall_posts([tag], ['rule34'], limit=10)

    assert result['posts'] == []
    assert result['per_source'] == {'rule34': {'ok': False, 'reason': 'boom'}}


async def test_wall_cursor_is_the_same_opaque_format_as_a_feed():
    token = afp.encode_cursor({'danbooru' + '\x1f' + 'tag': {'page': 2, 'offset': 1}},
                              1_700_000_000, ['danbooru' + '\x1f' + 'tag'])
    decoded = afp.decode_cursor(token)
    assert decoded['sources'] == {'danbooru\x1ftag': {'page': 2, 'offset': 1}}


# ── wall route ─────────────────────────────────────────────────────────────


def test_wall_endpoint_requires_auth(client):
    assert client.get('/api/new/wall?tags=fern').status_code == 401


def test_wall_endpoint_returns_the_contract_shape(auth_client, settings, wall_meta, wall_fetch):
    settings()
    tag = _wall_tag('route')
    wall_meta({tag: 10}, kinds={tag: 'character'})
    wall_fetch({(tag, 'danbooru'): {1: [_post('danbooru', '1', 900)]}})

    response = auth_client.get(f'/api/new/wall?tags={tag}&sources=danbooru&limit=5')

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {'tags', 'posts', 'next_cursor', 'per_source'}
    assert body['tags'] == [{
        'tag': tag, 'kind': 'character',
        'boundary': {'post_date': 10, 'source': 'library'},
    }]
    assert set(body['posts'][0]) == {
        'id', 'source', 'post_date', 'thumb', 'file_url', 'page_url', 'tags',
        'already_local', 'date_known', 'matched_tags',
    }
    assert body['posts'][0]['matched_tags'] == [tag]


def test_wall_endpoint_requires_at_least_one_tag(auth_client):
    response = auth_client.get('/api/new/wall?tags=')
    assert response.status_code == 400
    assert response.json() == {'error': 'tags_required'}


def test_wall_endpoint_caps_the_tag_count(auth_client):
    tags = ','.join(_wall_tag(f'n{n}') for n in range(afp.MAX_WALL_TAGS + 1))
    response = auth_client.get(f'/api/new/wall?tags={tags}')
    assert response.status_code == 400
    assert response.json() == {'error': 'too_many_tags'}


def test_wall_endpoint_rejects_a_broken_cursor(auth_client, settings, wall_meta):
    settings()
    wall_meta({_wall_tag('cur'): 10})
    response = auth_client.get(f'/api/new/wall?tags={_wall_tag("cur")}&cursor=not-a-cursor')
    assert response.status_code == 400
    assert response.json() == {'error': 'invalid_cursor'}


def test_wall_endpoint_with_no_dated_tag_asks_no_source(auth_client):
    """A real (unpatched) boundary pass: no dated local file → zero requests.

    This is the owner's «не показывать ничего» wired end to end: the tag is
    reported with ``source: 'none'``, ``posts`` is empty, and ``per_source``
    has an entry for every requested site with ``got: 0`` — no source was asked.
    """
    tag = _wall_tag('nodated')
    afp.clear_feed_cache()

    response = auth_client.get(f'/api/new/wall?tags={tag}&sources=danbooru,rule34')

    assert response.status_code == 200
    body = response.json()
    assert body['tags'] == [{
        'tag': tag, 'kind': 'artist',
        'boundary': {'post_date': None, 'source': 'none'},
    }]
    assert body['posts'] == []
    assert body['next_cursor'] is None
    assert body['per_source'] == {
        'danbooru': {'ok': True, 'got': 0},
        'rule34': {'ok': True, 'got': 0},
    }
    afp.clear_feed_cache()


# ── the bounded feed pool: fan-out cannot exhaust the shared threads ───────


async def test_wall_blocking_fanout_stays_inside_the_dedicated_feed_pool(
    monkeypatch, settings, wall_meta,
):
    """24 blocking dispatches (8 tags × the 3 synchronous sites) peak at ≤ 6.

    The three synchronous adapters block in ``client.search``. Without the
    dedicated pool + admission semaphore, all 24 enter the shared default
    executor at once, and a timed-out request leaves them running.
    """
    assert afp.FEED_THREAD_LIMIT == 6, 'the bound is one slot per supported site'
    settings()
    tags = [_wall_tag(f'pool{i}') for i in range(8)]
    wall_meta({tag: 100 for tag in tags})
    sites = ['e621', 'gelbooru', 'realbooru']

    lock = threading.Lock()
    state = {'active': 0, 'peak': 0, 'calls': 0, 'submitted': 0, 'peak_submitted': 0}

    class _FakeClient:
        def search(self, query, page, size):
            with lock:
                state['calls'] += 1
                state['active'] += 1
                state['peak'] = max(state['peak'], state['active'])
            try:
                time.sleep(0.03)
            finally:
                with lock:
                    state['active'] -= 1
            return {'results': []}

    class _FakeFactory:
        @staticmethod
        def get_client(site, credentials=None):
            return _FakeClient()

    class _CountingExecutor:
        """Wraps the real pool and counts work SUBMITTED but not yet finished.

        The pool's own 6 workers would cap *running* threads even without the
        gate; only this counter shows whether abandoned work is piling up in
        the executor's queue.
        """

        def __init__(self, inner):
            self._inner = inner

        def submit(self, fn, *args, **kwargs):
            with lock:
                state['submitted'] += 1
                state['peak_submitted'] = max(state['peak_submitted'], state['submitted'])

            def _wrapped(*a, **k):
                try:
                    return fn(*a, **k)
                finally:
                    with lock:
                        state['submitted'] -= 1

            return self._inner.submit(_wrapped, *args, **kwargs)

    from app.services import booru_client

    monkeypatch.setattr(booru_client.BooruClientFactory, 'get_client', _FakeFactory.get_client)
    monkeypatch.setattr(afp, '_feed_executor', _CountingExecutor(afp._feed_executor))

    result = await afp.wall_posts(tags, sites, limit=5)

    assert result['posts'] == []
    assert state['calls'] == len(tags) * len(sites), 'every pair was dispatched once'
    assert state['peak'] <= afp.FEED_THREAD_LIMIT, (
        f"peak concurrency {state['peak']} exceeded the pool bound"
    )
    assert state['peak_submitted'] <= afp.FEED_THREAD_LIMIT, (
        f"peak submitted {state['peak_submitted']} exceeded the admission gate "
        '— timed-out work is queuing in the pool'
    )
    assert state['peak'] >= 2, 'the wall still fans out in parallel'


async def test_cancelled_dispatch_waits_for_the_gate_without_starting_a_thread(monkeypatch):
    """A caller cancelled while waiting for a slot never dispatches its thread.

    ``wait_for`` cannot cancel running thread work, so the gate must be
    acquired BEFORE ``run_in_executor``.
    """
    gate = asyncio.Semaphore(1)
    monkeypatch.setattr(afp, '_feed_gate', lambda: gate)

    started = threading.Event()
    release = threading.Event()

    def slow():
        started.set()
        release.wait(5)
        return 'slow'

    loop = asyncio.get_running_loop()
    first = asyncio.create_task(afp._run_blocking_feed(slow))
    await loop.run_in_executor(None, started.wait, 2)

    ran: list[int] = []
    second = asyncio.create_task(afp._run_blocking_feed(lambda: ran.append(1)))
    await asyncio.sleep(0.05)
    second.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await second

    assert ran == [], 'a cancelled waiter must not reach a worker thread'

    release.set()
    assert await first == 'slow'
