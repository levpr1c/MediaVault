"""Rule34 search tag_info grouping (search JSON path).

Covers the last search gap (tagfetch + downloads already carry tag_info):

- keyed search requests JSON (json=1 + fields=tag_info, pid/limit kept) and
  returns per-post tag_info alongside existing fields
- keyless search stays on the XML path byte-identically (no tag_info key)
- JSON-path failure falls back to XML parsing (no regression)
- card payload groups from response tag_info (artist/character/copyright/
  general/meta + uncategorized remainder, unknown wire type → uncategorized)
- heuristic fallback when tag_info is absent (prefix → category, plain →
  uncategorized)

All HTTP via httpx.MockTransport — no real network, no real keys.
"""

import httpx
import pytest

import backends
from backends.api_raw import ApiRawBackend

_REAL_ASYNC_CLIENT = httpx.AsyncClient

_KEYED = {'credentials': {'rule34': {'uid': '1', 'key': 'k'}}}

_TAG_INFO = [
    {'tag': 'r34s_artist_a', 'type': 'artist', 'count': 5},
    {'tag': 'r34s_char_b', 'type': 'character', 'count': 7},
    {'tag': 'r34s_copy_c', 'type': 'copyright', 'count': 3},
    {'tag': 'r34s_gen_d', 'type': 'tag', 'count': 300},
    {'tag': 'r34s_meta_e', 'type': 'metadata', 'count': 42},
    {'tag': 'r34s_weird_f', 'type': 'weird-type', 'count': 1},
]

_TAGS_LINE = 'r34s_artist_a r34s_char_b r34s_copy_c r34s_gen_d r34s_meta_e r34s_weird_f r34s_plain_g'


@pytest.fixture
def install_transport(monkeypatch):
    def _install(handler):
        transport = httpx.MockTransport(handler)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport))
        return transport

    return _install


def _json_payload():
    return [
        {
            'id': 424242,
            'tags': _TAGS_LINE,
            'file_url': 'https://example.test/full.jpg',
            'preview_url': 'https://example.test/prev.jpg',
            'sample_url': 'https://example.test/sample.jpg',
            'width': 800,
            'height': 600,
            'created_at': '2024-01-01 00:00:00',
            'owner': 'someone',
            'tag_info': _TAG_INFO,
        }
    ]


_XML_ONE = (
    '<posts count="1"><post id="11" tags="r34s_xml_a r34s_xml_b" '
    'file_url="https://example.test/f.jpg" preview_url="https://example.test/p.jpg" '
    'sample_url="https://example.test/s.jpg" width="100" height="200" '
    'created_at="2024-01-01" owner="owner1" /></posts>'
)


async def test_keyed_search_uses_json_with_fields_and_returns_tag_info(install_transport):
    """Given creds, When searching, Then JSON (json=1 + fields=tag_info) with parsed tag_info."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        assert 'api.rule34.xxx' in request.url.host
        return httpx.Response(200, json=_json_payload())

    install_transport(handler)
    out = await ApiRawBackend()._search_rule34('r34s_q', 1, _KEYED)

    assert any('json=1' in u and 'fields=tag_info' in u for u in seen_urls), seen_urls
    assert any('pid=0' in u and 'limit=100' in u for u in seen_urls), seen_urls
    assert out['total'] == 1
    post = out['results'][0]
    assert post['id'] == '424242'
    assert post['tags'] == _TAGS_LINE.split()
    assert post['tag_info'] == {
        'r34s_artist_a': 'artist',
        'r34s_char_b': 'character',
        'r34s_copy_c': 'copyright',
        'r34s_gen_d': 'tag',
        'r34s_meta_e': 'metadata',
        'r34s_weird_f': 'weird-type',
    }
    assert post['file_url'] == 'https://example.test/full.jpg'
    assert post['preview_url'] == 'https://example.test/prev.jpg'
    assert post['sample_url'] == 'https://example.test/sample.jpg'
    assert post['width'] == 800
    assert post['height'] == 600
    assert post['owner'] == 'someone'
    assert post['source'] == 'rule34'


async def test_keyed_search_page_two_sends_pid_one(install_transport):
    """Given page=2, When searching keyed, Then pid=1 is preserved on the JSON URL."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        return httpx.Response(200, json=_json_payload())

    install_transport(handler)
    await ApiRawBackend()._search_rule34('r34s_q', 2, _KEYED)

    assert any('pid=1' in u and 'json=1' in u for u in seen_urls), seen_urls


