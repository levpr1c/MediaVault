"""Rule34 tag_info categories (tagfetch JSON path).

Covers:
- parsing of verbatim-shape tag_info ([{'tag':.., 'type':.., 'count':..}])
- 5-string mapping + unknown-type fallback to general
- merge semantics (absent tags keep rows; present tags update)
- end-to-end _fetch_rule34 with httpx.MockTransport (no real network)
"""

import sqlite3
import time

import httpx
import pytest
from sqlalchemy import text

from app.config import _DB_PATH
from app.database import _R34_TAG_INFO_MAP, _ensure_r34_categories, _normalize_r34_tag_info, get_async_session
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
def _clean_r34ti_rows():
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34ti_%'")
        conn.commit()
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34ti_%'")
        conn.commit()


def _row(tag):
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute(
            'SELECT category, source FROM tag_category_members WHERE tag_name = ?', [tag]
        ).fetchone()


def test_parse_verbatim_tag_info_shape():
    """Given verbatim wire sample, When parsed, Then {tag: type-string} dict."""
    sample = [
        {'tag': 'r34ti_parse_a', 'type': 'artist', 'count': 12},
        {'tag': 'r34ti_parse_b', 'type': 'tag', 'count': 300},
        {'tag': 'r34ti_parse_c', 'type': 'copyright', 'count': 7},
    ]
    parsed = ApiRawBackend._parse_r34_tag_info(sample)
    assert parsed == {'r34ti_parse_a': 'artist', 'r34ti_parse_b': 'tag', 'r34ti_parse_c': 'copyright'}
    assert _normalize_r34_tag_info(sample) == parsed
    assert _normalize_r34_tag_info(parsed) == parsed
    assert _normalize_r34_tag_info(None) == {}
    assert _normalize_r34_tag_info([]) == {}
    assert ApiRawBackend._parse_r34_tag_info('not-a-list') == {}
    assert ApiRawBackend._parse_r34_tag_info([{'tag': 'x'}, {'type': 'artist'}, 'junk', 42]) == {}


def test_tag_info_mapping_table():
    """Given wire vocabulary, When mapped, Then MediaVault categories."""
    assert _R34_TAG_INFO_MAP == {
        'tag': 'general',
        'artist': 'artist',
        'character': 'character',
        'copyright': 'copyright',
        'metadata': 'meta',
    }


async def test_ensure_r34_categories_uses_authoritative_types():
    """Given 5 types + unknown, When ensured, Then mapped rows with source rule34."""
    tags = ['r34ti_map_tag', 'r34ti_map_artist', 'r34ti_map_char', 'r34ti_map_copy', 'r34ti_map_meta', 'r34ti_map_weird']
    info = {
        'r34ti_map_tag': 'tag',
        'r34ti_map_artist': 'artist',
        'r34ti_map_char': 'character',
        'r34ti_map_copy': 'copyright',
        'r34ti_map_meta': 'metadata',
        'r34ti_map_weird': 'bogus-type',
    }
    await _ensure_r34_categories(tags, info)
    assert _row('r34ti_map_tag') == ('general', 'rule34')
    assert _row('r34ti_map_artist') == ('artist', 'rule34')
    assert _row('r34ti_map_char') == ('character', 'rule34')
    assert _row('r34ti_map_copy') == ('copyright', 'rule34')
    assert _row('r34ti_map_meta') == ('meta', 'rule34')
    assert _row('r34ti_map_weird') == ('general', 'rule34')


async def test_ensure_r34_categories_heuristic_fallback_without_tag_info():
    """Given no tag_info, When ensured, Then heuristic path (prefix or general)."""
    await _ensure_r34_categories(['r34ti_fb_plain'])
    assert _row('r34ti_fb_plain') == ('general', 'rule34')
    await _ensure_r34_categories(['artist:r34ti_fb_who'], {'unrelated': 'artist'})
    assert _row('artist:r34ti_fb_who') == ('artist', 'rule34')


async def test_ensure_r34_categories_merge_semantics():
    """Given pre-existing rows, When fetch has subset, Then absent kept, present updated."""
    async with get_async_session() as session:
        await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES ('artist', '#ff4444')"))
        await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES ('general', '#cccccc')"))
        await session.execute(
            text(
                'INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id) '
                "VALUES ('r34ti_keep_old', 'artist', 'danbooru', :ts, '')"
            ),
            {'ts': int(time.time())},
        )
        await session.execute(
            text(
                'INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id) '
                "VALUES ('r34ti_upd', 'general', 'danbooru', :ts, '')"
            ),
            {'ts': int(time.time())},
        )
        await session.commit()
    await _ensure_r34_categories(['r34ti_upd', 'r34ti_new'], {'r34ti_upd': 'character', 'r34ti_new': 'copyright'})
    assert _row('r34ti_keep_old') == ('artist', 'danbooru')
    assert _row('r34ti_upd') == ('character', 'rule34')
    assert _row('r34ti_new') == ('copyright', 'rule34')


async def test_fetch_rule34_appends_fields_and_returns_tag_info(install_transport):
    """Given keyed fetch, When mocked post has tag_info, Then URL has fields + types returned."""
    seen_urls = []

    def handler(request):
        seen_urls.append(str(request.url))
        assert 'api.rule34.xxx' in request.url.host
        payload = [
            {
                'tags': 'r34ti_e2e_a r34ti_e2e_b',
                'file_url': 'https://example.test/full.jpg',
                'preview_url': 'https://example.test/prev.jpg',
                'tag_info': [
                    {'tag': 'r34ti_e2e_a', 'type': 'artist', 'count': 5},
                    {'tag': 'r34ti_e2e_b', 'type': 'tag', 'count': 9},
                ],
            }
        ]
        return httpx.Response(200, json=payload)

    install_transport(handler)
    out = await ApiRawBackend()._fetch_rule34('deadbeef', '123', 'abc')
    assert out['tags'] == ['r34ti_e2e_a', 'r34ti_e2e_b']
    assert out['tag_info'] == {'r34ti_e2e_a': 'artist', 'r34ti_e2e_b': 'tag'}
    assert out['file_url'] == 'https://example.test/full.jpg'
    assert any('fields=tag_info' in u for u in seen_urls), f'fields=tag_info missing: {seen_urls}'


async def test_fetch_rule34_missing_tag_info_field_returns_empty(install_transport):
    """Given legacy payload without tag_info, When fetched, Then tag_info is {}."""

    def handler(request):
        return httpx.Response(200, json=[{'tags': 'r34ti_leg_a', 'file_url': '', 'preview_url': ''}])

    install_transport(handler)
    out = await ApiRawBackend()._fetch_rule34('deadbeef', '123', 'abc')
    assert out['tags'] == ['r34ti_leg_a']
    assert out['tag_info'] == {}


async def test_fetch_rule34_missing_creds_returns_empty_tag_info():
    """Given no creds, When fetched, Then empty tags + empty tag_info (no network)."""
    out = await ApiRawBackend()._fetch_rule34('deadbeef', '', '')
    assert out == {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}}
