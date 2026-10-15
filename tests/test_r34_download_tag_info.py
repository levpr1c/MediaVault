"""Rule34 content-search download categorization (tag_info JSON path).

Covers the download/index gap (tagfetch got tag_info, downloads never did):
- keyed by-id lookup appends id + fields=tag_info and returns parsed tag_info
- download helper stores categorized tags from a mocked tag_info payload
- md5 fallback when post_id is absent (existing _fetch_rule34 path)
- heuristic fallback when creds/tag_info are missing (never regresses)
- lightbox-read path (GET /api/categories cat_map) groups a categorized file
"""

import sqlite3

import httpx
import pytest

from app.config import _DB_PATH
from app.services.cache import invalidate_tag_read_caches
from app.services.content_search_download import _ensure_r34_download_categories
from backends.api_raw import ApiRawBackend

_REAL_ASYNC_CLIENT = httpx.AsyncClient


@pytest.fixture
def install_transport(monkeypatch):
    def _install(handler):
        transport = httpx.MockTransport(handler)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport))
        return transport

    return _install


@pytest.fixture(autouse=True)
def _clean_r34dl_rows():
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34dl_%'")
        conn.commit()
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34dl_%'")
        conn.commit()


def _row(tag):
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute(
            'SELECT category, source FROM tag_category_members WHERE tag_name = ?', [tag]
        ).fetchone()


def _creds():
    return {'credentials': {'rule34': {'uid': '1', 'key': 'k'}}}


