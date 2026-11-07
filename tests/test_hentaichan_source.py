"""HentaiChan as a real source: parsers, async client, service fallback, registry.

No network, no DNS: every request goes through ``httpx.MockTransport`` and the
SSRF guard is injected as a constant ``True``, so the suite exercises the HTML
and the error contract without touching the site or a resolver.

The three contracts pinned here are the ones that would rot silently:

* the site's search card and reader markup still produce models (selectors are
  the only copy of that knowledge);
* an unreachable site is a TYPED failure at the client and a ``{'error': ...}``
  field at the service — never an escaping exception;
* the registry entry really names an importable client and claims only the
  capabilities the module implements.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import httpx
import pytest

import app.services.content_search_hentaichan as hc_service
import app.services.content_search_search as search_mod
from app.services.content_search_gallery import fetch_hentaichan_gallery
from backends.hentaichan import (
    HentaiChanBlocked,
    HentaiChanClient,
    HentaiChanUnreachable,
)
from sources import ALLOWED_CAPABILITIES, SourceKind, get

BASE = 'https://hentaichan.test'
_MANGA_URL = f'{BASE}/manga/55554-devochka.html'

SEARCH_HTML = """
<html><body>
<div id="pagination"><b>2 Результата</b></div>
<div class="content_row">
  <div class="manga_row1"><h2><a href="/manga/55554-devochka.html">Девчонка</a></h2></div>
  <div class="manga_images"><img src="https://mimg4.imgschan.xyz/th_001.jpg"></div>
  <div class="manga_row2">
    <div class="item">Автор:</div><div class="item2"><a href="/author">Имя автора</a></div>
    <div class="row3_right"><span class="english"><a href="/tr">Переводчик</a></span></div>
  </div>
  <div class="manga_row3">
    <div class="item">Тэги:</div>
    <div class="genre"><a href="/t1">тег1</a><a href="/t2">тег2</a></div>
  </div>
  <div class="manga_row4"><div class="row4_left">1 загрузка, 2 плюсика, 49 страниц</div></div>
  <div class="tags"><div id="news-id-1">Описание манги</div></div>
</div>
</body></html>
"""

MANGA_HTML = """
<html><body><img id="cover" src="https://mimg4.imgschan.xyz/cover.jpg"></body></html>
"""

READER_HTML = """
<html><body><script>
var data = {"meta": {"title": "x"}, "thumbs": ["t1.jpg"],
            "fullimg": ["https://mimg4.imgschan.xyz/001.jpg", "https://mimg4.imgschan.xyz/002.jpg"]};
createGallery(data);
</script></body></html>
"""

#: Same reader, but the JSON has a trailing comma and the regex fallback must take over.
READER_BROKEN_JSON = """
<html><body><script>
var data = {"fullimg": ["https://mimg4.imgschan.xyz/1.jpg",]}; createGallery(data);
</script></body></html>
"""


def _make_client(handler, *, url_guard=None) -> HentaiChanClient:
    session = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return HentaiChanClient(
        base_url=BASE,
        session=session,
        url_guard=url_guard or (lambda url: True),
        min_interval=0,
    )


async def _shutdown(client: HentaiChanClient) -> None:
    await client.aclose()
    await client.session.aclose()


def _site_handler(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    if path.startswith('/manga/'):
        return httpx.Response(200, text=MANGA_HTML)
    if path.startswith('/online/'):
        return httpx.Response(200, text=READER_HTML)
    return httpx.Response(200, text=SEARCH_HTML)


# ── search ────────────────────────────────────────────────────────────────


async def test_search_parses_cards_into_models():
    """Given: a search listing. When: search(). Then: card fields become models."""
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(200, text=SEARCH_HTML)

    client = _make_client(handler)
    try:
        page = await client.search('devochka')
    finally:
        await _shutdown(client)

    assert seen and seen[0].params['do'] == 'search'
    assert seen[0].params['subaction'] == 'search'
    assert seen[0].params['story'] == 'devochka'
    assert 'search_start' not in seen[0].params

    assert page.total == 2
    assert page.current_page == 1
    assert page.total_pages == 1
    assert page.query == 'devochka'

    assert len(page.results) == 1
    card = page.results[0]
    assert card.id == '55554'
    assert card.title == 'Девчонка'
    assert card.url == _MANGA_URL
    assert card.thumbnail == 'https://mimg4.imgschan.xyz/th_001.jpg'
    assert card.chapters_count == 49
    assert card.author == 'Имя автора'
    assert card.translator == 'Переводчик'
    assert card.tags == ['тег1', 'тег2']
    assert card.description == 'Описание манги'


async def test_search_page_two_sends_a_raw_offset():
    """Given: page=2. When: search(). Then: the site's offset param is 40."""
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(200, text=SEARCH_HTML)

    client = _make_client(handler)
    try:
        await client.search('devochka', page=2)
    finally:
        await _shutdown(client)

    assert seen[0].params['search_start'] == '40'


