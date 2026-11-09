"""A booru fetch failure must be distinguishable from a genuine upstream miss.

WHAT WAS WRONG
--------------
`ApiRawBackend._fetch_danbooru` and its rule34 siblings return the SAME dict for
two unrelated outcomes: "we could not ask the upstream" (timeout, connection
error, 401/403/429/5xx) and "the upstream has no such post" (HTTP 200 with
`data: []`). Both were `{'tags': [], 'file_url': '', ...}`.

That collapses at the caller: `state.api_cache` stores the empty dict, and the
re-fetch guard in `services/media_fetch.py` is `if dan_result is None` — an empty
dict is not `None`, so one transient network failure pins "zero tags" for the
whole process lifetime. The user's symptom is exactly that: files downloaded
from a booru never get tags.

The second amplifier is silence: every diagnostic in this file is
`log_debug_red`, gated on `log_level == 'debug'`, and the live deployment runs
`info`. The 401 that explains the failure is never printed.

THE CONTRACT
------------
* failure returns carry `'error'`, a short non-empty string (`'http_503'`,
  `'exception'`, `'empty_body'`), so "could not ask" is machine-distinguishable;
* a genuine 200-empty returns `'error': None`, so "upstream has no such post"
  stays a legitimate, persistable `tags_found = 0`;
* the SUCCESS shape is untouched — the additive contract, pinned below by exact
  dict equality so no later edit can quietly add or drop a key there;
* every failure is logged at ERROR (`log_error`), which is visible at the live
  `info` level. `log_debug_red` stays for per-attempt detail.

The client is patched BELOW `proxy_client_kwargs()` — the kwargs the production
code spreads are still consumed and asserted, only the transport is replaced, so
no test depends on a live proxy or opens a socket.
"""

import asyncio
import logging

import httpx
import pytest

from backends.api_raw import ApiRawBackend

_REAL_ASYNC_CLIENT = httpx.AsyncClient
_MD5 = 'bfs_status_md5'


@pytest.fixture
def install_transport(monkeypatch):
    """Replace the transport only, so `proxy_client_kwargs()` is still exercised."""

    def _install(handler):
        seen: dict = {}

        def fake(*a, **k):
            seen.update({kk: vv for kk, vv in k.items() if kk in ('proxy', 'trust_env')})
            return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler))

        monkeypatch.setattr(httpx, 'AsyncClient', fake)
        return seen

    return _install


@pytest.fixture
def no_retry_sleep(monkeypatch):
    """The retry loop sleeps 1s between attempts; tests must not spend 2s doing it."""

    async def _instant(_delay):
        return None

    monkeypatch.setattr(asyncio, 'sleep', _instant)


def _danbooru_post(**over):
    post = {
        'tag_string': 'bfs_tag_a bfs_tag_b',
        'tag_string_general': 'bfs_tag_a bfs_tag_b',
        'file_url': 'https://example.test/original.jpg',
        'large_file_url': 'https://example.test/large.jpg',
        'preview_file_url': 'https://example.test/preview.jpg',
    }
    post.update(over)
    return post


# ── the additive contract: a 200 with tags returns exactly what it always did ──


async def test_a_200_with_tags_is_unchanged(install_transport):
    """Given a 200 with one post, When fetched, Then the success dict is byte-identical.

    GREEN before the change and GREEN after it. This is the counterweight: if a
    later edit folds the `'error'` key into the success path, or drops any of
    these keys, this fails.

    `post_id` / `created_at` are the ONE deliberate addition since (search v2
    writes them to `files.post_date`/`files.post_id` at download time, so the
    "what's new" watermark needs no second request). They are empty strings here
    because this fixture's post carries neither — which is exactly the NULL
    policy: absent stays absent.
    """
    def handler(request):
        return httpx.Response(200, json=[_danbooru_post()])

    seen = install_transport(handler)
    out = await ApiRawBackend()._fetch_danbooru(_MD5, '', '')

    assert out == {
        'tags': ['bfs_tag_a', 'bfs_tag_b'],
        'tag_general': ['bfs_tag_a', 'bfs_tag_b'],
        'tag_artist': [],
        'tag_character': [],
        'tag_copyright': [],
        'tag_meta': [],
        'file_url': 'https://example.test/original.jpg',
        'large_file_url': 'https://example.test/large.jpg',
        'preview_file_url': 'https://example.test/preview.jpg',
        'post_id': '',
        'created_at': '',
        'source': 'danbooru',
    }
    assert 'error' not in out, "the success shape must not grow the discriminator"
    assert seen['trust_env'] is True, 'the test must intercept below proxy_client_kwargs()'


