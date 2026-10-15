"""Rule34 signals "no such post" with an empty 200 body, not with `[]`.

Measured against the live API with the owner's credentials:

    md5:00000000000000000000000000000000  -> HTTP 200, 0 bytes, application/json
    md5:4f35490099320805aaa775e4842f6e3f  -> HTTP 200, 0 bytes, application/json
    md5:15ae63de9080d932cc01ff1c05c37615  -> HTTP 200, full JSON array (post exists)

Byte-identical. So a blank 200 from Rule34 is a genuine miss, and reporting it
as `'error': 'empty_body'` withheld the verdict forever: roughly a third of the
scan run's "unreachable" files were re-queried on every pass and could never
resolve.

Danbooru differs and must keep its behaviour -- it answers a miss with `[]`,
so a blank body there really is malformed. `test_booru_fetch_status.py:198`
pins that and this change does not touch `_fetch_danbooru`.
"""

import httpx
import pytest

from backends.api_raw import ApiRawBackend

MD5 = '4f35490099320805aaa775e4842f6e3f'


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch):
    """The 5xx case retries with backoff; real sleeps would cost 6s per run."""
    import asyncio

    async def _instant(_delay, *a, **kw):
        return None

    monkeypatch.setattr(asyncio, 'sleep', _instant)


def _patch_client(monkeypatch, handler):
    real = httpx.AsyncClient

    def factory(*a, **kw):
        kw.pop('transport', None)
        return real(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(httpx, 'AsyncClient', factory)


async def test_a_blank_200_from_rule34_is_a_miss_not_a_failure(monkeypatch):
    _patch_client(monkeypatch, lambda r: httpx.Response(200, text=''))

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert out['error'] is None, 'a blank 200 from rule34 means the post does not exist'
    assert out['tags'] == []


async def test_an_empty_json_array_from_rule34_is_also_a_miss(monkeypatch):
    _patch_client(monkeypatch, lambda r: httpx.Response(200, json=[]))

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert out['error'] is None
    assert out['tags'] == []


async def test_a_real_post_still_wins(monkeypatch):
    """Counterweight: the success path must be untouched by the above."""
    _patch_client(
        monkeypatch,
        lambda r: httpx.Response(200, json=[{'tags': 'a b', 'file_url': 'u', 'preview_url': 'p'}]),
    )

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert out['tags'] == ['a', 'b']
    assert 'error' not in out


async def test_a_5xx_is_still_a_failure(monkeypatch):
    _patch_client(monkeypatch, lambda r: httpx.Response(503, text='down'))

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert out['error'] == 'http_503'
