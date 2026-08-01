"""Unit tests for JoyReactor HTML full-image-URL extraction.

Covers the HTML regex in graphql_no_login._get_webm_content_urls:
<a href>, <img src>, <img data-src>, protocol-relative URLs, and the
slug-fallback logging path in _parse_post_node_full.

No network access: the session is faked with canned HTML strings.
"""

import base64
import logging
from types import SimpleNamespace

import pytest

from app.helpers import _set_log_level
from backends.joyreactor.client import GraphQLClient
from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
from backends.joyreactor.models import Post, PostContent, PostDetails, User
from backends.joyreactor.parsers.image_url import parse_relay_id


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


# ─── Б6: HTML-merge content (auth client.py + no-login) ──────────────────────


def _make_attr(attr_num: int, img_type: str = "jpeg") -> dict:
    return {
        "id": _relay_id("PostAttributePicture", attr_num),
        "image": {"id": _relay_id("Image", attr_num), "width": 10, "height": 20, "type": img_type},
    }


def _make_node(attributes: list[dict]) -> dict:
    return {
        "id": _relay_id("Post", 42),
        "text": "test post",
        "rating": 1,
        "createdAt": None,
        "nsfw": False,
        "user": {"id": _relay_id("User", 7), "username": "testuser"},
        "postTags": [],
        "attributes": attributes,
    }


def _new_auth_client(html: str) -> GraphQLClient:
    return GraphQLClient(session=_FakeSession(html))


def _new_no_login_client(html: str) -> JoyReactorGraphQLNoLogin:
    return JoyReactorGraphQLNoLogin(session=_FakeSession(html))


def _contents_of(parsed) -> list[PostContent]:
    if isinstance(parsed, tuple):
        return parsed[1]
    if parsed is None:
        return []
    return parsed.contents


@pytest.mark.parametrize("client_factory", [_new_auth_client, _new_no_login_client])
async def test_html_merge_adds_missing_attr_num(client_factory):
    # HTML exposes THREE attr_nums; the GraphQL node only exposes two —
    # the third must be merged in from the HTML extraction (Б6).
    html = (
        '<a href="https://img.joyreactor.cc/pics/post/full/x-101.jpg">1</a>'
        '<a href="https://img.joyreactor.cc/pics/post/full/x-202.gif">2</a>'
        '<a href="https://img.joyreactor.cc/pics/post/full/x-303.png">3</a>'
    )
    scraper = client_factory(html)
    parsed = await scraper._parse_post_node_full(_make_node([
        _make_attr(101, "jpeg"),
        _make_attr(202, "gif"),
    ]))
    contents = _contents_of(parsed)
    assert len(contents) == 3
    nums = sorted(parse_relay_id(c.id)[1] for c in contents)
    assert nums == [101, 202, 303]
    merged = next(c for c in contents if parse_relay_id(c.id)[1] == 303)
    assert merged.url == "https://img.joyreactor.cc/pics/post/full/x-303.png"
    assert merged.content_type == "image"


@pytest.mark.parametrize("client_factory", [_new_auth_client, _new_no_login_client])
async def test_html_merge_dedup_by_attr_num(client_factory):
    # attr 101 is present in BOTH the GraphQL node and the HTML — it must
    # not be duplicated by the merge (len == 2, not 3).
    html = (
        '<a href="https://img.joyreactor.cc/pics/post/full/x-101.jpg">1</a>'
        '<a href="https://img.joyreactor.cc/pics/post/full/x-202.jpg">2</a>'
    )
    scraper = client_factory(html)
    parsed = await scraper._parse_post_node_full(_make_node([_make_attr(101, "jpeg")]))
    contents = _contents_of(parsed)
    assert len(contents) == 2
    nums = sorted(parse_relay_id(c.id)[1] for c in contents)
    assert nums == [101, 202]
    # attr 101 (GraphQL + HTML) must be emitted exactly once — no duplicate slot.
    assert len([c for c in contents if parse_relay_id(c.id)[1] == 101]) == 1