# ── reader pages ──────────────────────────────────────────────────────────


async def test_pages_parse_the_reader_json():
    """Given: var data={fullimg:[...]};createGallery(data). When: get_pages(). Then: models."""
    seen: list[httpx.URL] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        return httpx.Response(200, text=READER_HTML)

    client = _make_client(handler)
    try:
        pages = await client.get_pages(_MANGA_URL)
    finally:
        await _shutdown(client)

    assert seen[0].path == '/online/55554-devochka.html'
    assert pages is not None
    assert [(p.page_number, p.image_url) for p in pages] == [
        (1, 'https://mimg4.imgschan.xyz/001.jpg'),
        (2, 'https://mimg4.imgschan.xyz/002.jpg'),
    ]


async def test_pages_fall_back_to_the_regex_on_broken_json():
    """Given: a trailing comma in the JSON. When: get_pages(). Then: regex wins."""
    client = _make_client(lambda request: httpx.Response(200, text=READER_BROKEN_JSON))
    try:
        pages = await client.get_pages(_MANGA_URL)
    finally:
        await _shutdown(client)

    assert pages is not None
    assert [p.image_url for p in pages] == ['https://mimg4.imgschan.xyz/1.jpg']


# ── details ───────────────────────────────────────────────────────────────


async def test_details_resolve_through_the_search_card_and_keep_the_cover():
    """Given: a manga URL. When: get_details(). Then: card metadata + img#cover."""
    client = _make_client(_site_handler)
    try:
        details = await client.get_details(_MANGA_URL)
    finally:
        await _shutdown(client)

    assert details is not None
    assert details.id == '55554'
    assert details.title == 'Девчонка'
    assert details.url == _MANGA_URL
    assert details.cover_url == 'https://mimg4.imgschan.xyz/cover.jpg'
    assert details.pages_count == 49
    assert details.tags == ['тег1', 'тег2']


# ── failures are typed ────────────────────────────────────────────────────


async def test_unreachable_site_raises_a_typed_error():
    """Given: no route to the site. When: search(). Then: HentaiChanUnreachable."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError('no route', request=request)

    client = _make_client(handler)
    try:
        with pytest.raises(HentaiChanUnreachable) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)

    assert excinfo.value.reason == 'unreachable'


async def test_unreachable_site_is_reported_not_raised_at_the_service(monkeypatch):
    """Given: no route to the site. When: search_hentaichan. Then: an error FIELD."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError('no route', request=request)

    client = _make_client(handler)
    monkeypatch.setattr(hc_service, 'get_hentaichan_client', lambda settings=None: client)

    result = await hc_service.search_hentaichan('x', 1, {})

    assert result == {'results': [], 'total': 0, 'error': 'unreachable'}
    await client.session.aclose()


async def test_search_path_narrows_the_http_timeout(monkeypatch):
    """Given: a search. When: search_hentaichan runs. Then: the search ceiling.

    The content search waits for EVERY source before answering, so a dead site
    used to hold the whole page for the 30 s transport default (measured live:
    30.3 s for `sites=hentaichan`). The gallery/reader path keeps the long
    ceiling and builds its own client, so this narrowing is scoped to the search.
    """
    client = _make_client(_site_handler)
    monkeypatch.setattr(hc_service, 'get_hentaichan_client', lambda settings=None: client)

    try:
        await hc_service.search_hentaichan('x', 1, {})
        assert client.session.timeout.read == hc_service.SEARCH_TIMEOUT
        assert hc_service.SEARCH_TIMEOUT < 30  # still well under the old default
    finally:
        await client.session.aclose()


