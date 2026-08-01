"""Unit tests for nhentai search tag resolution (Б7: batch tag_ids → names).

All HTTP is mocked via httpx.MockTransport — no real network.
"""

import httpx
import pytest

from src.backends.api_raw import ApiRawBackend

# tag_ids → {id, type, name} as returned by /api/v2/tags/ids
_TAG_ENTRIES = {
    12227: {'id': 12227, 'type': 'language', 'name': 'english'},
    35763: {'id': 35763, 'type': 'tag', 'name': 'sole male'},
    17249: {'id': 17249, 'type': 'language', 'name': 'translated'},
}

_SEARCH_TWO = {
    'result': [
        {
            'id': 400000,
            'media_id': 1234567,
            'english_title': 'First Gallery',
            'japanese_title': '',
            'thumbnail': '1/1234567/1.jpg',
            'num_pages': 5,
            'num_favorites': 10,
            'tag_ids': [12227, 35763, 17249],
            'blacklisted': False,
        },
        {
            'id': 400001,
            'media_id': 1234568,
            'english_title': 'Second Gallery',
            'japanese_title': '',
            'thumbnail': '1/1234568/1.jpg',
            'num_pages': 3,
            'num_favorites': 2,
            'tag_ids': [12227, 35763],
            'blacklisted': False,
        },
    ],
    'total': 2,
}


@pytest.fixture
def install_transport(monkeypatch):
    """Route all httpx.AsyncClient() traffic in api_raw through a MockTransport."""

    def _install(handler):
        transport = httpx.MockTransport(handler)
        real_client = httpx.AsyncClient
        # Fresh client per httpx.AsyncClient() — each `async with` block in
        # api_raw enters AND closes its own client, so reusing one instance
        # would make the second request hit a closed client.
        monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: real_client(transport=transport))
        return transport

    return _install


def _tags_ids_handler(search_json, tag_entries, batch_calls, batch_error=None):
    def handler(request):
        if request.url.path == '/api/v2/search':
            return httpx.Response(200, json=search_json)
        if request.url.path == '/api/v2/tags/ids':
            ids_csv = request.url.params.get('ids', '')
            batch_calls.append(ids_csv)
            if batch_error is not None:
                raise batch_error
            ids = [int(x) for x in ids_csv.split(',') if x]
            return httpx.Response(200, json=[tag_entries[i] for i in ids if i in tag_entries])
        raise AssertionError(f'unexpected request: {request.url}')

    return handler


async def test_search_resolves_tag_ids_to_categories(install_transport):
    batch_calls = []
    install_transport(_tags_ids_handler(_SEARCH_TWO, _TAG_ENTRIES, batch_calls))
    out = await ApiRawBackend()._search_nhentai('ladybug', 1, {})

    assert out['total'] == 2
    first = out['results'][0]
    assert first['id'] == 400000
    assert first['tags'] == ['english', 'sole male', 'translated']
    assert first['tag_language'] == ['english', 'translated']
    assert first['tag_general'] == ['sole male']
    assert first['tag_artist'] == []
    second = out['results'][1]
    assert second['tags'] == ['english', 'sole male']
    assert second['tag_language'] == ['english']
    assert second['tag_general'] == ['sole male']
    assert batch_calls == ['12227,17249,35763']


async def test_search_empty_tag_ids_no_batch_call(install_transport):
    batch_calls = []
    search_one = {
        'result': [{
            'id': 7,
            'media_id': 77,
            'english_title': 'No Tags',
            'japanese_title': '',
            'thumbnail': '',
            'num_pages': 1,
            'tag_ids': [],
            'blacklisted': False,
        }],
        'total': 1,
    }
    install_transport(_tags_ids_handler(search_one, _TAG_ENTRIES, batch_calls))
    out = await ApiRawBackend()._search_nhentai('query', 1, {})

    assert len(out['results']) == 1
    r = out['results'][0]
    assert r['tags'] == []
    assert r['tag_artist'] == []
    assert r['tag_character'] == []
    assert r['tag_copyright'] == []
    assert r['tag_general'] == []
    assert r['tag_language'] == []
    assert r['tag_category'] == []
    assert batch_calls == []


async def test_search_batch_failure_returns_results_without_tags(install_transport):
    batch_calls = []
    handler = _tags_ids_handler(
        _SEARCH_TWO, _TAG_ENTRIES, batch_calls, batch_error=httpx.ConnectError('mock failure')
    )
    install_transport(handler)
    out = await ApiRawBackend()._search_nhentai('ladybug', 1, {})

    assert len(out['results']) == 2
    first = out['results'][0]
    assert first['id'] == 400000
    assert first['title'] == 'First Gallery'
    assert first['tags'] == []
    assert first['tag_language'] == []
    assert first['tag_general'] == []
    assert out['results'][1]['tags'] == []


async def test_search_numeric_branch_passes_tag_fields(monkeypatch):
    backend = ApiRawBackend()
    meta = {
        'id': 123456,
        'media_id': '223344',
        'title': 'Numeric Gallery',
        'preview_url': 'https://t.nhentai.net/1/223344/1t.jpg',
        'tags': ['english', 'sole male'],
        'tag_artist': ['artist a'],
        'tag_character': ['char b'],
        'tag_copyright': ['parody c'],
        'tag_general': ['sole male'],
        'tag_language': ['english'],
        'tag_category': ['doujinshi'],
        'num_pages': 7,
    }

    async def fake_fetch(gid, settings):
        return meta

    monkeypatch.setattr(backend, '_fetch_nhentai', fake_fetch)
    out = await backend._search_nhentai('123456', 1, {})

    assert out['total'] == 1
    r = out['results'][0]
    assert r['tags'] == ['english', 'sole male']
    assert r['tag_artist'] == ['artist a']
    assert r['tag_character'] == ['char b']
    assert r['tag_copyright'] == ['parody c']
    assert r['tag_general'] == ['sole male']
    assert r['tag_language'] == ['english']
    assert r['tag_category'] == ['doujinshi']


async def test_search_many_tag_ids_splits_into_multiple_batch_calls(install_transport):
    n = 250
    batch_calls = []
    big_gallery = {
        'id': 1,
        'media_id': 1,
        'english_title': 'Big',
        'japanese_title': '',
        'thumbnail': '',
        'num_pages': 1,
        'tag_ids': list(range(1, n + 1)),
        'blacklisted': False,
    }

    def handler(request):
        if request.url.path == '/api/v2/search':
            return httpx.Response(200, json={'result': [big_gallery], 'total': 1})
        if request.url.path == '/api/v2/tags/ids':
            ids_csv = request.url.params.get('ids', '')
            batch_calls.append(ids_csv)
            ids = [int(x) for x in ids_csv.split(',') if x]
            return httpx.Response(
                200, json=[{'id': i, 'type': 'tag', 'name': f'tag-{i}'} for i in ids]
            )
        raise AssertionError(f'unexpected request: {request.url}')

    install_transport(handler)
    out = await ApiRawBackend()._search_nhentai('query', 1, {})

    assert len(batch_calls) == 3
    assert all(len(csv.split(',')) <= 100 for csv in batch_calls)
    assert len(out['results'][0]['tags']) == n
    assert len(out['results'][0]['tag_general']) == n
