"""Unit tests for /api/media proxy: per-site referer + upstream warning logs.

Covers ``_proxy_with_retry`` and the upstream error handling in
``api_media`` (src/app/routes/media.py):

- hosts ending with ``.joyreactor.cc`` (img10.joyreactor.cc CDN) → outgoing
  ``Referer: https://joyreactor.cc/``
- other hosts keep the previous behaviour (``{scheme}://{netloc}/``; danbooru
  keeps ``https://danbooru.donmai.us/``)
- upstream non-200 → warning log with status + reason + url; response
  behaviour unchanged (403/404 passthrough, other non-200 → 502)
- retry timeouts [5, 10, 15, 20, 30] unchanged

No network access: httpx.AsyncClient / _proxy_with_retry are faked.
"""

import logging

import httpx
import pytest

from app.routes import media as media_module
from app.routes.media import _proxy_with_retry

_JR_CDN_URL = 'https://img10.joyreactor.cc/pics/post/x-1.jpg'


class _FakeStream:
    """Async context manager standing in for httpx's ``client.stream(...)``."""

    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, *exc):
        await self._response.aclose()
        return False


def _install_fake_client(monkeypatch, *, fail_first: int = 0) -> list:
    """Replace httpx.AsyncClient with a double recording outgoing requests.

    ``fail_first=N`` makes the first N attempts raise a timeout so retry
    timing can be asserted. Returns the captured request list (each entry:
    url / headers / timeout used for the attempt).
    """
    captured: list[dict] = []

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            self._timeout = kwargs.get('timeout')

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url, headers=None):
            captured.append({'url': url, 'headers': dict(headers or {}), 'timeout': self._timeout})
            if len(captured) <= fail_first:
                raise httpx.TimeoutException('simulated timeout', request=None)
            return _FakeStream(httpx.Response(200))

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)
    return captured


# ── _proxy_with_retry: per-site referer ──────────────────────────────────


async def test_joyreactor_cdn_uses_site_referer(monkeypatch):
    monkeypatch.setattr(media_module, '_resolve_host', lambda host: ['93.184.216.34'])
    captured = _install_fake_client(monkeypatch)
    resp = await _proxy_with_retry(_JR_CDN_URL)
    assert resp.status_code == 200
    assert captured[0]['headers']['Referer'] == 'https://joyreactor.cc/'


async def test_other_host_keeps_scheme_netloc_referer(monkeypatch):
    monkeypatch.setattr(media_module, '_resolve_host', lambda host: ['93.184.216.34'])
    captured = _install_fake_client(monkeypatch)
    await _proxy_with_retry('https://rule34.xxx/index.php?page=post&s=view&id=1')
    assert captured[0]['headers']['Referer'] == 'https://rule34.xxx/'


async def test_danbooru_keeps_site_referer(monkeypatch):
    monkeypatch.setattr(media_module, '_resolve_host', lambda host: ['93.184.216.34'])
    captured = _install_fake_client(monkeypatch)
    await _proxy_with_retry('https://img.danbooru.donmai.us/sample.jpg')
    assert captured[0]['headers']['Referer'] == 'https://danbooru.donmai.us/'


async def test_retry_timeouts_unchanged(monkeypatch):
    monkeypatch.setattr(media_module, '_resolve_host', lambda host: ['93.184.216.34'])
    captured = _install_fake_client(monkeypatch, fail_first=1)
    resp = await _proxy_with_retry(_JR_CDN_URL, max_retries=2)
    assert resp.status_code == 200
    assert [c['timeout'] for c in captured] == [5, 10]


# ── api_media route: upstream error handling (behaviour unchanged) ───────
# F1: /api/media's external branch only accepts /api/cdn's allow-listed hosts,
# so the route-level cases use a CDN URL (the referer unit tests above keep
# joyreactor, where _proxy_with_retry is called directly).
_ALLOWED_CDN_URL = 'https://cdn.donmai.us/original/ab/cd/x.jpg'


def test_upstream_500_logs_warning_with_status(auth_client, caplog, monkeypatch):
    async def fake_proxy(url):
        return httpx.Response(500, headers={'content-type': 'image/jpeg'}, content=b'data')

    monkeypatch.setattr(media_module, '_proxy_with_retry', fake_proxy)
    with caplog.at_level(logging.WARNING):
        resp = auth_client.get('/api/media', params={'path': _ALLOWED_CDN_URL})
    assert resp.status_code == 502
    assert '500' in caplog.text
    assert _ALLOWED_CDN_URL in caplog.text


@pytest.mark.parametrize('status', [403, 404])
def test_upstream_403_404_passthrough_no_502(auth_client, monkeypatch, status):
    async def fake_proxy(url):
        return httpx.Response(status, headers={'content-type': 'text/plain'}, content=b'blocked')

    monkeypatch.setattr(media_module, '_proxy_with_retry', fake_proxy)
    resp = auth_client.get('/api/media', params={'path': _ALLOWED_CDN_URL})
    assert resp.status_code == status
