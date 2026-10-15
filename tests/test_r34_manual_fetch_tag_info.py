"""Manual fetch_file response carries r34_tag_info (single + bulk shared builder).

Covers the last-mile gap: fetch_file_tags already fetched authoritative
tag_info (used only for DB writes) but dropped it from the response, so the
legacy manual page grouped R34 tags from a stale DB cat_map only.
- response carries r34_tag_info with the 5-string vocabulary (tag, artist,
  character, copyright, metadata) verbatim from the mocked payload
- unknown type strings pass through in the response; DB rows map them to
  general via _ensure_r34_categories (unknown→general downstream)
- FetchFileResponse schema keeps the new field (no extras dropped)

All HTTP via httpx.MockTransport — no real network, no real keys.
"""

import hashlib
import sqlite3

import httpx
import pytest

from app.config import _DB_PATH
from app.schemas import FetchFileResponse
from app.services.media_fetch import fetch_file_tags

_REAL_ASYNC_CLIENT = httpx.AsyncClient


@pytest.fixture
def install_transport(monkeypatch):
    def _install(handler):
        transport = httpx.MockTransport(handler)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport))
        return transport

    return _install


@pytest.fixture(autouse=True)
def _clean_r34mf_rows():
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34mf_%'")
        conn.commit()
    yield
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'r34mf_%'")
        conn.commit()


def _row(tag):
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute(
            'SELECT category, source FROM tag_category_members WHERE tag_name = ?', [tag]
        ).fetchone()


_TAGS = ['r34mf_tag', 'r34mf_artist', 'r34mf_char', 'r34mf_copy', 'r34mf_meta', 'r34mf_weird']
_INFO = [
    {'tag': 'r34mf_tag', 'type': 'tag', 'count': 300},
    {'tag': 'r34mf_artist', 'type': 'artist', 'count': 12},
    {'tag': 'r34mf_char', 'type': 'character', 'count': 7},
    {'tag': 'r34mf_copy', 'type': 'copyright', 'count': 5},
    {'tag': 'r34mf_meta', 'type': 'metadata', 'count': 3},
    {'tag': 'r34mf_weird', 'type': 'bogus-type', 'count': 1},
]


async def test_fetch_file_response_carries_r34_tag_info(install_transport, tmp_path):
    """Given mocked R34 payload with tag_info, When fetch_file_tags runs, Then response carries it."""
    from app import state as _state

    def handler(request):
        if 'rule34' in request.url.host:
            return httpx.Response(200, json=[{
                'tags': ' '.join(_TAGS),
                'file_url': 'https://example.test/full.jpg',
                'preview_url': 'https://example.test/prev.jpg',
                'tag_info': _INFO,
            }])
        return httpx.Response(200, json=[])

    install_transport(handler)
    target = tmp_path / 'manual_probe.bin'
    target.write_bytes(b'manual-fetch-tag-info-probe')
    rel_path = 'r34mf_probe/manual_probe.bin'
    settings = {'credentials': {'rule34': {'uid': '1', 'key': 'k'}, 'danbooru': {'login': '', 'key': ''}}}
    try:
        out = await fetch_file_tags(rel_path, str(target), settings)
    finally:
        md5 = hashlib.md5(b'manual-fetch-tag-info-probe').hexdigest()
        _state.api_cache.pop(f'{md5}_r34', None)
        _state.api_cache.pop(f'{md5}_dan', None)
        _state.md5_cache.pop(rel_path, None)
    assert out['r34'] == _TAGS
    assert out['r34_tag_info'] == {
        'r34mf_tag': 'tag',
        'r34mf_artist': 'artist',
        'r34mf_char': 'character',
        'r34mf_copy': 'copyright',
        'r34mf_meta': 'metadata',
        'r34mf_weird': 'bogus-type',
    }
    assert set(out['r34_tag_info'].values()) == {'tag', 'artist', 'character', 'copyright', 'metadata', 'bogus-type'}


async def test_fetch_file_schema_keeps_field_and_unknown_maps_to_general(install_transport, tmp_path):
    """Given the fetch response, When validated + stored, Then schema keeps field and weird→general."""
    from app import state as _state

    def handler(request):
        if 'rule34' in request.url.host:
            return httpx.Response(200, json=[{
                'tags': ' '.join(_TAGS),
                'file_url': '',
                'preview_url': '',
                'tag_info': _INFO,
            }])
        return httpx.Response(200, json=[])

    install_transport(handler)
    target = tmp_path / 'manual_schema.bin'
    target.write_bytes(b'manual-fetch-schema-probe')
    rel_path = 'r34mf_probe/manual_schema.bin'
    settings = {'credentials': {'rule34': {'uid': '1', 'key': 'k'}, 'danbooru': {'login': '', 'key': ''}}}
    try:
        out = await fetch_file_tags(rel_path, str(target), settings)
    finally:
        md5 = hashlib.md5(b'manual-fetch-schema-probe').hexdigest()
        _state.api_cache.pop(f'{md5}_r34', None)
        _state.api_cache.pop(f'{md5}_dan', None)
        _state.md5_cache.pop(rel_path, None)
    validated = FetchFileResponse(**out)
    assert validated.r34_tag_info == out['r34_tag_info']
    assert _row('r34mf_weird') == ('general', 'rule34')
    assert _row('r34mf_meta') == ('meta', 'rule34')
    assert _row('r34mf_artist') == ('artist', 'rule34')
