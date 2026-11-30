"""Finding (codex-security LOW, 2026-11-30): a probe must not follow a redirect.

The scan said: «The metrics loop uses ordinary `httpx` with redirects enabled for
fixed source probes. It neither pins the resolved address nor validates each
hop.»

Both probe paths (the metrics loop and the admin source-test stepper) now use
`config.pinned_transport` — the same transport every other outbound client uses —
and `follow_redirects=False`. A 3xx is therefore the answer, and it is still
`ok` (200..399), so a source that redirects reports its latency instead of
sending the request to an address the remote chose.

What is pinned here:

1. A first hop that answers `302 Location: http://127.0.0.1/...` produces exactly
   ONE request, to the public URL. The loopback address is never contacted.
2. A normal 200 still records `ok` and a latency.
"""

import httpx
import pytest

from app.services import metrics as metrics_svc
from app.services import source_testing as st
from app.tasks import metrics_snapshot as ms


class _Resp:
    def __init__(self, status_code=200, location=None):
        self.status_code = status_code
        self.headers = {'location': location} if location else {}
        self.content = b'probe-body'


class _Client:
    """Records requests; asserts redirects are OFF and never dials loopback."""

    def __init__(self, *args, **kwargs):
        assert kwargs.get('follow_redirects') is False, kwargs
        self.made = 1

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def get(self, url, *args, **kwargs):
        assert '127.0.0.1' not in url, f'followed a redirect to {url!r}'
        REQUESTED.append(url)
        return _RESP


REQUESTED = []
_RESP = _Resp(302, 'http://127.0.0.1:9/internal')


@pytest.fixture(autouse=True)
def _reset():
    REQUESTED.clear()


def _patch_client(monkeypatch, response):
    global _RESP
    _RESP = response
    monkeypatch.setattr(httpx, 'AsyncClient', _Client)
    monkeypatch.setattr(ms, 'pinned_transport', lambda settings=None: object())
    monkeypatch.setattr(st, 'pinned_transport', lambda settings=None: object())


async def test_metrics_probe_does_not_follow_a_redirect_to_loopback(monkeypatch):
    recorded = []
    _patch_client(monkeypatch, _Resp(302, 'http://127.0.0.1:9/internal'))
    monkeypatch.setattr(
        metrics_svc, 'record_source_status',
        lambda site, ok, latency: recorded.append((site, ok, latency)),
    )

    await ms._check_source_availability()

    assert REQUESTED, 'the probe must still make its first request'
    assert all('127.0.0.1' not in url for url in REQUESTED)
    assert len(recorded) == len(REQUESTED)
    assert all(ok is True for _site, ok, _latency in recorded), recorded
    assert all(isinstance(latency, float) and latency >= 0 for _s, _o, latency in recorded)


async def test_a_normal_probe_records_ok_and_latency(monkeypatch):
    recorded = []
    _patch_client(monkeypatch, _Resp(200))
    monkeypatch.setattr(
        metrics_svc, 'record_source_status',
        lambda site, ok, latency: recorded.append((site, ok, latency)),
    )

    await ms._check_source_availability()

    assert recorded
    assert all(ok is True for _site, ok, _latency in recorded)
    assert all(isinstance(latency, float) and latency >= 0 for _s, _o, latency in recorded)


async def test_source_test_ping_does_not_follow_a_redirect_to_loopback(monkeypatch):
    _patch_client(monkeypatch, _Resp(302, 'http://127.0.0.1:9/internal'))

    result = await st._step_ping('rule34')

    assert result['ok'] is True, result
    assert result['status_code'] == 302
    assert result['latency_ms'] >= 0
    assert REQUESTED == ['https://api.rule34.xxx']


async def test_source_test_ping_records_latency(monkeypatch):
    _patch_client(monkeypatch, _Resp(200))

    result = await st._step_ping('danbooru')

    assert result['ok'] is True
    assert result['status_code'] == 200
    assert result['latency_ms'] >= 0
    assert REQUESTED == ['https://danbooru.donmai.us/posts.json?limit=1']
