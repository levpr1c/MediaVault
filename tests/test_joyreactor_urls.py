"""Unit tests for JoyReactor URL construction (search video slots).

Covers build_video_url / build_video_poster_url / build_full_url /
build_preview_url patterns, EXT_MAP video formats, and the
_parse_search_post_node video-slot fix: search file_previews must use
/pics/post/webm/, not the broken /pics/post/full/ pattern.

Also covers log_jr_error (exception type + repr + __cause__ chain) and
the login() error path that previously logged an empty "Login HTTP error: ".

Wave G: non-exception log enrichment — login() with empty/non-empty
`errors`, the _raw_query auth-error warning with an empty message, and
the "No video URL found" warnings (video_lookup miss vs. empty video_url).

No network access: _parse_search_post_node is a pure sync parser; the
GraphQL client is constructed with credentials only (no requests made);
_parse_post_node_full is driven with mocked _get_webm/_get_image_content_urls.
"""

import base64
import logging

import httpx
import pytest

from app.helpers import _set_log_level
from backends.joyreactor.client import GraphQLClient
from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
from backends.joyreactor.parsers.image_url import (
    EXT_MAP,
    build_full_url,
    build_preview_url,
    build_video_poster_url,
    build_video_url,
)


def _relay_id(type_name: str, num: int) -> str:
    return base64.b64encode(f'{type_name}:{num}'.encode()).decode()


def _make_node(post_num: int, attributes: list[dict]) -> dict:
    return {
        'id': _relay_id('Post', post_num),
        'text': 'test post',
        'rating': 1,
        'createdAt': None,
        'nsfw': False,
        'user': {'id': _relay_id('User', 7), 'username': 'testuser'},
        'postTags': [],
        'attributes': attributes,
    }


def _make_video_attr(attr_num: int, img_type: str = 'webm') -> dict:
    return {
        'id': _relay_id('PostAttributePicture', attr_num),
        'image': {
            'id': _relay_id('Image', attr_num),
            'width': 640,
            'height': 360,
            'type': img_type,
        },
    }


def _make_image_attr(attr_num: int, img_type: str = 'jpeg') -> dict:
    return {
        'id': _relay_id('PostAttributePicture', attr_num),
        'image': {
            'id': _relay_id('Image', attr_num),
            'width': 10,
            'height': 20,
            'type': img_type,
        },
    }


# ─── URL builders ────────────────────────────────────────────────────────


def test_build_video_url_webm_pattern():
    url = build_video_url(505, 'testuser')
    assert url == 'https://img10.joyreactor.cc/pics/post/webm/testuser-505.webm'


def test_build_video_url_empty_slug_backward_compatible():
    url = build_video_url(505, '')
    assert url == 'https://img10.joyreactor.cc/pics/post/webm/-505.webm'


def test_build_video_url_mp4_fmt():
    url = build_video_url(606, 'testuser', 'mp4')
    assert url == 'https://img10.joyreactor.cc/pics/post/webm/testuser-606.mp4'


def test_build_video_poster_url_pattern():
    url = build_video_poster_url(505, 'testuser')
    assert url == 'https://img10.joyreactor.cc/pics/post/static/testuser-505.jpeg'


def test_build_full_url_pattern():
    url = build_full_url(505, 'jpeg', 'testuser')
    assert url == 'https://img10.joyreactor.cc/pics/post/full/testuser-505.jpg'


def test_build_preview_url_pattern():
    url = build_preview_url(505, 'jpeg', 'testuser')
    assert url == 'https://img10.joyreactor.cc/pics/post/testuser-505.jpg'


def test_ext_map_has_video_formats():
    assert EXT_MAP['webm'] == 'webm'
    assert EXT_MAP['mp4'] == 'mp4'


# ─── _parse_search_post_node: video slot URL ─────────────────────────────


def test_search_video_slot_uses_webm_path():
    client = GraphQLClient(username='u', password='p')
    post = client._parse_search_post_node(_make_node(42, [_make_video_attr(505)]))
    assert post is not None
    assert len(post.file_previews) == 1
    slot = post.file_previews[0]
    assert slot['type'] == 'video'
    assert '/pics/post/webm/' in slot['url']
    assert slot['url'] == 'https://img10.joyreactor.cc/pics/post/webm/testuser-505.webm'
    assert '/pics/post/full/' not in slot['url']
    assert slot['preview_url'] == ('https://img10.joyreactor.cc/pics/post/static/testuser-505.jpeg')


