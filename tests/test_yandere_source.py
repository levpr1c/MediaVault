"""yande.re as a real source: parser, async client, error mapping, wiring.

No network, no DNS: every request goes through ``httpx.MockTransport`` and the
SSRF guard is injected as a constant ``True``, so the suite exercises the wire
shape and the error contract without touching the site or a resolver.

Contracts pinned here, i.e. the ones that would rot silently:

* the ``post.json`` shape still parses into models (the parser is the only copy
  of that knowledge — see the docstring in ``backends/yandere/parsers/post.py``);
* a refusal becomes a TYPED failure at the client and an ``{'error': ...}`` field
  at the service — a JS/challenge page must never read as "nothing found";
* pagination walks ``page=`` and reports "maybe more" from a full page, because
  moebooru publishes no count;
* the registry entry really names an importable client, the dispatch sends
  ``sites=yandere`` to it (not to the booru pool), and downloads land in
  ``Downloads/Yandere/``.
"""

from __future__ import annotations

import importlib.util
import json

import httpx
import pytest

import app.services.content_search_search as search_mod
import app.services.content_search_yandere as y_service
from app.services.content_classifier import classify_content, infer_site_from_path
from app.services.content_search_download import _SOURCE_FOLDER
from backends.yandere import (
    YandereBlocked,
    YandereBlockedURL,
    YandereClient,
    YandereNotFound,
    YandereThrottled,
    YandereUnreachable,
)
from backends.yandere.parsers import normalize_rating, parse_posts, post_page_url
from sources import ALLOWED_CAPABILITIES, SourceKind, get

BASE = 'https://yandere.test'

#: Trimmed from a LIVE response (2026-11-08, `GET /post.json?limit=2`): every key
#: this parser reads, with the real types. `rating` is the wire letter.
POST_WIRE = {
    'id': 1272246,
    'tags': 'animal_ears azalea_(hiyono) breasts garter',
    'created_at': 1794084603,
    'source': 'https://i.pximg.net/img-original/img/2026/11/07/09/17/50/151772989_p0.png',
    'score': 0,
    'md5': 'f0ae4d3d1a917bd0b8128fde3381505e',
    'file_ext': 'png',
    'file_url': 'https://files.yande.re/image/f0ae4d3d1a917bd0b8128fde3381505e/yande.re%201272246%20a.png',
    'preview_url': 'https://assets.yande.re/data/preview/f0/ae/f0ae4d3d1a917bd0b8128fde3381505e.jpg',
    'sample_url': 'https://files.yande.re/sample/f0ae4d3d1a917bd0b8128fde3381505e/yande.re%201272246%20sample.jpg',
    'jpeg_url': 'https://files.yande.re/jpeg/f0ae4d3d1a917bd0b8128fde3381505e/yande.re%201272246%20jpeg.jpg',
    'width': 1200,
    'height': 2225,
    'rating': 'q',
    'author': 'KenB',
}


def _make_client(handler, *, url_guard=None) -> YandereClient:
    session = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return YandereClient(
        base_url=BASE,
        session=session,
        url_guard=url_guard or (lambda url: True),
        min_interval=0,
    )


async def _shutdown(client: YandereClient) -> None:
    await client.aclose()
    await client.session.aclose()


def _json_handler(payload, *, status: int = 200, seen: list | None = None):
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request.url)
        return httpx.Response(status, json=payload)

    return handler


# ── parser ────────────────────────────────────────────────────────────────


def test_parse_posts_maps_the_wire_shape():
    """Given: the live post shape. When: parsed. Then: every field survives."""
    (post,) = parse_posts([POST_WIRE])

    assert post.id == 1272246
    assert post.tags == ('animal_ears', 'azalea_(hiyono)', 'breasts', 'garter')
    assert post.width == 1200 and post.height == 2225
    assert post.rating == 'questionable'
    assert post.md5 == 'f0ae4d3d1a917bd0b8128fde3381505e'
    assert post.file_url.endswith('.png')
    assert post.sample_url.startswith('https://files.yande.re/sample/')
    assert post.preview_url.startswith('https://assets.yande.re/data/preview/')
    # `author` is the UPLOADER on moebooru, never the artist.
    assert post.author == 'KenB'


