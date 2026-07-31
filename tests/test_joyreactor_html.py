"""Unit tests for JoyReactor HTML full-image-URL extraction.

Covers the HTML regex in graphql_no_login._get_webm_content_urls:
<a href>, <img src>, <img data-src>, protocol-relative URLs, and the
slug-fallback logging path in _parse_post_node_full.

No network access: the session is faked with canned HTML strings.
"""

import base64
import logging

from app.helpers import _set_log_level
from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin


class _FakeResponse:
    def __init__(self, text: str) -> None:
        self.text = text

    def raise_for_status(self) -> None:
        return None


class _FakeSession:
    def __init__(self, html: str) -> None:
        self._html = html

    async def get(self, url: str, headers: dict | None = None) -> _FakeResponse:
        return _FakeResponse(self._html)


def _relay_id(type_name: str, num: int) -> str:
    return base64.b64encode(f"{type_name}:{num}".encode()).decode()


async def test_anchor_href_full_url():
    html = '<a href="https://img.joyreactor.cc/pics/post/full/x-1.jpg">pic</a>'
    scraper = JoyReactorGraphQLNoLogin(session=_FakeSession(html))
    await scraper._get_webm_content_urls(1)
    assert scraper._image_url_cache[1] == {
        1: {"url": "https://img.joyreactor.cc/pics/post/full/x-1.jpg"}
    }


async def test_img_src_full_url():
    html = '<img src="https://img.joyreactor.cc/pics/post/full/x-2.jpg">'
    scraper = JoyReactorGraphQLNoLogin(session=_FakeSession(html))
    await scraper._get_webm_content_urls(2)
    assert scraper._image_url_cache[2] == {
        2: {"url": "https://img.joyreactor.cc/pics/post/full/x-2.jpg"}
    }


async def test_img_data_src_full_url():
    html = '<img data-src="https://img.joyreactor.cc/pics/post/full/x-3.webp">'
    scraper = JoyReactorGraphQLNoLogin(session=_FakeSession(html))
    await scraper._get_webm_content_urls(3)
    assert scraper._image_url_cache[3] == {
        3: {"url": "https://img.joyreactor.cc/pics/post/full/x-3.webp"}
    }


async def test_protocol_relative_full_url_no_double_slash():
    html = '<img src="//img.joyreactor.cc/pics/post/full/x-4.png">'
    scraper = JoyReactorGraphQLNoLogin(session=_FakeSession(html))
    await scraper._get_webm_content_urls(4)
    assert scraper._image_url_cache[4] == {
        4: {"url": "https://img.joyreactor.cc/pics/post/full/x-4.png"}
    }


async def test_slug_fallback_logged_when_no_full_url(caplog):
    _set_log_level("debug")
    caplog.set_level(logging.DEBUG, logger="mediavault")
    try:
        html = "<html><body>post with no full-size urls</body></html>"
        scraper = JoyReactorGraphQLNoLogin(session=_FakeSession(html))
        node = {
            "id": _relay_id("Post", 42),
            "text": "test post",
            "rating": 1,
            "createdAt": None,
            "nsfw": False,
            "user": {"id": _relay_id("User", 7), "username": "testuser"},
            "postTags": [],
            "attributes": [
                {"id": _relay_id("PostAttributePicture", 101),
                 "image": {"id": _relay_id("Image", 1), "width": 10, "height": 20, "type": "jpeg"}},
                {"id": _relay_id("PostAttributePicture", 202),
                 "image": {"id": _relay_id("Image", 2), "width": 30, "height": 40, "type": "gif"}},
            ],
        }
        details = await scraper._parse_post_node_full(node)
        assert details is not None
        assert len(details.contents) == 2
        assert any("slug-fallback" in record.getMessage() for record in caplog.records)
        assert any(
            "https://img10.joyreactor.cc/pics/post/full/testuser-101.jpg"
            in record.getMessage()
            for record in caplog.records
        )
    finally:
        _set_log_level("info")