async def test_blocked_url_never_reaches_the_network():
    """Given: an SSRF refusal. When: search(). Then: typed block, zero requests."""
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        calls.append(request)
        return httpx.Response(200, text=SEARCH_HTML)

    client = _make_client(handler, url_guard=lambda url: False)
    try:
        with pytest.raises(HentaiChanBlocked) as excinfo:
            await client.search('x')
    finally:
        await _shutdown(client)

    assert excinfo.value.reason == 'blocked_url'
    assert calls == []


# ── per-page download ─────────────────────────────────────────────────────


async def test_download_page_sends_the_referer_the_cdn_requires():
    """Given: a reader page URL. When: download_page(). Then: bytes + Referer."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b'\x89PNG\r\n')

    client = _make_client(handler)
    try:
        data = await client.download_page('https://mimg4.imgschan.xyz/001.jpg')
    finally:
        await _shutdown(client)

    assert data == b'\x89PNG\r\n'
    assert seen[0].headers['referer'] == f'{BASE}/'


# ── gallery contract ──────────────────────────────────────────────────────


async def test_gallery_returns_the_unified_page_shape(monkeypatch):
    """Given: a manga URL. When: fetch_hentaichan_gallery(). Then: pages + meta."""
    client = _make_client(_site_handler)
    monkeypatch.setattr('backends.hentaichan.get_hentaichan_client', lambda settings=None: client)

    try:
        payload = await fetch_hentaichan_gallery(_MANGA_URL)
    finally:
        await client.session.aclose()

    assert payload['id'] == '55554'
    assert payload['total'] == 2
    assert payload['total_pages'] == 2
    assert len(payload['pages']) == 2
    assert payload['pages'][0]['page_number'] == 1
    assert payload['pages'][0]['file_url'] == 'https://mimg4.imgschan.xyz/001.jpg'
    assert payload['meta']['type'] == 'hentaichan'
    assert payload['meta']['source_url'] == _MANGA_URL
    assert payload['need_proxy'] is False


# ── wiring ────────────────────────────────────────────────────────────────


def test_gallery_endpoint_exists_and_rejects_a_missing_target(auth_client):
    """The route is mounted behind the same `search` permission as its siblings."""
    response = auth_client.get('/api/content-mgmt/search/hentaichan-gallery')

    assert response.status_code == 400
    assert response.json() == {'error': 'missing url'}


async def test_content_search_dispatches_hentaichan_outside_the_booru_pool(monkeypatch):
    """Given: sites=hentaichan. When: search_content. Then: our client answers."""
    async def fake_search(query, page, settings):
        return {'results': [{'id': '55554', 'title': 'Девчонка'}], 'total': 1}

    monkeypatch.setattr(search_mod, 'search_hentaichan', fake_search)

    response = await search_mod.search_content('devochka', 1, 'hentaichan', False, None)
    payload = json.loads(response.body)

    assert payload['results']['hentaichan']['total'] == 1
    assert payload['total'] == 1


# ── registry ──────────────────────────────────────────────────────────────


def test_registry_names_an_importable_client_and_honest_capabilities():
    """Given: the frozen registry. When: read. Then: client resolves, caps are real."""
    source = get('hentaichan')

    assert source is not None
    assert source.kind == SourceKind.COMICS
    assert source.client == 'backends.hentaichan.factory'
    assert importlib.util.find_spec(source.client) is not None
    assert source.capabilities == frozenset({'search', 'details', 'pages', 'download'})
    assert source.capabilities <= ALLOWED_CAPABILITIES


def test_client_package_has_no_plugin_layer_and_no_sync_httpx_client():
    """The old module was a plugin that registered routes; the rewrite is a library."""
    package = Path(__file__).resolve().parents[1] / 'src' / 'backends' / 'hentaichan'

    files = sorted(package.rglob('*.py'))
    assert files, 'hentaichan package is missing'

    for path in files:
        source = path.read_text(encoding='utf-8')
        assert 'import plugins' not in source and 'from plugins' not in source, (
            f'{path.name} still references the plugin layer'
        )
        assert 'httpx.Client(' not in source, f'{path.name} builds a synchronous client'
