"""_check_internet probes the real API hosts (no real network).

Covers:
- api-host-200 → True
- www-down-but-api-up → True (api host answers, danbooru fails)
- all-fail → False (truly offline keeps the 503 contract)
- 4xx-from-api → True (a 4xx proves reachability)
"""

import httpx

from app.services.tagfetch_helpers import _check_internet

_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _install(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport))


async def test_api_host_200_is_online(monkeypatch):
    """Given api.rule34.xxx answers 200, When checked, Then True."""
    def _handler(request):
        return httpx.Response(200, json={})

    _install(monkeypatch, _handler)
    assert await _check_internet() is True


async def test_www_down_but_api_up_is_online(monkeypatch):
    """Given danbooru fails but api.rule34.xxx answers 200, When checked, Then True."""
    def _handler(request):
        if 'api.rule34.xxx' in str(request.url):
            return httpx.Response(200, json=[])
        raise httpx.ConnectError('unreachable')

    _install(monkeypatch, _handler)
    assert await _check_internet() is True


async def test_all_fail_is_offline(monkeypatch):
    """Given all probes fail, When checked, Then False (503 contract preserved)."""
    def _handler(request):
        raise httpx.ConnectError('no route to host')

    _install(monkeypatch, _handler)
    assert await _check_internet() is False


async def test_4xx_from_api_is_reachable(monkeypatch):
    """Given api host answers 403, When checked, Then True (4xx proves reachability)."""
    def _handler(request):
        return httpx.Response(403, json={})

    _install(monkeypatch, _handler)
    assert await _check_internet() is True