def test_rating_letters_normalize_to_the_project_vocabulary():
    assert normalize_rating('s') == 'safe'
    assert normalize_rating('q') == 'questionable'
    assert normalize_rating('e') == 'explicit'
    # Already-long / unknown values pass through instead of becoming 'unknown'.
    assert normalize_rating('explicit') == 'explicit'
    assert normalize_rating('x') == 'x'
    assert normalize_rating(None) == 'unknown'


def test_parse_posts_tolerates_junk_and_keeps_0_0_dimensions():
    posts = parse_posts([{'id': 0}, {'no_id': True}, 'nope', {'id': '12', 'width': None}])

    assert [post.id for post in posts] == [12]
    # 0/0 is the payload's normal "unknown" pair, the same rule the gallery has.
    assert (posts[0].width, posts[0].height) == (0, 0)
    assert posts[0].tags == ()


def test_parse_posts_returns_empty_for_a_non_list():
    assert parse_posts({'error': 'nope'}) == []
    assert parse_posts(None) == []


def test_post_page_url_is_the_human_page():
    assert post_page_url(1272246) == '/post/show/1272246'


# ── search ────────────────────────────────────────────────────────────────


async def test_search_sends_the_documented_parameters():
    """Given: a search. When: search() runs. Then: tags/limit/page are on the wire."""
    seen: list[httpx.URL] = []
    client = _make_client(_json_handler([POST_WIRE], seen=seen))
    try:
        page = await client.search('thighhighs', page=1, limit=100)
    finally:
        await _shutdown(client)

    assert seen[0].path == '/post.json'
    assert seen[0].params['tags'] == 'thighhighs'
    assert seen[0].params['limit'] == '100'
    assert seen[0].params['page'] == '1'
    assert page.has_more is False  # one post of a requested 100
    assert len(page.results) == 1


async def test_search_has_more_is_derived_from_a_full_page():
    """Given: no count exists. When: a page comes back full/short. Then: has_more."""
    full = [dict(POST_WIRE, id=1000 + i) for i in range(3)]
    client = _make_client(_json_handler(full))
    try:
        page = await client.search('x', page=1, limit=3)
    finally:
        await _shutdown(client)
    assert page.has_more is True

    client = _make_client(_json_handler(full[:2]))
    try:
        page = await client.search('x', page=1, limit=3)
    finally:
        await _shutdown(client)
    assert page.has_more is False


async def test_search_paginates_by_page_number():
    """Given: page=2. When: search() runs. Then: page=2 goes to the site."""
    seen: list[httpx.URL] = []
    client = _make_client(_json_handler([], seen=seen))
    try:
        page = await client.search('thighhighs', page=2)
    finally:
        await _shutdown(client)

    assert seen[0].params['page'] == '2'
    assert page.page == 2
    assert page.has_more is False
    assert page.results == []


async def test_limit_is_clamped_to_the_documented_hard_cap():
    seen: list[httpx.URL] = []
    client = _make_client(_json_handler([], seen=seen))
    try:
        await client.search('x', limit=500)
    finally:
        await _shutdown(client)
    assert seen[0].params['limit'] == '100'


# ── md5 lookup (the `details` capability) ─────────────────────────────────


async def test_get_by_md5_uses_the_md5_tag_and_returns_the_post():
    seen: list[httpx.URL] = []
    client = _make_client(_json_handler([POST_WIRE], seen=seen))
    try:
        post = await client.get_by_md5('F0AE4D3D1A917BD0B8128FDE3381505E')
    finally:
        await _shutdown(client)

    assert seen[0].params['tags'] == 'md5:f0ae4d3d1a917bd0b8128fde3381505e'
    assert post is not None and post.id == 1272246