def test_search_mp4_slot_uses_webm_path():
    client = GraphQLClient(username='u', password='p')
    post = client._parse_search_post_node(_make_node(42, [_make_video_attr(606, 'mp4')]))
    assert post is not None
    slot = post.file_previews[0]
    assert '/pics/post/webm/' in slot['url']
    assert slot['url'].endswith('testuser-606.webm')


def test_search_image_slot_keeps_full_path():
    client = GraphQLClient(username='u', password='p')
    post = client._parse_search_post_node(_make_node(43, [_make_image_attr(707)]))
    assert post is not None
    slot = post.file_previews[0]
    assert slot['type'] == 'image'
    assert slot['url'] == 'https://img10.joyreactor.cc/pics/post/full/testuser-707.jpg'
    assert slot['preview_url'] == 'https://img10.joyreactor.cc/pics/post/testuser-707.jpg'


def test_search_mixed_post_video_slot_uses_webm_path():
    client = GraphQLClient(username='u', password='p')
    post = client._parse_search_post_node(
        _make_node(
            44,
            [_make_image_attr(707), _make_video_attr(505)],
        )
    )
    assert post is not None
    video_slot = next(s for s in post.file_previews if s['type'] == 'video')
    image_slot = next(s for s in post.file_previews if s['type'] == 'image')
    assert '/pics/post/webm/' in video_slot['url']
    assert '/pics/post/full/' in image_slot['url']


def test_search_video_slot_debug_logged_with_attr_num(caplog):
    _set_log_level('debug')
    caplog.set_level(logging.DEBUG, logger='mediavault')
    try:
        client = GraphQLClient(username='u', password='p')
        client._parse_search_post_node(_make_node(42, [_make_video_attr(505)]))
        messages = [r.getMessage() for r in caplog.records]
        assert any('505' in m and 'file_url' in m for m in messages)
    finally:
        _set_log_level('info')


# ─── log_jr_error ────────────────────────────────────────────────────────


def test_log_jr_error_logs_type_repr_and_cause(caplog):
    caplog.set_level(logging.ERROR, logger='mediavault')
    client = GraphQLClient(username='u', password='p')
    try:
        try:
            raise ValueError('inner boom')
        except ValueError as inner:
            raise httpx.HTTPError('outer fail') from inner
    except httpx.HTTPError as exc:
        client.log_jr_error('login', exc)
    messages = [r.getMessage() for r in caplog.records]
    assert any('login' in m and 'HTTPError' in m and 'outer fail' in m for m in messages)
    assert any('ValueError' in m and 'inner boom' in m for m in messages)


def test_log_jr_error_without_cause(caplog):
    caplog.set_level(logging.ERROR, logger='mediavault')
    client = GraphQLClient(username='u', password='p')
    client.log_jr_error('_ensure_auth', httpx.HTTPError('plain fail'))
    messages = [r.getMessage() for r in caplog.records]
    assert any('_ensure_auth' in m and 'HTTPError' in m and 'plain fail' in m for m in messages)


async def test_login_error_logs_exception_type(monkeypatch, caplog):
    client = GraphQLClient(username='user', password='pass')

    async def _boom(query, variables, _no_retry=False):
        raise httpx.HTTPError('connection reset')

    monkeypatch.setattr(client, '_raw_query', _boom)
    caplog.set_level(logging.ERROR, logger='mediavault')
    result = await client.login()
    assert result is False
    messages = [r.getMessage() for r in caplog.records]
    assert any('login' in m and 'HTTPError' in m and 'connection reset' in m for m in messages)


async def test_ensure_auth_unexpected_status_logs_error(monkeypatch, caplog):
    client = GraphQLClient(username='user', password='pass')

    async def _boom(query, variables, _no_retry=False):
        request = httpx.Request('POST', 'https://api.joyreactor.cc/graphql')
        response = httpx.Response(500, request=request)
        raise httpx.HTTPStatusError('Server Error', request=request, response=response)

    monkeypatch.setattr(client, '_raw_query', _boom)
    caplog.set_level(logging.ERROR, logger='mediavault')
    with pytest.raises(httpx.HTTPStatusError):
        await client._ensure_auth()
    messages = [r.getMessage() for r in caplog.records]
    assert any('_ensure_auth' in m and 'HTTPStatusError' in m for m in messages)


# ─── login(): empty / non-empty errors ──────────────────────────────────