async def test_video_without_url_uses_slug_fallback(monkeypatch):
    # Auth client: a video attribute with no HTML-extracted URL must NOT be
    # skipped (the old `continue` lost the content slot) — fall back to
    # build_full_url exactly like the image branch.
    calls: list[tuple] = []

    def fake_build_full_url(attr_id: int, image_type: str, slug: str = "") -> str:
        calls.append((attr_id, image_type, slug))
        return f"https://mock-cdn/{attr_id}.{image_type}"

    monkeypatch.setattr("backends.joyreactor.client.build_full_url", fake_build_full_url)
    scraper = _new_auth_client("<html><body>no video srcs</body></html>")
    post, contents = await scraper._parse_post_node_full(_make_node([_make_attr(505, "webm")]))
    assert post is not None
    assert len(contents) == 1
    assert contents[0].content_type == "video"
    assert contents[0].url == "https://mock-cdn/505.webm"
    assert calls == [(505, "webm", "testuser")]


class _FakeJRClient:
    """Stands in for backends.joyreactor.client.GraphQLClient in endpoint tests."""

    def __init__(self, *args, **kwargs):
        pass

    async def login(self) -> bool:
        return True

    async def get_post(self, post_id: str) -> PostDetails:
        return PostDetails(
            post=Post(
                id=_relay_id("Post", 42),
                numeric_id=42,
                text="multi-image post",
                tags=[],
                author=User(id=_relay_id("User", 7), username="testuser"),
            ),
            contents=[
                PostContent(
                    id=_relay_id("PostAttributePicture", 1),
                    url="https://img.joyreactor.cc/pics/post/full/x-1.jpg",
                    preview_url="https://img.joyreactor.cc/pics/post/x-1.jpg",
                    content_type="image",
                ),
                PostContent(
                    id=_relay_id("PostAttributePicture", 2),
                    url="https://img.joyreactor.cc/pics/post/full/x-2.jpg",
                    preview_url="https://img.joyreactor.cc/pics/post/x-2.jpg",
                    content_type="image",
                ),
            ],
        )


def _patch_jr_gallery_deps(monkeypatch) -> None:
    monkeypatch.setattr("backends.joyreactor.client.GraphQLClient", _FakeJRClient)
    monkeypatch.setattr(
        "app.routes.content_search.load_settings",
        lambda: {
            "prefetch_jr_gallery": True,
            "credentials": {"joyreactor": {"username": "testuser", "password": "secret"}},
        },
    )


async def test_gallery_endpoint_writes_prefetch_cache(monkeypatch):
    from app.routes.content_search import (
        _jr_prefetch_cache,
        _jr_prefetch_cache_ts,
        api_content_search_joyreactor_gallery,
    )

    _jr_prefetch_cache.clear()
    _jr_prefetch_cache_ts.clear()
    _patch_jr_gallery_deps(monkeypatch)

    request = SimpleNamespace(query_params={"id": "42"})
    result = await api_content_search_joyreactor_gallery(request, user={"username": "admin"})

    assert result is not None
    assert result["total_pages"] == 2
    # Direct fetch must refresh the prefetch cache — no stale single-image entry.
    assert _jr_prefetch_cache.get("42") == result
    assert "42" in _jr_prefetch_cache_ts


async def test_unified_gallery_writes_prefetch_cache(monkeypatch):
    from app.routes.content_search import (
        _jr_prefetch_cache,
        _jr_prefetch_cache_ts,
        api_content_search_gallery,
    )

    _jr_prefetch_cache.clear()
    _jr_prefetch_cache_ts.clear()
    _patch_jr_gallery_deps(monkeypatch)

    request = SimpleNamespace(query_params={"source": "joyreactor", "id": "42"})
    result = await api_content_search_gallery(request, user={"username": "admin"})

    assert result is not None
    assert result["total_pages"] == 2
    assert _jr_prefetch_cache.get("42") == result
    assert "42" in _jr_prefetch_cache_ts