async def test_a_200_with_tags_is_unchanged_on_rule34(install_transport):
    """Given a 200 with one rule34 post, When fetched, Then the success dict is byte-identical."""

    def handler(request):
        return httpx.Response(200, json=[{
            'tags': 'bfs_r34_a bfs_r34_b',
            'file_url': 'https://example.test/r34.jpg',
            'preview_url': 'https://example.test/r34_prev.jpg',
            'tag_info': [{'tag': 'bfs_r34_a', 'type': 'artist', 'count': 3}],
        }])

    install_transport(handler)
    out = await ApiRawBackend()._fetch_rule34(_MD5, 'uid', 'key')

    assert out == {
        'tags': ['bfs_r34_a', 'bfs_r34_b'],
        'file_url': 'https://example.test/r34.jpg',
        'preview_url': 'https://example.test/r34_prev.jpg',
        'tag_info': {'bfs_r34_a': 'artist'},
        # rule34 serves no `created_at` at all — `changed_at` is its only date.
        'post_id': '',
        'changed_at': None,
        'created_at': '',
    }
    assert 'error' not in out, "the success shape must not grow the discriminator"


# ── failure is now distinguishable from a miss ──


async def test_a_3x_failure_reports_an_error_key(install_transport):
    """Given a 503 on every attempt, When fetched, Then the result names the status."""
    calls: list = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(503, text='upstream down')

    install_transport(handler)
    out = await ApiRawBackend()._fetch_danbooru(_MD5, '', '')

    assert out['tags'] == [], 'existing readers must keep seeing an empty tag list'
    assert out['error'] == 'http_503'
    assert len(calls) == 3, 'the three-attempt retry loop must survive'


async def test_http_200_with_an_empty_array_reports_no_error(install_transport):
    """Given a 200 with `data: []`, When fetched, Then the upstream answered and it is a real miss.

    This is the exact case that used to be byte-identical to a 503. Only the
    falsy `'error'` keeps a genuine miss persistable as `tags_found = 0`.
    """
    def handler(request):
        return httpx.Response(200, json=[])

    install_transport(handler)
    out = await ApiRawBackend()._fetch_danbooru(_MD5, '', '')

    assert out['tags'] == []
    assert out['error'] is None


async def test_a_genuine_miss_after_a_transient_failure_reports_no_error(install_transport):
    """Given a 503 then two clean 200-empty answers, When fetched, Then the last answer wins.

    The reported reason describes the LAST attempt, not the worst one seen: a
    source that recovered and answered "no such post" is a persistable miss, and
    latching a stale `http_503` onto it would reproduce the very poison this key
    exists to remove.
    """
    statuses = [503, 200, 200]

    def handler(request):
        status = statuses.pop(0)
        return httpx.Response(status, json=[] if status == 200 else 'down')

    install_transport(handler)
    out = await ApiRawBackend()._fetch_danbooru(_MD5, '', '')

    assert not statuses, 'the retry loop must keep trying after a 503'
    assert out['error'] is None


async def test_a_200_with_an_empty_body_reports_empty_body(install_transport):
    """Given a 200 with a blank body, When fetched, Then it is a failure, not a miss."""
    def handler(request):
        return httpx.Response(200, text='   ')

    install_transport(handler)
    out = await ApiRawBackend()._fetch_danbooru(_MD5, '', '')

    assert out['error'] == 'empty_body'


async def test_a_transport_exception_reports_an_error_key(install_transport, no_retry_sleep):
    """Given the transport raises, When fetched, Then the failure is labelled, not a miss."""

    def handler(request):
        raise httpx.ConnectError('name or service not known')

    install_transport(handler)
    out = await ApiRawBackend()._fetch_danbooru(_MD5, '', '')

    assert out['tags'] == []
    assert out['error'] == 'exception'


async def test_a_3x_failure_on_rule34_reports_an_error_key(install_transport):
    """Given rule34 answers 500, When fetched, Then the sibling return is labelled too."""

    def handler(request):
        return httpx.Response(500, text='boom')

    install_transport(handler)
    out = await ApiRawBackend()._fetch_rule34(_MD5, 'uid', 'key')

    assert out['tags'] == []
    assert out['error'] == 'http_500'


# ── failures must be visible at the LIVE log level ──


async def test_a_401_retry_failure_is_logged_at_error_level(install_transport, caplog):
    """Given 401 that survives the credential-less retry, When fetched, Then ERROR reaches the log.

    `log_debug_red` is gated on `log_level == 'debug'` and the deployment runs
    `info`, so this is the line the operator actually sees.
    """
    def handler(request):
        return httpx.Response(401, text='unauthorized')

    install_transport(handler)
    with caplog.at_level(logging.ERROR, logger='mediavault'):
        out = await ApiRawBackend()._fetch_danbooru(_MD5, 'user', 'badkey')

    assert out['error'] == 'http_401'
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert errors, 'a 401 that survives the retry must be logged, not swallowed at debug level'
    assert any('401' in r.getMessage() for r in errors), [r.getMessage() for r in errors]
