"""A rate-limited request must not be retried, and any retry must wait.

Measured on the live corpus: `api_raw` sleeps only inside its
`except Exception` branch, so an HTTP 429 -- a normal response, not an
exception -- fell through to the next attempt with **zero** delay. With
Semaphore(4) that is bursts of 12 back-to-back requests against an endpoint
that has just said "you are being rate limited". The effect was measured, not
assumed: scan throughput collapsed from 5.29 files/s to 0.04 files/s over a
single pass, and 49 of 1106 files took seven hours.

Two obligations:
  1. HTTP 429 is a decision, not a glitch: stop asking.
  2. Any other retry must WAIT. Without the backoff a retry is a burst, which is
     what compounded the rate-limit debt.

Deliberately NOT changed: a clean HTTP 200 with an empty body still retries.
`tests/test_booru_fetch_status.py:194` requires it, and three cheap 200s waste
a request without deepening any rate-limit debt.
"""

import asyncio

import httpx
import pytest

from backends.api_raw import ApiRawBackend

MD5 = 'deadbeefdeadbeefdeadbeefdeadbeef'


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch):
    """Real backoff would make this suite sleep for seconds per test."""
    slept: list[float] = []

    async def _record(delay, *a, **kw):
        slept.append(delay)
        return None

    monkeypatch.setattr(asyncio, 'sleep', _record)
    return slept


def _patch_client(monkeypatch, handler):
    real = httpx.AsyncClient
    calls: list[str] = []

    def factory(*a, **kw):
        kw.pop('transport', None)
        return real(transport=httpx.MockTransport(lambda r: (calls.append(str(r.url)), handler(r))[1]))

    monkeypatch.setattr(httpx, 'AsyncClient', factory)
    return calls


async def test_a_429_is_asked_once_and_not_retried(monkeypatch, _no_sleep):
    calls = _patch_client(monkeypatch, lambda r: httpx.Response(429, text=''))

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert len(calls) == 1, 'a rate-limited request must not be retried'
    assert out['error'] == 'http_429'
    assert out['tags'] == []


async def test_a_clean_empty_200_still_retries(monkeypatch, _no_sleep):
    """Counterweight: a 200-empty is NOT short-circuited.

    `tests/test_booru_fetch_status.py:194` deliberately requires the retry loop
    to keep going after a clean empty answer, so short-circuiting it is a
    behaviour change that was explicitly rejected. Three cheap 200s are waste,
    not a defect: unlike a 429 they deepen no rate-limit debt.
    """
    calls = _patch_client(monkeypatch, lambda r: httpx.Response(200, json=[]))

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert len(calls) == 3
    assert out['error'] is None, 'a genuine miss is not an error'
    assert out['tags'] == []


async def test_a_server_error_is_retried_but_waits_between_attempts(monkeypatch, _no_sleep):
    calls = _patch_client(monkeypatch, lambda r: httpx.Response(503, text=''))

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert len(calls) == 3, 'a 5xx is transient and should still be retried'
    assert _no_sleep, 'a retry must wait, otherwise it is a burst'
    assert all(d > 0 for d in _no_sleep)
    assert out['error'] == 'http_503'


async def test_a_success_is_asked_once_and_carries_tags(monkeypatch, _no_sleep):
    calls = _patch_client(
        monkeypatch,
        lambda r: httpx.Response(200, json=[{'tags': 'a b', 'file_url': 'u', 'preview_url': 'p'}]),
    )

    out = await ApiRawBackend()._fetch_rule34(MD5, 'uid', 'key')

    assert len(calls) == 1
    assert out['tags'] == ['a', 'b']
    assert 'error' not in out