async def test_login_empty_errors_logs_type_repr_and_reason(monkeypatch, caplog):
    client = GraphQLClient(username='user', password='pass')

    async def _mock(query, variables, _no_retry=False):
        return {"login": {"me": None}}

    monkeypatch.setattr(client, '_raw_query', _mock)
    caplog.set_level(logging.ERROR, logger='mediavault')
    result = await client.login()
    assert result is False
    messages = [r.getMessage() for r in caplog.records]
    # structlog keeps the printf args as event fields, so the record message is
    # `<event> keys={...}`; the assertions pin the same facts as before.
    assert any(
        'Login failed' in m
        and "'type': 'list'" in m
        and "'errors': []" in m
        and "'me': None" in m
        for m in messages
    )
    assert not any(m == 'Login failed: []' for m in messages)


async def test_login_non_empty_errors_logs_repr(monkeypatch, caplog):
    client = GraphQLClient(username='user', password='pass')

    async def _mock(query, variables, _no_retry=False):
        return {"errors": [{"message": "invalid credentials"}], "login": {"me": None}}

    monkeypatch.setattr(client, '_raw_query', _mock)
    caplog.set_level(logging.ERROR, logger='mediavault')
    result = await client.login()
    assert result is False
    messages = [r.getMessage() for r in caplog.records]
    assert any(
        'Login failed' in m and 'invalid credentials' in m and "'type': 'list'" in m
        for m in messages
    )


# ─── _raw_query: auth-error warning with empty message ──────────────────


class _FakeResponse:
    def __init__(self, body: dict):
        self._body = body
        self.status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        return self._body


class _FakeSession:
    def __init__(self, body: dict):
        self._body = body

    async def post(self, url, **kwargs):
        return _FakeResponse(self._body)


async def test_raw_query_auth_error_empty_message_logs_repr(monkeypatch, caplog):
    client = GraphQLClient(
        username='user',
        password='pass',
        session=_FakeSession({"errors": [{"message": ""}], "data": {}}),
    )

    async def _no_auth():
        return None

    monkeypatch.setattr(client, '_ensure_auth', _no_auth)
    caplog.set_level(logging.WARNING, logger='mediavault')
    result = await client._raw_query('query X { x }', {})
    assert result == {}
    messages = [r.getMessage() for r in caplog.records]
    assert any(
        'Auth error in response' in m
        and "'err': {'message': ''}" in m
        and "'type': 'dict'" in m
        for m in messages
    )


# ─── "No video URL found": missing attr_num vs. empty video_url ─────────


async def test_no_video_url_missing_lookup_logs_reason(monkeypatch, caplog):
    client = GraphQLClient(username='u', password='p')

    async def _no_webm(post_id):
        return []

    async def _no_images(post_id):
        return {}

    monkeypatch.setattr(client, '_get_webm_content_urls', _no_webm)
    monkeypatch.setattr(client, '_get_image_content_urls', _no_images)
    caplog.set_level(logging.WARNING, logger='mediavault')
    post, contents = await client._parse_post_node_full(_make_node(42, [_make_video_attr(505)]))
    assert post is not None
    assert contents == []
    messages = [r.getMessage() for r in caplog.records]
    assert any('No video URL found' in m and '505' in m and 'missing' in m for m in messages)


async def test_no_video_url_empty_entry_logs_reason(monkeypatch, caplog):
    client = GraphQLClient(username='u', password='p')

    async def _webm(post_id):
        return [{"attr_id": 505, "video_url": "", "poster_url": None}]

    async def _no_images(post_id):
        return {}

    monkeypatch.setattr(client, '_get_webm_content_urls', _webm)
    monkeypatch.setattr(client, '_get_image_content_urls', _no_images)
    caplog.set_level(logging.WARNING, logger='mediavault')
    post, contents = await client._parse_post_node_full(_make_node(42, [_make_video_attr(505)]))
    assert post is not None
    assert contents == []
    messages = [r.getMessage() for r in caplog.records]
    assert any(
        'No video URL found' in m
        and '505' in m
        and 'empty video_url' in m
        and "'entry': {'attr_id': 505" in m
        for m in messages
    )


async def test_no_login_no_video_url_missing_logs_reason(monkeypatch, caplog):
    client = JoyReactorGraphQLNoLogin()

    async def _no_webm(post_id):
        return []

    async def _no_images(post_id):
        return {}

    monkeypatch.setattr(client, '_get_webm_content_urls', _no_webm)
    monkeypatch.setattr(client, '_get_image_content_urls', _no_images)
    caplog.set_level(logging.WARNING, logger='mediavault')
    post = await client._parse_post_node_full(_make_node(42, [_make_video_attr(505)]))
    assert post is not None
    assert post.contents == []
    messages = [r.getMessage() for r in caplog.records]
    assert any('No video URL found' in m and '505' in m and 'missing' in m for m in messages)