async def test_get_by_md5_returns_none_when_the_site_has_no_such_file():
    client = _make_client(_json_handler([]))
    try:
        post = await client.get_by_md5('f0ae4d3d1a917bd0b8128fde3381505e')
    finally:
        await _shutdown(client)
    assert post is None


async def test_get_by_md5_never_requests_a_malformed_digest():
    calls: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        calls.append(request.url)
        return httpx.Response(200, json=[])

    client = _make_client(handler)
    try:
        assert await client.get_by_md5('nope') is None
        assert await client.get_by_md5('') is None
        assert await client.get_by_md5('z' * 32) is None
    finally:
        await _shutdown(client)
    assert calls == []


# ── error mapping ─────────────────────────────────────────────────────────


async def test_not_found_maps_to_its_reason():
    client = _make_client(lambda request: httpx.Response(404))
    try:
        with pytest.raises(YandereNotFound) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)
    assert excinfo.value.reason == 'not_found'


async def test_403_maps_to_blocked():
    client = _make_client(lambda request: httpx.Response(403))
    try:
        with pytest.raises(YandereBlocked) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)
    assert excinfo.value.reason == 'blocked'


async def test_throttle_statuses_map_to_throttled():
    for status in (421, 429):
        client = _make_client(lambda request, status=status: httpx.Response(status))
        try:
            with pytest.raises(YandereThrottled) as excinfo:
                await client.search('x')
        finally:
            await _shutdown(client)
        assert excinfo.value.reason == 'throttled'


async def test_server_error_maps_to_unreachable():
    client = _make_client(lambda request: httpx.Response(503))
    try:
        with pytest.raises(YandereUnreachable) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)
    assert excinfo.value.reason == 'unreachable'


async def test_transport_failure_maps_to_unreachable():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError('no route', request=request)

    client = _make_client(handler)
    try:
        with pytest.raises(YandereUnreachable) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)
    assert excinfo.value.reason == 'unreachable'


async def test_an_html_challenge_page_is_blocked_not_empty():
    """Given: a 200 with an HTML body where JSON was promised. Then: blocked.

    This is the JS/Chinese-wall case: the status is fine, so a client that only
    checks `raise_for_status` would decode nothing and report "no results".
    """
    body = '<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>'
    client = _make_client(lambda request: httpx.Response(200, text=body, headers={'content-type': 'text/html'}))
    try:
        with pytest.raises(YandereBlocked) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)
    assert excinfo.value.reason == 'blocked'


async def test_json_content_type_with_a_broken_body_is_blocked():
    client = _make_client(
        lambda request: httpx.Response(200, text='<html>', headers={'content-type': 'application/json'})
    )
    try:
        with pytest.raises(YandereBlocked):
            await client.search('x')
    finally:
        await _shutdown(client)


async def test_the_ssrf_gate_refuses_before_any_request():
    calls: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        calls.append(request.url)
        return httpx.Response(200, json=[])

    client = _make_client(handler, url_guard=lambda url: False)
    try:
        with pytest.raises(YandereBlockedURL) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)
    assert excinfo.value.reason == 'blocked_url'
    assert calls == []


# ── service adapter ───────────────────────────────────────────────────────


