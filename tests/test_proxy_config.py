"""Proxy resolver + transport wiring (MockTransport/monkeypatch only, no real network).

Covers: resolver precedence (settings > env > none), localhost bypass via
NO_PROXY default, explicit proxy kwarg on constructed clients, _check_internet
honoring the proxy with semantics unchanged, and byte-identical direct
behavior on empty config.
"""

import inspect
import os

import httpx
import pytest

import app.config as app_config
from app.config import (
    _DEFAULT_SETTINGS,
    PROXY_NO_PROXY_DEFAULT,
    proxy_client_kwargs,
    resolve_proxy_url,
)
from app.services.settings_ops import _SETTINGS_DIRECT_KEYS
from app.services.tagfetch_helpers import _check_internet
from backends.api_raw import ApiRawBackend

PROXY = 'socks5h://127.0.0.1:2080'

_PROXY_ENV_KEYS = (
    'ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY',
    'all_proxy', 'https_proxy', 'http_proxy',
    'NO_PROXY', 'no_proxy',
)


@pytest.fixture(autouse=True)
def _isolated_proxy_env(monkeypatch):
    """Clear proxy env for hermetic tests; restore direct os.environ writes too."""
    saved = {k: os.environ.get(k) for k in _PROXY_ENV_KEYS}
    for k in _PROXY_ENV_KEYS:
        monkeypatch.delenv(k, raising=False)
    yield
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


# ── Resolver precedence ──

def test_settings_beats_env(monkeypatch):
    monkeypatch.setenv('ALL_PROXY', 'http://other:8080')
    assert resolve_proxy_url({'proxy_url': PROXY}) == PROXY


def test_env_order_all_https_http(monkeypatch):
    monkeypatch.setenv('HTTP_PROXY', 'http://http:8080')
    monkeypatch.setenv('HTTPS_PROXY', 'http://https:8080')
    monkeypatch.setenv('ALL_PROXY', 'http://all:8080')
    assert resolve_proxy_url({}) == 'http://all:8080'
    monkeypatch.delenv('ALL_PROXY')
    assert resolve_proxy_url({}) == 'http://https:8080'
    monkeypatch.delenv('HTTPS_PROXY')
    assert resolve_proxy_url({}) == 'http://http:8080'


def test_env_lowercase_honored(monkeypatch):
    monkeypatch.setenv('https_proxy', 'http://lower:8080')
    assert resolve_proxy_url({}) == 'http://lower:8080'


def test_empty_settings_falls_back_to_env(monkeypatch):
    monkeypatch.setenv('ALL_PROXY', PROXY)
    assert resolve_proxy_url({'proxy_url': ''}) == PROXY
    assert resolve_proxy_url({'proxy_url': '   '}) == PROXY


def test_no_settings_no_env_is_direct():
    assert resolve_proxy_url({}) == ''
    assert resolve_proxy_url({'proxy_url': ''}) == ''


def test_settings_value_stripped():
    assert resolve_proxy_url({'proxy_url': '  ' + PROXY + '\n'}) == PROXY


# ── Localhost bypass ──

def test_no_proxy_default_set_when_proxy_active(monkeypatch):
    monkeypatch.setenv('ALL_PROXY', PROXY)
    assert resolve_proxy_url({}) == PROXY
    assert os.environ.get('NO_PROXY') == PROXY_NO_PROXY_DEFAULT
    assert os.environ.get('no_proxy') == PROXY_NO_PROXY_DEFAULT
    assert 'localhost' in PROXY_NO_PROXY_DEFAULT and '127.0.0.1' in PROXY_NO_PROXY_DEFAULT


def test_no_proxy_user_value_respected(monkeypatch):
    monkeypatch.setenv('ALL_PROXY', PROXY)
    monkeypatch.setenv('NO_PROXY', 'example.com')
    assert resolve_proxy_url({}) == PROXY
    assert os.environ.get('NO_PROXY') == 'example.com'


def test_no_proxy_untouched_when_direct():
    assert resolve_proxy_url({}) == ''
    assert os.environ.get('NO_PROXY') is None
    assert os.environ.get('no_proxy') is None


# ── Client kwargs ──

def test_client_kwargs_carry_proxy():
    assert proxy_client_kwargs({'proxy_url': PROXY}) == {'proxy': PROXY, 'trust_env': True}


def test_empty_config_is_direct_default():
    sig = inspect.signature(httpx.AsyncClient.__init__)
    assert sig.parameters['proxy'].default is None
    assert sig.parameters['trust_env'].default is True
    assert proxy_client_kwargs({'proxy_url': ''}) == {'proxy': None, 'trust_env': True}


# ── Settings plumbing ──

def test_default_settings_has_empty_proxy_url():
    assert _DEFAULT_SETTINGS.get('proxy_url') == ''


def test_proxy_url_is_direct_writable_key():
    assert 'proxy_url' in _SETTINGS_DIRECT_KEYS


# ── Transport wiring (kwargs asserted, responses mocked) ──

def _recording_client_factory(seen, handler):
    real = httpx.AsyncClient

    def fake(*a, **k):
        seen.update(k)
        return real(transport=httpx.MockTransport(handler))

    return fake


async def test_check_internet_honors_proxy_env(monkeypatch):
    seen: dict = {}
    calls: list = []

    def handler(request):
        calls.append(request.url)
        return httpx.Response(200, text='ok')

    monkeypatch.setattr(httpx, 'AsyncClient', _recording_client_factory(seen, handler))
    monkeypatch.setattr(app_config, 'load_settings', lambda: {})
    monkeypatch.setenv('ALL_PROXY', PROXY)
    assert await _check_internet() is True
    assert seen.get('proxy') == PROXY
    assert seen.get('trust_env') is True
    assert len(calls) == 1


async def test_check_internet_settings_proxy_no_env(monkeypatch):
    seen: dict = {}

    def handler(request):
        return httpx.Response(200, text='ok')

    monkeypatch.setattr(httpx, 'AsyncClient', _recording_client_factory(seen, handler))
    monkeypatch.setattr(app_config, 'load_settings', lambda: {'proxy_url': PROXY})
    assert await _check_internet() is True
    assert seen.get('proxy') == PROXY


async def test_check_internet_direct_when_empty(monkeypatch):
    seen: dict = {}

    def handler(request):
        return httpx.Response(200, text='ok')

    monkeypatch.setattr(httpx, 'AsyncClient', _recording_client_factory(seen, handler))
    monkeypatch.setattr(app_config, 'load_settings', lambda: {})
    assert await _check_internet() is True
    assert seen.get('proxy') is None
    assert seen.get('trust_env') is True


async def test_api_raw_client_gets_proxy_kwarg(monkeypatch):
    seen: dict = {}

    def handler(request):
        return httpx.Response(200, json=[{'tags': 'a b', 'file_url': 'http://x/y.jpg', 'preview_url': ''}])

    monkeypatch.setattr(httpx, 'AsyncClient', _recording_client_factory(seen, handler))
    monkeypatch.setattr(app_config, 'load_settings', lambda: {'proxy_url': PROXY})
    out = await ApiRawBackend()._fetch_rule34('abc', 'uid', 'key')
    assert out['tags'] == ['a', 'b']
    assert seen.get('proxy') == PROXY
    assert seen.get('trust_env') is True