async def test_fetch_rule34_by_id_appends_id_and_fields(install_transport):
    """Given keyed by-id fetch, When mocked post has tag_info, Then URL has id + fields."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        payload = [
            {
                'tags': 'r34dl_byid_a r34dl_byid_b',
                'file_url': 'https://example.test/full.jpg',
                'preview_url': 'https://example.test/prev.jpg',
                'tag_info': [
                    {'tag': 'r34dl_byid_a', 'type': 'artist', 'count': 5},
                    {'tag': 'r34dl_byid_b', 'type': 'tag', 'count': 9},
                ],
            }
        ]
        return httpx.Response(200, json=payload)

    install_transport(handler)
    out = await ApiRawBackend()._fetch_rule34_by_id('424242', '1', 'k')
    assert out['tags'] == ['r34dl_byid_a', 'r34dl_byid_b']
    assert out['tag_info'] == {'r34dl_byid_a': 'artist', 'r34dl_byid_b': 'tag'}
    assert any('id=424242' in u and 'fields=tag_info' in u for u in seen_urls), seen_urls


async def test_fetch_rule34_by_id_rejects_without_creds_or_id():
    """Given no creds or non-numeric id, When fetched, Then empty result (no network)."""
    assert await ApiRawBackend()._fetch_rule34_by_id('1', '', '') == {
        'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}}
    assert await ApiRawBackend()._fetch_rule34_by_id('abc', '1', 'k') == {
        'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}}
    assert await ApiRawBackend()._fetch_rule34_by_id('', '1', 'k') == {
        'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}}


async def test_download_categorizes_from_tag_info(install_transport):
    """Given mocked tag_info for post id, When download helper runs, Then rows categorized."""
    tags = ['r34dl_tag', 'r34dl_artist', 'r34dl_char', 'r34dl_copy', 'r34dl_meta', 'r34dl_weird']
    info = [
        {'tag': 'r34dl_tag', 'type': 'tag', 'count': 1},
        {'tag': 'r34dl_artist', 'type': 'artist', 'count': 1},
        {'tag': 'r34dl_char', 'type': 'character', 'count': 1},
        {'tag': 'r34dl_copy', 'type': 'copyright', 'count': 1},
        {'tag': 'r34dl_meta', 'type': 'metadata', 'count': 1},
        {'tag': 'r34dl_weird', 'type': 'bogus-type', 'count': 1},
    ]

    def handler(request):
        assert 'id=777' in str(request.url)
        return httpx.Response(200, json=[{'tags': ' '.join(tags), 'file_url': '', 'preview_url': '', 'tag_info': info}])

    install_transport(handler)
    await _ensure_r34_download_categories(source='r34', tags=','.join(tags), post_id='777', settings=_creds())
    assert _row('r34dl_tag') == ('general', 'rule34')
    assert _row('r34dl_artist') == ('artist', 'rule34')
    assert _row('r34dl_char') == ('character', 'rule34')
    assert _row('r34dl_copy') == ('copyright', 'rule34')
    assert _row('r34dl_meta') == ('meta', 'rule34')
    assert _row('r34dl_weird') == ('general', 'rule34')


async def test_download_md5_fallback_without_post_id(install_transport, tmp_path):
    """Given no post id but a downloaded file, When helper runs, Then md5 lookup categorizes."""
    target = tmp_path / 'r34dl_pic.jpg'
    target.write_bytes(b'r34dl-bytes')

    def handler(request):
        assert 'tags=md5:' in str(request.url)
        assert 'fields=tag_info' in str(request.url)
        return httpx.Response(200, json=[{
            'tags': 'r34dl_md5a r34dl_md5b', 'file_url': '', 'preview_url': '',
            'tag_info': [
                {'tag': 'r34dl_md5a', 'type': 'character', 'count': 2},
                {'tag': 'r34dl_md5b', 'type': 'tag', 'count': 3},
            ],
        }])

    install_transport(handler)
    await _ensure_r34_download_categories(
        source='rule34', tags='r34dl_md5a,r34dl_md5b', settings=_creds(), target_path=str(target))
    assert _row('r34dl_md5a') == ('character', 'rule34')
    assert _row('r34dl_md5b') == ('general', 'rule34')


async def test_download_heuristic_fallback_without_creds():
    """Given no creds, When helper runs, Then heuristic path (no network, general rows)."""
    await _ensure_r34_download_categories(source='r34', tags='r34dl_nocreds', settings={})
    assert _row('r34dl_nocreds') == ('general', 'rule34')


async def test_download_heuristic_fallback_on_empty_tag_info(install_transport):
    """Given legacy payload without tag_info, When helper runs, Then heuristic fallback."""
    def handler(request):
        return httpx.Response(200, json=[{'tags': 'r34dl_leg', 'file_url': '', 'preview_url': ''}])

    install_transport(handler)
    await _ensure_r34_download_categories(
        source='r34', tags='r34dl_leg', post_id='888', settings=_creds())
    assert _row('r34dl_leg') == ('general', 'rule34')


async def test_download_ignores_non_r34_source(install_transport):
    """Given danbooru source, When helper runs, Then no rows written (Danbooru path untouched)."""
    def handler(request):  # pragma: no cover - must never be called
        raise AssertionError('no network expected for non-R34 source')

    install_transport(handler)
    await _ensure_r34_download_categories(source='dan', tags='r34dl_other', post_id='1', settings=_creds())
    assert _row('r34dl_other') is None


async def test_lightbox_read_groups_categorized_file(install_transport, auth_client):
    """Given categorized download rows, When GET /api/categories, Then cat_map groups them."""
    def handler(request):
        return httpx.Response(200, json=[{
            'tags': 'r34dl_lb_a r34dl_lb_c', 'file_url': '', 'preview_url': '',
            'tag_info': [
                {'tag': 'r34dl_lb_a', 'type': 'artist', 'count': 1},
                {'tag': 'r34dl_lb_c', 'type': 'copyright', 'count': 1},
            ],
        }])

    install_transport(handler)
    await _ensure_r34_download_categories(
        source='r34', tags='r34dl_lb_a,r34dl_lb_c', post_id='999', settings=_creds())
    invalidate_tag_read_caches(reason='test-r34dl')
    payload = auth_client.get('/api/categories').json()
    assert payload['cat_map']['r34dl_lb_a'] == 'artist'
    assert payload['cat_map']['r34dl_lb_c'] == 'copyright'
    assert 'r34dl_lb_a' in payload['members']['artist']
    assert 'r34dl_lb_c' in payload['members']['copyright']
    invalidate_tag_read_caches(reason='test-r34dl-cleanup')
