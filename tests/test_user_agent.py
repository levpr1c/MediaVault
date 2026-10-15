"""Outbound bot User-Agent: MediaVault/<version>, never a curl/browser impersonation.

Danbooru help:api requires clients to identify with a unique bot UA.
MockTransport/monkeypatch only, no real network.
"""

import os
import re

import httpx
import pytest

import app.config as app_config
from app.config import APP_VERSION, UA
from app.services.booru_client import BooruClientBase
from app.services.source_testing import _step_ping, _step_preview
from backends.api_raw import ApiRawBackend

_PROXY_ENV_KEYS = (
    'ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY',
    'all_proxy', 'https_proxy', 'http_proxy',
    'NO_PROXY', 'no_proxy',
)


@pytest.fixture(autouse=True)
def _isolated_proxy_env(monkeypatch):
    saved = {k: os.environ.get(k) for k in _PROXY_ENV_KEYS}
    for k in _PROXY_ENV_KEYS:
        monkeypatch.delenv(k, raising=False)
    yield
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def test_ua_format_matches_version():
    assert f'MediaVault/{APP_VERSION}' == UA
    assert re.fullmatch(r'MediaVault/\d+\.\d+[\.\d]*', UA)
    assert 'curl' not in UA.lower()


def test_no_curl_ua_string_in_src():
    src = os.path.dirname(os.path.dirname(os.path.abspath(app_config.__file__)))
    offenders = []
    for dirpath, _dirnames, filenames in os.walk(src):
        for name in filenames:
            if not name.endswith('.py'):
                continue
            path = os.path.join(dirpath, name)
            with open(path, encoding='utf-8', errors='ignore') as f:
                if 'curl/' in f.read():
                    offenders.append(path)
    assert offenders == []


def _patched_async_client(monkeypatch, handler):
    real = httpx.AsyncClient

    def fake(*a, **k):
        return real(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(httpx, 'AsyncClient', fake)


async def test_api_raw_fetch_sends_bot_ua(monkeypatch):
    seen = {}

    def handler(request):
        seen['user-agent'] = request.headers.get('user-agent')
        return httpx.Response(200, json=[{'tags': 'a b', 'file_url': 'http://x/y.jpg', 'preview_url': ''}])

    _patched_async_client(monkeypatch, handler)
    out = await ApiRawBackend()._fetch_rule34('abc', 'uid', 'key')
    assert out['tags'] == ['a', 'b']
    assert seen['user-agent'] == UA


async def test_api_raw_search_sends_bot_ua(monkeypatch):
    seen = {}

    def handler(request):
        seen['user-agent'] = request.headers.get('user-agent')
        return httpx.Response(200, json=[])

    _patched_async_client(monkeypatch, handler)
    out = await ApiRawBackend()._search_danbooru('cat', 1, {})
    assert out == {'results': [], 'total': 0}
    assert seen['user-agent'] == UA


def test_booru_client_sends_bot_ua():
    assert BooruClientBase.USER_AGENT == UA
    assert BooruClientBase()._get_headers() == {'User-Agent': UA}


async def test_source_testing_probes_send_bot_ua(monkeypatch):
    seen = []

    def handler(request):
        seen.append(request.headers.get('user-agent'))
        return httpx.Response(200, content=b'x')

    real = httpx.AsyncClient

    def fake(*a, **k):
        return real(transport=httpx.MockTransport(handler), headers=k.get('headers'))

    monkeypatch.setattr(httpx, 'AsyncClient', fake)
    ping = await _step_ping('rule34')
    assert ping['ok'] is True
    preview = await _step_preview('rule34', {}, {'results': [{'preview_url': 'https://x/y.jpg'}]})
    assert preview['ok'] is True
    assert seen == [UA, UA]