async def test_service_maps_a_page_onto_the_shared_result_contract(monkeypatch):
    """Given: a page of posts. When: search_yandere runs. Then: card fields + _source."""
    client = _make_client(_json_handler([POST_WIRE, dict(POST_WIRE, id=1272247)]))
    monkeypatch.setattr(y_service, 'get_yandere_client', lambda settings=None: client)

    payload = await y_service.search_yandere('thighhighs', 1, {})

    assert 'error' not in payload
    assert payload['has_more'] is False
    assert payload['per_page'] == 100
    item = payload['results'][0]
    assert item['id'] == 1272246
    assert item['_source'] == 'yandere'
    assert item['_sourceUrl'] == 'https://yande.re/post/show/1272246'
    assert item['tags'] == ['animal_ears', 'azalea_(hiyono)', 'breasts', 'garter']
    assert (item['width'], item['height']) == (1200, 2225)
    assert item['rating'] == 'questionable'
    assert item['preview_url'].startswith('https://assets.yande.re/')
    assert item['sample_url'] and item['file_url']
    # unix seconds → date string, the type every other source hands the SPA
    assert item['created_at'].startswith('2026-')


async def test_service_reports_a_typed_failure_instead_of_raising(monkeypatch):
    """Given: the site refuses. When: search_yandere runs. Then: an error FIELD."""
    client = _make_client(lambda request: httpx.Response(403))
    monkeypatch.setattr(y_service, 'get_yandere_client', lambda settings=None: client)

    payload = await y_service.search_yandere('x', 1, {})

    assert payload == {'results': [], 'total': 0, 'has_more': False, 'error': 'blocked'}


async def test_service_applies_the_search_ceiling(monkeypatch):
    """The fan-out answers only after every source settled, so the ceiling is set."""
    client = _make_client(_json_handler([]))
    monkeypatch.setattr(y_service, 'get_yandere_client', lambda settings=None: client)

    await y_service.search_yandere('x', 1, {})

    assert client.timeout == y_service.SEARCH_TIMEOUT
    assert client.session.timeout.read == y_service.SEARCH_TIMEOUT


async def test_service_total_counts_what_has_been_seen(monkeypatch):
    """No count exists in the API: page 2 of 100-per-page reports ≥ 100 seen."""
    client = _make_client(_json_handler([dict(POST_WIRE, id=2000 + i) for i in range(100)]))
    monkeypatch.setattr(y_service, 'get_yandere_client', lambda settings=None: client)

    payload = await y_service.search_yandere('x', 2, {})

    assert payload['total'] == 100 + 100
    assert payload['has_more'] is True


# ── dispatch + wiring ─────────────────────────────────────────────────────


async def test_search_content_dispatches_yandere_outside_the_booru_pool(monkeypatch):
    """Given: sites=yandere. When: search_content runs. Then: our client answers."""
    called: list[tuple] = []

    async def fake_search(query, page=1, settings=None):
        called.append((query, page))
        return {
            'results': [{'id': 1, 'tags': ['a'], 'width': 1, 'height': 1}],
            'total': 1,
            'has_more': False,
        }

    monkeypatch.setattr(search_mod, 'search_yandere', fake_search)

    response = await search_mod.search_content('thighhighs', 1, 'yandere', False, None)
    data = json.loads(response.body)
    assert called == [('thighhighs', 1)]
    assert data['results']['yandere']['results'][0]['id'] == 1
    assert data['total'] == 1


def test_registry_entry_is_a_gallery_source_with_a_resolvable_client():
    source = get('yandere')

    assert source is not None
    assert source.kind == SourceKind.GALLERY
    assert source.label == 'Yande.re'
    assert source.capabilities <= ALLOWED_CAPABILITIES
    assert source.capabilities == frozenset({'search', 'details', 'download'})
    assert source.client == 'backends.yandere.factory'
    assert importlib.util.find_spec(source.client) is not None


def test_download_folder_and_classifier_agree_about_yandere():
    assert _SOURCE_FOLDER['yandere'] == 'Yandere'
    assert infer_site_from_path('Downloads/Yandere/123.jpg') == 'yandere'
    assert infer_site_from_path('Downloads/yandere/123.jpg') == 'yandere'
    # A booru, not a real-photo site: same class rule as rule34/danbooru.
    assert classify_content('yandere', 'explicit', []) == 'hentai'
    assert classify_content('yandere', 'safe', []) == 'hentai'