async def test_keyless_search_stays_on_xml_path(install_transport):
    """Given no creds, When searching, Then legacy XML parsing unchanged (no tag_info key)."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        return httpx.Response(200, text=_XML_ONE)

    install_transport(handler)
    out = await ApiRawBackend()._search_rule34('r34s_q', 1, {})

    assert all('json=1' not in u for u in seen_urls), seen_urls
    assert out['total'] == 1
    post = out['results'][0]
    assert post['id'] == '11'
    assert post['tags'] == ['r34s_xml_a', 'r34s_xml_b']
    assert post['file_url'] == 'https://example.test/f.jpg'
    assert post['width'] == 100
    assert post['height'] == 200
    assert post['owner'] == 'owner1'
    assert post['source'] == 'rule34'
    assert 'tag_info' not in post


async def test_json_failure_falls_back_to_xml(install_transport):
    """Given keyed search with broken JSON path, When JSON errors, Then XML fallback parses."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        if 'json=1' in str(request.url):
            return httpx.Response(500, text='error')
        return httpx.Response(200, text=_XML_ONE)

    install_transport(handler)
    out = await ApiRawBackend()._search_rule34('r34s_q', 1, _KEYED)

    assert any('json=1' in u for u in seen_urls), seen_urls
    assert out['total'] == 1
    assert out['results'][0]['tags'] == ['r34s_xml_a', 'r34s_xml_b']


def _fake_search(result: dict):
    async def _search(*args, **kwargs):
        return result

    return _search


def test_card_payload_grouped_from_response_tag_info(auth_client, monkeypatch):
    """Given tag_info in the search response, When cards built, Then buckets grouped without DB."""
    fake = _fake_search({
        'results': [{
            'id': '424242',
            'tags': _TAGS_LINE.split(),
            'tag_info': {e['tag']: e['type'] for e in _TAG_INFO},
        }],
        'total': 1,
    })
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    item = resp.json()['results']['rule34']['results'][0]
    tbc = item['tags_by_category']

    assert tbc.get('artist') == ['r34s_artist_a']
    assert tbc.get('character') == ['r34s_char_b']
    assert tbc.get('copyright') == ['r34s_copy_c']
    assert tbc.get('general') == ['r34s_gen_d']
    assert tbc.get('meta') == ['r34s_meta_e']
    assert 'r34s_plain_g' in tbc.get('uncategorized', [])
    assert 'r34s_weird_f' in tbc.get('uncategorized', [])


def test_db_cross_ref_covers_tags_missing_from_tag_info(auth_client, monkeypatch):
    """Given a tag absent from tag_info but known via prefix, When built, Then heuristic still applies."""
    fake = _fake_search({
        'results': [{
            'id': '7',
            'tags': ['artist:r34s_fb_who', 'r34s_fb_plain'],
            'tag_info': {'unrelated': 'artist'},
        }],
        'total': 1,
    })
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    tbc = resp.json()['results']['rule34']['results'][0]['tags_by_category']

    assert tbc.get('artist') == ['artist:r34s_fb_who']
    assert 'r34s_fb_plain' in tbc.get('uncategorized', [])


def test_heuristic_fallback_when_tag_info_absent(auth_client, monkeypatch):
    """Given legacy response without tag_info, When built, Then prefix heuristic (no crash)."""
    fake = _fake_search({
        'results': [{'id': '8', 'tags': ['character:r34s_fb_y', 'series:r34s_fb_z', 'r34s_fb_plain']}],
        'total': 1,
    })
    monkeypatch.setattr(backends, 'search_tags', fake)

    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'test', 'sites': 'r34'})
    assert resp.status_code == 200
    tbc = resp.json()['results']['rule34']['results'][0]['tags_by_category']

    assert tbc.get('character') == ['character:r34s_fb_y']
    assert tbc.get('copyright') == ['series:r34s_fb_z']
    assert 'r34s_fb_plain' in tbc.get('uncategorized', [])


async def test_keyed_first_page_reports_real_total_not_page_size(install_transport):
    """Given creds + page 1, When the JSON endpoint (which has no count) answers,
    Then `total` is the REAL count from the 1-post XML probe, not `limit`.

    The page counter in the search UI reads this number: with `total = len(page)`
    it flipped between the real count and 100/limit depending on which path
    served the request.
    """
    seen_urls = []

    def handler(request):
        u = str(request.url)
        seen_urls.append(u)
        if 'json=1' in u:
            return httpx.Response(200, json=_json_payload())
        return httpx.Response(200, text='<posts count="450"></posts>')

    install_transport(handler)
    out = await ApiRawBackend()._search_rule34('r34s_q', 1, _KEYED)

    assert out['total'] == 450
    assert len(out['results']) == 1
    # The probe is a single-post XML request, issued for page 1 only.
    assert any('&limit=1&' in u and 'json=1' not in u for u in seen_urls), seen_urls


async def test_keyed_later_pages_skip_the_count_probe(install_transport):
    """Given page 3, When searching keyed, Then no count probe is issued."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        return httpx.Response(200, json=_json_payload())

    install_transport(handler)
    await ApiRawBackend()._search_rule34('r34s_q', 3, _KEYED)

    assert not any('&limit=1&' in u for u in seen_urls), seen_urls
