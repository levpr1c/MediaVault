"""Tests for security fixes v1.4.7.2 — _safe_media_path containment.

TDD: vulnerability tests FAIL before the fix (red), all PASS after (green).
Covers C2a (arbitrary file READ via /api/media), C2c (fileinfo leak),
and the read-side of C1.
"""

import os
import subprocess
import tempfile

import httpx
import pytest
from fastapi import HTTPException

from app.config import _safe_media_path
from app.routes import media as media_module

# Captured before any test monkeypatches `httpx.AsyncClient` (which is the same
# attribute `media_module.httpx.AsyncClient` points at).
_RealAsyncClient = httpx.AsyncClient


@pytest.fixture
def media_dir():
    """Create a temp media_dir with known files."""
    with tempfile.TemporaryDirectory() as md:
        img_path = os.path.join(md, 'img.jpg')
        with open(img_path, 'wb') as f:
            f.write(b'fake image data')
        subdir = os.path.join(md, 'subdir')
        os.makedirs(subdir)
        sub_file = os.path.join(subdir, 'nested.png')
        with open(sub_file, 'wb') as f:
            f.write(b'fake nested image')
        yield md, img_path, sub_file


@pytest.fixture
def empty_settings():
    """Settings with empty media_dir and downloads_dir."""
    return {'media_dir': '', 'downloads_dir': ''}


@pytest.fixture
def media_settings(media_dir):
    """Settings with media_dir set and relative downloads_dir."""
    md, _, _ = media_dir
    return {'media_dir': md, 'downloads_dir': 'Downloads'}


# ── Absolute path tests ──


def test_absolute_outside_media_dir_returns_none(media_settings):
    """C2a: absolute path outside media_dir (e.g., /etc/passwd) → None."""
    result = _safe_media_path('/etc/passwd', media_settings)
    assert result is None


def test_absolute_inside_media_dir_returns_path(media_settings, media_dir):
    """Absolute path inside media_dir → resolved path."""
    _, img_path, _ = media_dir
    result = _safe_media_path(img_path, media_settings)
    assert result == os.path.abspath(os.path.realpath(img_path))


def test_absolute_nested_inside_media_dir(media_settings, media_dir):
    """Absolute path to nested file inside media_dir → resolved path."""
    _, _, sub_file = media_dir
    result = _safe_media_path(sub_file, media_settings)
    assert result == os.path.abspath(os.path.realpath(sub_file))


def test_absolute_traversal_returns_none(media_settings, media_dir):
    """Absolute path that traverses outside media_dir → None."""
    md, _, _ = media_dir
    traversal = os.path.join(md, '..', '..', '..', 'etc', 'passwd')
    result = _safe_media_path(traversal, media_settings)
    assert result is None


# ── Relative path tests ──


def test_relative_inside_media_dir(media_settings, media_dir):
    """Relative path inside media_dir → resolved path."""
    md, _, _ = media_dir
    result = _safe_media_path('img.jpg', media_settings)
    expected = os.path.abspath(os.path.realpath(os.path.join(md, 'img.jpg')))
    assert result == expected


def test_relative_nested_inside_media_dir(media_settings, media_dir):
    """Relative nested path inside media_dir → resolved path."""
    md, _, _ = media_dir
    result = _safe_media_path('subdir/nested.png', media_settings)
    expected = os.path.abspath(os.path.realpath(os.path.join(md, 'subdir/nested.png')))
    assert result == expected


def test_relative_traversal_returns_none(media_settings):
    """Path traversal (../../secret) → None."""
    result = _safe_media_path('../../secret', media_settings)
    assert result is None


def test_relative_nonexistent_returns_none(media_settings):
    """Relative path to nonexistent file → None."""
    result = _safe_media_path('nonexistent.jpg', media_settings)
    assert result is None


# ── Empty media_dir tests (the C2a/C1 vulnerability) ──


def test_empty_media_dir_absolute_path_returns_none(empty_settings):
    """C2a: empty media_dir + absolute path to existing file → None."""
    result = _safe_media_path('/etc/passwd', empty_settings)
    assert result is None


def test_empty_media_dir_relative_path_returns_none(empty_settings):
    """C2a: empty media_dir + relative path → None."""
    result = _safe_media_path('img.jpg', empty_settings)
    assert result is None


# ── Downloads dir as additional root ──


def test_absolute_downloads_dir_resolves(empty_settings):
    """Absolute downloads_dir is a separate root → path resolves."""
    with tempfile.TemporaryDirectory() as dl_dir:
        nhentai_dir = os.path.join(dl_dir, 'nhentai')
        os.makedirs(nhentai_dir)
        x_path = os.path.join(nhentai_dir, 'x.jpg')
        with open(x_path, 'wb') as f:
            f.write(b'fake nhentai')

        settings = dict(empty_settings)
        settings['downloads_dir'] = dl_dir
        result = _safe_media_path(x_path, settings, allow_restricted=True)
        assert result == os.path.abspath(os.path.realpath(x_path))


def test_relative_downloads_dir_with_media_dir(media_settings, media_dir):
    """Relative downloads_dir joined with media_dir is a root → path resolves."""
    md, _, _ = media_dir
    dl_dir = os.path.join(md, 'Downloads', 'nhentai')
    os.makedirs(dl_dir)
    x_path = os.path.join(dl_dir, 'x.jpg')
    with open(x_path, 'wb') as f:
        f.write(b'fake nhentai')

    result = _safe_media_path(x_path, media_settings, allow_restricted=True)
    assert result == os.path.abspath(os.path.realpath(x_path))


# ── Restricted folders ──


def test_restricted_path_blocked_by_default(media_settings, media_dir):
    """Path containing 'nhentai' is blocked unless allow_restricted=True."""
    md, _, _ = media_dir
    nhentai_dir = os.path.join(md, 'nhentai')
    os.makedirs(nhentai_dir)
    x_path = os.path.join(nhentai_dir, 'x.jpg')
    with open(x_path, 'wb') as f:
        f.write(b'fake')

    result = _safe_media_path(x_path, media_settings)
    assert result is None


def test_restricted_path_allowed_with_flag(media_settings, media_dir):
    """Path containing 'nhentai' resolves with allow_restricted=True."""
    md, _, _ = media_dir
    nhentai_dir = os.path.join(md, 'nhentai')
    os.makedirs(nhentai_dir)
    x_path = os.path.join(nhentai_dir, 'x.jpg')
    with open(x_path, 'wb') as f:
        f.write(b'fake')

    result = _safe_media_path(x_path, media_settings, allow_restricted=True)
    assert result == os.path.abspath(os.path.realpath(x_path))


# ── allowed_roots parameter ──


def test_allowed_roots_adds_root(empty_settings):
    """allowed_roots adds additional roots beyond media_dir/downloads_dir."""
    with tempfile.TemporaryDirectory() as extra_root:
        x_path = os.path.join(extra_root, 'x.jpg')
        with open(x_path, 'wb') as f:
            f.write(b'fake')

        result = _safe_media_path(x_path, empty_settings, allowed_roots=[extra_root])
        assert result == os.path.abspath(os.path.realpath(x_path))


# ── settings=None default ──


def test_settings_none_loads_settings(empty_settings, monkeypatch):
    """settings=None → load_settings() is called."""
    import app.config as _cfg

    monkeypatch.setattr(_cfg, 'load_settings', lambda: empty_settings)
    result = _safe_media_path('/etc/passwd')
    assert result is None


# ── SSRF hardening (R1b) ────────────────────────────────────────────────


@pytest.mark.parametrize(
    'ip,expected',
    [
        ('127.0.0.1', True),
        ('10.0.0.1', True),
        ('192.168.1.1', True),
        ('172.16.0.1', True),
        ('169.254.1.1', True),
        ('169.254.169.254', True),
        # Shared address space (CGNAT): `is_private` is False for this range,
        # which is exactly how the old hand-picked predicate leaked it.
        ('100.64.0.1', True),
        ('0.0.0.0', True),
        ('192.0.0.1', True),
        ('198.18.0.1', True),
        ('192.0.2.1', True),
        # Multicast: Python reports `is_global == True` for 224.0.0.1, so the
        # guard checks `is_multicast` explicitly.
        ('224.0.0.1', True),
        ('::1', True),
        ('fd00::1', True),
        ('fe80::1', True),
        ('::ffff:127.0.0.1', True),
        # Not an address at all → fail closed.
        ('not-an-ip', True),
        ('', True),
        ('8.8.8.8', False),
        ('1.1.1.1', False),
    ],
)
def test_is_private_ip(ip, expected):
    """_is_private_ip rejects everything not globally routable (`not is_global`)."""
    assert media_module._is_private_ip(ip) is expected


async def test_shared_address_space_blocked(monkeypatch):
    """CGNAT 100.64.0.0/10 must be blocked before any network call."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['100.64.0.1'])
    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://cgnat.example.com/image.jpg')


async def test_resolve_host_returns_ips(monkeypatch):
    """_resolve_host wraps socket.getaddrinfo and returns IP strings."""
    monkeypatch.setattr(media_module.socket, 'getaddrinfo', lambda host, port: [(2, 1, 6, '', ('93.184.216.34', 0))])
    result = media_module._resolve_host('example.com')
    assert result == ['93.184.216.34']


async def test_resolve_host_gaierror_returns_empty(monkeypatch):
    """_resolve_host returns [] on socket.gaierror."""

    def _raise_gaierror(host, port):
        raise media_module.socket.gaierror('NXDOMAIN')

    monkeypatch.setattr(media_module.socket, 'getaddrinfo', _raise_gaierror)
    result = media_module._resolve_host('nonexistent.invalid')
    assert result == []


async def test_ssrf_loopback_blocked(monkeypatch):
    """R1b: loopback IP is blocked before any network call."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['127.0.0.1'])
    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://127.0.0.1:5050/poc.png')


async def test_ssrf_private_ip_blocked(monkeypatch):
    """R1b: private RFC1918 IP is blocked."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['10.0.0.1'])
    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://internal.corp/image.png')


async def test_ssrf_link_local_blocked(monkeypatch):
    """R1b: link-local (169.254.x.x) IP is blocked — AWS metadata endpoint."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['169.254.169.254'])
    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://169.254.169.254/latest/meta-data/')


async def test_ssrf_ipv6_loopback_blocked(monkeypatch):
    """R1b: IPv6 loopback is blocked."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['::1'])
    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://[::1]/secret')


class _FakeStream:
    """Async context manager standing in for httpx's ``client.stream(...)``."""

    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, *exc):
        await self._response.aclose()
        return False


async def test_ssrf_redirect_to_private_blocked(monkeypatch):
    """R1b: redirect (302) to private IP is blocked after re-resolution."""
    call_count = [0]

    def fake_resolve(hostname):
        call_count[0] += 1
        if call_count[0] == 1:
            return ['93.184.216.34']  # public first hop
        return ['169.254.169.254']  # link-local second hop (blocked)

    monkeypatch.setattr(media_module, '_resolve_host', fake_resolve)

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url, headers=None):
            return _FakeStream(
                httpx.Response(
                    302,
                    headers={'location': 'http://169.254.169.254/latest/meta-data/'},
                )
            )

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)

    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://cdn.example.com/redirect')


async def test_ssrf_public_ip_allowed(monkeypatch):
    """Public IP is allowed through — CDN feature stays alive."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['93.184.216.34'])

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url, headers=None):
            return _FakeStream(httpx.Response(200, content=b'OK', headers={'content-type': 'image/jpeg'}))

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)

    resp = await media_module._proxy_with_retry('http://cdn.example.com/image.jpg')
    assert resp.status_code == 200


async def test_ssrf_blocked_address_no_retry(monkeypatch):
    """_BlockedAddressError is NOT retried — deterministic block."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['127.0.0.1'])

    call_count = [0]

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url, headers=None):
            call_count[0] += 1
            return _FakeStream(httpx.Response(200))

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)

    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://127.0.0.1/secret')
    # Client.get must NOT have been called — block happens before any request
    assert call_count[0] == 0


async def test_ssrf_too_many_redirects(monkeypatch):
    """Exceeding _MAX_REDIRECTS (5) raises _BlockedAddressError."""
    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['93.184.216.34'])

    redirect_count = [0]

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        def stream(self, method, url, headers=None):
            redirect_count[0] += 1
            return _FakeStream(
                httpx.Response(
                    302,
                    headers={'location': f'http://cdn.example.com/redirect{redirect_count[0]}'},
                )
            )

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)

    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://cdn.example.com/start')
    # Should have attempted _MAX_REDIRECTS + 1 = 6 fetches before giving up
    assert redirect_count[0] == 6


# ── External media proxy: bounded buffering (never the whole upstream) ───


def _mock_client_factory(handler):
    """Patch target for ``media_module.httpx.AsyncClient`` backed by a MockTransport.

    ``media_module.httpx`` IS the httpx module, so the real class must be kept
    aside before monkeypatching that attribute — otherwise this factory calls
    itself.
    """
    real_client = _RealAsyncClient

    def factory(*args, **kwargs):
        kwargs['transport'] = httpx.MockTransport(handler)
        return real_client(*args, **kwargs)

    return factory


async def test_external_proxy_stream_is_bounded(monkeypatch):
    """A 50 MiB upstream body is streamed: the proxy returns <= 10 MiB, not 50."""
    chunk = b'\0' * (1024 * 1024)
    produced = [0]

    async def body():
        for _ in range(50):
            produced[0] += len(chunk)
            yield chunk

    def handler(request):
        return httpx.Response(200, headers={'content-type': 'image/jpeg'}, content=body())

    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['93.184.216.34'])
    monkeypatch.setattr(media_module.httpx, 'AsyncClient', _mock_client_factory(handler))

    resp = await media_module._proxy_external('https://cdn.donmai.us/huge.jpg', False)

    assert resp.status_code == 200
    assert len(resp.body) <= media_module._EXTERNAL_PROXY_MAX_BYTES
    assert len(resp.body) == media_module._EXTERNAL_PROXY_MAX_BYTES
    # The read stopped at the cap: at most one chunk was pulled past it.
    assert produced[0] <= media_module._EXTERNAL_PROXY_MAX_BYTES + len(chunk)
    assert produced[0] < 50 * len(chunk)


async def test_external_proxy_refuses_declared_oversize(monkeypatch):
    """Declared Content-Length above the cap → 502 before a single body byte is read."""
    produced = [0]

    async def body():
        produced[0] += 1
        yield b'\0' * 1024

    def handler(request):
        return httpx.Response(
            200,
            headers={'content-type': 'image/jpeg', 'content-length': str(50 * 1024 * 1024)},
            content=body(),
        )

    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['93.184.216.34'])
    monkeypatch.setattr(media_module.httpx, 'AsyncClient', _mock_client_factory(handler))

    with pytest.raises(HTTPException) as excinfo:
        await media_module._proxy_external('https://cdn.donmai.us/huge.jpg', False)

    assert excinfo.value.status_code == 502
    assert produced[0] == 0


async def test_external_proxy_head_keeps_shape(monkeypatch):
    """HEAD still answers empty body + Content-Length, now derived from the bounded read."""
    chunk = b'\0' * (1024 * 1024)

    async def body():
        for _ in range(50):
            yield chunk

    def handler(request):
        return httpx.Response(200, headers={'content-type': 'image/jpeg'}, content=body())

    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['93.184.216.34'])
    monkeypatch.setattr(media_module.httpx, 'AsyncClient', _mock_client_factory(handler))

    resp = await media_module._proxy_external('https://cdn.donmai.us/huge.jpg', True)

    assert resp.status_code == 200
    assert resp.body == b''
    assert resp.headers['content-length'] == str(media_module._EXTERNAL_PROXY_MAX_BYTES)


async def test_external_proxy_small_body_passes_through(monkeypatch):
    """Happy path: a body under the cap is relayed byte-for-byte."""
    payload = b'\xff\xd8' + b'jpeg' * 1024

    def handler(request):
        return httpx.Response(
            200,
            headers={'content-type': 'image/jpeg', 'content-length': str(len(payload))},
            content=payload,
        )

    monkeypatch.setattr(media_module, '_resolve_host', lambda hostname: ['93.184.216.34'])
    monkeypatch.setattr(media_module.httpx, 'AsyncClient', _mock_client_factory(handler))

    resp = await media_module._proxy_external('https://cdn.donmai.us/small.jpg', False)

    assert resp.status_code == 200
    assert resp.body == payload
    assert resp.headers['content-type'] == 'image/jpeg'


# ── C1: /api/remove-duplicates path containment ──


def test_remove_duplicates_blocked_outside_roots(auth_client, tmp_path):
    """C1: absolute path outside media_dir → file NOT deleted, removed == 0."""
    outside_file = tmp_path / 'outside.txt'
    outside_file.write_text('should not be deleted')

    resp = auth_client.post('/api/remove-duplicates', json={'paths': [str(outside_file)]})
    assert resp.status_code == 200
    data = resp.json()
    assert data['ok'] is True
    assert data['removed'] == 0
    assert outside_file.exists(), 'File outside allowed roots must NOT be deleted'


def test_remove_duplicates_blocked_traversal(auth_client, tmp_path, monkeypatch):
    """C1: path traversal (../) → file NOT deleted, removed == 0."""
    # Create a media_dir with a file, then try to traverse out
    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    secret_file = tmp_path / 'secret.txt'
    secret_file.write_text('top secret')

    import app.state as _state

    original = _state.settings.get('media_dir', '')
    _state.settings['media_dir'] = str(media_dir)
    try:
        traversal_path = os.path.join(str(media_dir), '..', 'secret.txt')
        resp = auth_client.post('/api/remove-duplicates', json={'paths': [traversal_path]})
        assert resp.status_code == 200
        data = resp.json()
        assert data['ok'] is True
        assert data['removed'] == 0
        assert secret_file.exists(), 'Traversed file must NOT be deleted'
    finally:
        _state.settings['media_dir'] = original


def test_remove_duplicates_ok_inside(auth_client, tmp_path):
    """File inside media_dir → deleted, removed == 1."""
    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    inside_file = media_dir / 'inside.txt'
    inside_file.write_text('should be deleted')

    import app.state as _state

    original = _state.settings.get('media_dir', '')
    _state.settings['media_dir'] = str(media_dir)
    try:
        resp = auth_client.post('/api/remove-duplicates', json={'paths': [str(inside_file)]})
        assert resp.status_code == 200
        data = resp.json()
        assert data['ok'] is True
        assert data['removed'] == 1
        assert not inside_file.exists(), 'File inside allowed roots must be deleted'
    finally:
        _state.settings['media_dir'] = original


def test_remove_duplicates_mixed_paths(auth_client, tmp_path):
    """Mixed paths: inside deleted, outside blocked, removed count accurate."""
    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    inside_file = media_dir / 'inside.txt'
    inside_file.write_text('delete me')
    outside_file = tmp_path / 'outside.txt'
    outside_file.write_text('keep me')

    import app.state as _state

    original = _state.settings.get('media_dir', '')
    _state.settings['media_dir'] = str(media_dir)
    try:
        resp = auth_client.post('/api/remove-duplicates', json={'paths': [str(inside_file), str(outside_file)]})
        assert resp.status_code == 200
        data = resp.json()
        assert data['ok'] is True
        assert data['removed'] == 1
        assert not inside_file.exists(), 'Inside file must be deleted'
        assert outside_file.exists(), 'Outside file must NOT be deleted'
    finally:
        _state.settings['media_dir'] = original


# ── C2b: /thumbs/{filename:path} containment + auth ────────────────────


def _url_encode_traversal(path: str) -> str:
    """URL-encode a path to bypass httpx's path normalization.

    httpx.Request normalizes '..' segments, so a literal '../../etc/hostname'
    would never reach the ASGI app. Encoding each '.' and '/' preserves the
    traversal through the TestClient so the route handler sees it.
    """
    return path.replace('%', '%25').replace('.', '%2e').replace('/', '%2f')


def test_thumbs_traversal(client):
    """C2b: path traversal → 404 (containment), indistinguishable from missing file."""
    encoded = _url_encode_traversal('../../../etc/hostname')
    resp = client.get(f'/thumbs/{encoded}')
    assert resp.status_code == 404


def test_thumbs_auth_ok(app, auth_client):
    """Authenticated user gets 200 with file content for a real thumb."""
    media_dir = app.state.settings['media_dir']
    thumbs_dir = os.path.join(media_dir, 'thumbs')
    thumb_path = os.path.join(thumbs_dir, 'real_thumb.jpg')
    with open(thumb_path, 'wb') as f:
        f.write(b'fake thumb content')

    resp = auth_client.get('/thumbs/real_thumb.jpg')
    assert resp.status_code == 200
    assert resp.content == b'fake thumb content'


def test_thumbs_unauth_denied(app, client):
    """Unauthenticated user gets 401 on a REAL thumb file (exists in thumbs_dir)."""
    media_dir = app.state.settings['media_dir']
    thumbs_dir = os.path.join(media_dir, 'thumbs')
    thumb_path = os.path.join(thumbs_dir, 'auth_required.jpg')
    with open(thumb_path, 'wb') as f:
        f.write(b'secret thumb')

    resp = client.get('/thumbs/auth_required.jpg')
    assert resp.status_code == 401


def test_thumbs_zero_users_allowed(app, client, monkeypatch):
    """Zero-user mode: auto-auth preserved → real thumb 200, traversal 404."""
    import app.auth as auth_module

    async def _fake_has_users():
        return False

    monkeypatch.setattr(auth_module, '_has_users', _fake_has_users)

    media_dir = app.state.settings['media_dir']
    thumbs_dir = os.path.join(media_dir, 'thumbs')
    thumb_path = os.path.join(thumbs_dir, 'zero_user_thumb.jpg')
    with open(thumb_path, 'wb') as f:
        f.write(b'zero user thumb')

    # Real thumb → 200 (auto-auth when no users)
    resp = client.get('/thumbs/zero_user_thumb.jpg')
    assert resp.status_code == 200
    assert resp.content == b'zero user thumb'

    # Traversal → 404 (containment still active even in zero-user mode)
    encoded = _url_encode_traversal('../../../etc/hostname')
    resp = client.get(f'/thumbs/{encoded}')
    assert resp.status_code == 404


# ── R4 — event-loop block in dedup.py (_compute_dhash off the loop) ─────


async def test_find_duplicates_threaded(monkeypatch, tmp_path):
    """R4: _compute_dhash must run in a worker thread, not the event-loop thread.

    Direct call (not TestClient) so the route runs on the test's main-thread
    event loop: an inline `_compute_dhash(full)` would execute on the main
    thread and fail the assertion. `asyncio.to_thread` dispatches to the
    default executor → a non-main worker thread.
    """
    import threading

    from sqlalchemy import text

    import app.state as _state
    from app.database import get_async_session
    from app.routes import dedup as dedup_module

    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    img = media_dir / 'img1.jpg'
    img.write_bytes(b'fake image data')

    original = _state.settings['media_dir']
    _state.settings['media_dir'] = str(media_dir)
    try:
        async with get_async_session() as session:
            await session.execute(
                text(
                    "INSERT OR IGNORE INTO files (path, name, type, size, phash) VALUES (:path, :name, 'image', 10, '')"
                ),
                {'path': 'img1.jpg', 'name': 'img1.jpg'},
            )
            await session.commit()

        threads = []

        def fake_dhash(full):
            threads.append(threading.current_thread())
            return 'deadbeef'

        monkeypatch.setattr(dedup_module, '_compute_dhash', fake_dhash)

        resp = await dedup_module.api_find_duplicates(None, None)

        assert resp['ok'] is True
        assert resp['computed'] >= 1, '_compute_dhash was never invoked'
        assert threads, '_compute_dhash was never invoked'
        assert all(t is not threading.main_thread() for t in threads), (
            '_compute_dhash must run via asyncio.to_thread (worker thread), not inline'
        )
    finally:
        _state.settings['media_dir'] = original


# ── R5 — TOCTOU in api_remove_duplicates (stat / re-stat guard) ──────────


def test_toctou_recheck(auth_client, tmp_path, monkeypatch):
    """R5: file whose (ino,size,mtime) changes between stat and remove → NOT deleted.

    The target file's 2nd Python-level os.stat call is the route's pre-remove
    stat (1st is _safe_media_path's os.path.exists). Returning a mutated stat
    (different size + mtime) on that call simulates a same-name swap between
    the two stats → the route must skip deletion AND keep the DB row.
    """
    import sqlite3

    import app.state as _state
    from app.config import _DB_PATH
    from app.routes import dedup as dedup_module

    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    target = media_dir / 'dup.jpg'
    target.write_bytes(b'fake dup content')

    original = _state.settings['media_dir']
    _state.settings['media_dir'] = str(media_dir)
    try:
        with sqlite3.connect(_DB_PATH) as conn:
            conn.execute(
                "INSERT OR IGNORE INTO files (path, name, type, size, phash) VALUES (?, ?, 'image', 10, '')",
                [str(target), 'dup.jpg'],
            )

        real_stat = os.stat
        per_path = {}

        def _mutated(st):
            return os.stat_result(
                (
                    st.st_mode,
                    st.st_ino,
                    st.st_dev,
                    st.st_nlink,
                    st.st_uid,
                    st.st_gid,
                    st.st_size + 7,
                    st.st_atime,
                    st.st_mtime + 1234.0,
                    st.st_ctime,
                )
            )

        def fake_stat(path, *args, **kwargs):
            # *args/**kwargs forwarded: os.stat is called with follow_symlinks
            # by pathlib/pytest internals, not just by the route.
            st = real_stat(path, *args, **kwargs)
            key = os.path.abspath(str(path))
            n = per_path.get(key, 0) + 1
            per_path[key] = n
            # 2nd stat on the target = the route's pre-remove stat.
            return _mutated(st) if n == 2 else st

        monkeypatch.setattr(dedup_module.os, 'stat', fake_stat)

        resp = auth_client.post('/api/remove-duplicates', json={'paths': [str(target)]})
        assert resp.status_code == 200
        data = resp.json()
        assert data['ok'] is True
        assert data['removed'] == 0

        assert target.exists(), 'File must NOT be deleted on stat mismatch'
        with sqlite3.connect(_DB_PATH) as conn:
            row = conn.execute('SELECT COUNT(*) FROM files WHERE path = ?', [str(target)]).fetchone()
        assert row[0] == 1, 'DB row must NOT be deleted on stat mismatch'
    finally:
        _state.settings['media_dir'] = original


# ── R8 — str(exc) leak from unhandled exception handlers ─────────────────


def _make_request(path='/api/test'):
    """Minimal Starlette Request with enough scope for the two handlers."""
    from starlette.requests import Request

    return Request(
        {
            'type': 'http',
            'asgi': {'version': '3.0'},
            'http_version': '1.1',
            'method': 'GET',
            'scheme': 'http',
            'path': path,
            'raw_path': path.encode(),
            'query_string': b'',
            'root_path': '',
            'headers': [],
            'server': ('testserver', 80),
            'client': ('127.0.0.1', 12345),
            'session': {},
        }
    )


def _exception_handlers(app):
    return [app.exception_handlers[Exception]]


async def test_error_no_leak_info(app, monkeypatch):
    """R8: handler hides str(exc) when LOG_LEVEL != 'debug'."""
    import json

    import app.helpers as helpers

    monkeypatch.setattr(helpers, 'LOG_LEVEL', 'info')

    request = _make_request('/api/leak')
    for handler in _exception_handlers(app):
        resp = await handler(request, ValueError('secret'))
        assert resp.status_code == 500
        body = json.loads(resp.body.decode())
        assert body == {'error': 'internal_error'}
        assert 'secret' not in resp.body.decode()


async def test_error_detail_debug(app, monkeypatch):
    """R8/F-19: even in debug mode, /api/ handler never leaks str(exc).

    F-19 remediation: the debug-mode leak was removed — the client always gets
    the generic 'internal_error'; the real exception goes to the log only.
    """
    import json

    import app.helpers as helpers

    monkeypatch.setattr(helpers, 'LOG_LEVEL', 'debug')

    request = _make_request('/api/leak')
    for handler in _exception_handlers(app):
        resp = await handler(request, ValueError('secret'))
        assert resp.status_code == 500
        body = json.loads(resp.body.decode())
        assert body == {'error': 'internal_error'}
        assert 'secret' not in resp.body.decode()


async def test_error_traceback_logged(app, caplog):
    """F-19: the real exception + traceback go to the log, never the client."""
    import json

    request = _make_request('/api/leak')
    with caplog.at_level('ERROR', logger='mediavault'):
        for handler in _exception_handlers(app):
            resp = await handler(request, ValueError('secret'))
            assert resp.status_code == 500
            body = json.loads(resp.body.decode())
            assert body == {'error': 'internal_error'}
            assert 'secret' not in resp.body.decode()
    assert any('secret' in r.message for r in caplog.records), (
        'the exception detail must be present in the log'
    )


# ── R9 — non-constant-time token comparison in /metrics ──────────────────


def test_metrics_token_constant_time(monkeypatch):
    """R9: Bearer token comparison must go through hmac.compare_digest.

    `_authorized` behavior is the same either way; the recorder proves the
    comparison primitive is hmac.compare_digest (bytes args) and not a plain
    `==`. Empty token short-circuits before any comparison (allowed).
    """
    import hmac as _hmac

    from starlette.requests import Request

    import app.routes.metrics as metrics_module

    monkeypatch.setattr(metrics_module, 'load_settings', lambda: {'metrics_token': 'sekret'})

    calls = []
    real_digest = _hmac.compare_digest

    def recording_digest(a, b):
        calls.append((a, b))
        return real_digest(a, b)

    # Ensure metrics.py's `hmac` reference exists and its compare_digest is
    # observable. Before the fix the attribute is absent (created here) and
    # `_authorized` never calls it → `calls` stays empty → test fails.
    monkeypatch.setattr(metrics_module, 'hmac', _hmac, raising=False)
    monkeypatch.setattr(metrics_module.hmac, 'compare_digest', recording_digest)

    def make_request(token):
        return Request(
            {
                'type': 'http',
                'asgi': {'version': '3.0'},
                'http_version': '1.1',
                'method': 'GET',
                'scheme': 'http',
                'path': '/metrics',
                'raw_path': b'/metrics',
                'query_string': b'',
                'root_path': '',
                'headers': [(b'authorization', f'Bearer {token}'.encode())] if token else [],
                'server': ('testserver', 80),
                'client': ('127.0.0.1', 12345),
                'session': {},
            }
        )

    assert metrics_module._authorized(make_request('sekret')) is True
    assert metrics_module._authorized(make_request('wrong')) is False
    assert metrics_module._authorized(make_request('')) is False
    assert metrics_module._authorized(make_request('sekretX')) is False
    assert metrics_module._authorized(make_request('Xsekret')) is False

    assert calls, 'hmac.compare_digest must be the token comparison primitive'
    assert all(isinstance(a, bytes) and isinstance(b, bytes) for a, b in calls), (
        'compare_digest must receive encoded bytes (token.encode(), expected.encode())'
    )


# ── R6 — SessionMiddleware https_only из настроек ───────────────────────


def _session_https_only(app):
    """Return the https_only option of the app's session middleware.

    Version-robust: starlette 1.3.1 stores middleware kwargs on
    `starlette.middleware.Middleware.kwargs`; older starlette exposed them as
    `.options`. Returns None when the middleware is absent.

    The transport is server-side since pass 1c-1 (`app.session_server`), so both
    the legacy `SessionMiddleware` and its replacement are accepted here: the
    option being asserted is the same one in both.
    """
    from starlette.middleware.sessions import SessionMiddleware

    from app.session_server import ServerSessionMiddleware

    for entry in app.user_middleware:
        if getattr(entry, 'cls', None) in (SessionMiddleware, ServerSessionMiddleware):
            kwargs = getattr(entry, 'kwargs', None) or {}
            options = getattr(entry, 'options', None) or {}
            return {**kwargs, **options}.get('https_only', False)
    return None


def test_session_https_only_default(app):
    """R6: default settings → SessionMiddleware https_only stays False.

    The conftest settings dict has no `session_https_only` key, so this
    exercises the `bool(s.get('session_https_only', False))` default path.
    """
    assert _session_https_only(app) is False


def test_session_https_only_enabled(app):
    """R6: settings {'session_https_only': True} → middleware https_only True.

    Starlette 1.3.1's SessionMiddleware does NOT refuse to set the cookie over
    plain http — `https_only` appends the `Secure` attribute so a compliant
    browser refuses to send the cookie over http. The behavioral check asserts
    the login response's Set-Cookie carries `secure` over http.
    """
    from fastapi.testclient import TestClient

    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        settings = dict(app.state.settings)
        settings['session_https_only'] = True
        secure_app = create_app(settings=settings)

        # Wiring proof: the option must be read from settings (red before fix).
        assert _session_https_only(secure_app) is True

        # Behavioral proof: cookie must carry the Secure flag over plain http.
        with TestClient(secure_app) as c:
            resp = c.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
            assert resp.status_code == 200
            set_cookie = resp.headers.get('set-cookie', '').lower()
            assert 'session=' in set_cookie, 'login must persist a session cookie'
            assert 'secure' in set_cookie, 'https_only=True must mark the session cookie Secure over plain http'
    finally:
        _state.settings = original_settings


def test_session_https_only_public_default(app):
    """F-9: deployment=public (no explicit session_https_only) → https_only True."""
    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        settings = dict(app.state.settings)
        settings['deployment'] = 'public'
        settings.pop('session_https_only', None)
        public_app = create_app(settings=settings)
        assert _session_https_only(public_app) is True
    finally:
        _state.settings = original_settings


def test_session_https_only_personal_default(app):
    """F-9: deployment=personal (no explicit session_https_only) → https_only False."""
    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        settings = dict(app.state.settings)
        settings['deployment'] = 'personal'
        settings.pop('session_https_only', None)
        personal_app = create_app(settings=settings)
        assert _session_https_only(personal_app) is False
    finally:
        _state.settings = original_settings


def test_session_https_only_explicit_overrides_public(app):
    """F-9: explicit session_https_only=False wins over deployment=public."""
    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        settings = dict(app.state.settings)
        settings['deployment'] = 'public'
        settings['session_https_only'] = False
        app2 = create_app(settings=settings)
        assert _session_https_only(app2) is False
    finally:
        _state.settings = original_settings


# ── F-9 (real path): the DERIVED default survives load_settings ───────────
#
# The four tests above hand `create_app` a dict with the key missing, which is
# the branch `__init__.py` was written for. In production that branch was dead:
# `load_settings()` did `setdefault('session_https_only', False)`, so the key was
# ALWAYS present and a public deployment never carried `Secure`. These tests go
# through the settings FILE, i.e. the path that actually runs.


def _csrf_https_only(app):
    """Return the https_only option of the app's CSRF middleware (None if absent)."""
    from app.csrf import CsrfMiddleware

    for entry in app.user_middleware:
        if getattr(entry, 'cls', None) is CsrfMiddleware:
            kwargs = getattr(entry, 'kwargs', None) or {}
            options = getattr(entry, 'options', None) or {}
            return {**kwargs, **options}.get('https_only', False)
    return None


@pytest.fixture
def settings_file_writer():
    """Write the shared `settings.json` and restore it afterwards.

    `load_settings` keys its 5 s cache on the file mtime, so a rewrite
    invalidates it without poking the private cache.
    """
    import json

    import app.config as _cfg

    path = _cfg.SETTINGS_FILE
    existed = os.path.exists(path)
    original = None
    if existed:
        with open(path) as f:
            original = f.read()

    def write(overrides):
        import app.state as _state

        payload = {k: v for k, v in _state.settings.items() if k != 'session_https_only'}
        payload.update(overrides)
        with open(path, 'w') as f:
            json.dump(payload, f)
        return _cfg.load_settings()

    yield write

    if existed:
        with open(path, 'w') as f:
            f.write(original)
    elif os.path.exists(path):
        os.remove(path)
    _cfg._settings_cache = None


def test_public_deployment_derives_secure_session_and_csrf_cookies(app, settings_file_writer):
    """deployment=public + no explicit key → Secure on BOTH cookies (file path)."""
    from fastapi.testclient import TestClient

    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        loaded = settings_file_writer({'deployment': 'public'})
        assert loaded['session_https_only'] is True, 'load_settings must derive the default from deployment'

        public_app = create_app(settings=loaded)
        assert _session_https_only(public_app) is True
        assert _csrf_https_only(public_app) is True

        with TestClient(public_app) as c:
            resp = c.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
            assert resp.status_code == 200
            cookies = [h.lower() for h in resp.headers.get_list('set-cookie')]
            session_cookie = next(h for h in cookies if h.startswith('session='))
            csrf_cookie = next(h for h in cookies if h.startswith('csrf='))
            assert 'secure' in session_cookie, 'public deployment must mark the session cookie Secure'
            assert 'secure' in csrf_cookie, 'public deployment must mark the csrf cookie Secure'
    finally:
        _state.settings = original_settings


def test_personal_deployment_keeps_cookies_insecure(app, settings_file_writer):
    """deployment=personal + no explicit key → no Secure on either cookie."""
    from fastapi.testclient import TestClient

    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        loaded = settings_file_writer({'deployment': 'personal'})
        assert loaded['session_https_only'] is False

        personal_app = create_app(settings=loaded)
        assert _session_https_only(personal_app) is False
        assert _csrf_https_only(personal_app) is False

        with TestClient(personal_app) as c:
            resp = c.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
            assert resp.status_code == 200
            cookies = [h.lower() for h in resp.headers.get_list('set-cookie')]
            session_cookie = next(h for h in cookies if h.startswith('session='))
            csrf_cookie = next(h for h in cookies if h.startswith('csrf='))
            assert 'secure' not in session_cookie
            assert 'secure' not in csrf_cookie
    finally:
        _state.settings = original_settings


def test_explicit_false_in_settings_file_overrides_public(app, settings_file_writer):
    """Explicit `session_https_only: false` on disk wins over deployment=public."""
    import app.state as _state
    from app import create_app

    original_settings = _state.settings
    try:
        loaded = settings_file_writer({'deployment': 'public', 'session_https_only': False})
        assert loaded['session_https_only'] is False

        public_app = create_app(settings=loaded)
        assert _session_https_only(public_app) is False
        assert _csrf_https_only(public_app) is False
    finally:
        _state.settings = original_settings


def test_setup_public_deployment_persists_consistent_flag(app, settings_file_writer, monkeypatch):
    """`/setup` is the ONLY path that creates a public deployment — and it saves
    the whole loaded dict. The flag must be recomputed for the deployment the
    user just chose, not frozen at the 'personal' default it was loaded with.
    """
    import json

    from fastapi.testclient import TestClient

    import app.auth as _auth
    import app.config as _cfg
    import app.routes.misc as _misc
    import app.services.setup_ops as _setup_ops
    import app.state as _state
    from app import create_app

    class _Result:
        rowcount = 1

        def fetchone(self):
            return None

    class _Session:
        async def execute(self, *args, **kwargs):
            return _Result()

        async def commit(self):
            return None

    class _Ctx:
        async def __aenter__(self):
            return _Session()

        async def __aexit__(self, *exc_info):
            return False

    async def _no_users():
        return False

    # The shared temp DB already has users, so the real /setup would answer
    # `already_setup`. Both the user-table read/write and the cache reset are
    # faked; nothing else in the handler touches the DB.
    monkeypatch.setattr(_misc, 'get_async_session', lambda: _Ctx())
    monkeypatch.setattr(_setup_ops, 'get_async_session', lambda: _Ctx())
    monkeypatch.setattr(_auth, '_has_users', _no_users)
    monkeypatch.setattr(_auth, '_invalidate_users_cache', lambda: None)

    original_settings = _state.settings
    try:
        settings_file_writer({'deployment': 'personal'})
        setup_app = create_app(settings=_cfg.load_settings())
        with TestClient(setup_app) as c:
            resp = c.post('/setup', json={
                'username': 'godsetup',
                'password': 'setup-pass-1',
                'deployment': 'public',
            })
        assert resp.status_code == 200, resp.text

        with open(_cfg.SETTINGS_FILE) as f:
            on_disk = json.load(f)
        assert on_disk['deployment'] == 'public'
        assert on_disk['session_https_only'] is True, (
            'setup must persist the flag derived from the chosen deployment'
        )

        secure_app = create_app(settings=_cfg.load_settings())
        assert _session_https_only(secure_app) is True
        assert _csrf_https_only(secure_app) is True
    finally:
        _state.settings = original_settings


def test_deployment_change_via_settings_api_rederives_flag(app, settings_file_writer):
    """`POST /api/settings {deployment: 'public'}` must flip the derived flag too."""
    import app.config as _cfg
    import app.state as _state
    from app import create_app
    from app.services.settings_ops import apply_settings_update

    original_settings = _state.settings
    snapshot = dict(_state.settings)
    try:
        settings_file_writer({'deployment': 'personal'})
        result = apply_settings_update({'deployment': 'public'}, is_admin=True)
        assert isinstance(result, dict) and result.get('ok') is True

        assert _cfg.load_settings()['deployment'] == 'public'
        assert _cfg.load_settings()['session_https_only'] is True

        public_app = create_app(settings=_cfg.load_settings())
        assert _session_https_only(public_app) is True
        assert _csrf_https_only(public_app) is True
    finally:
        _state.settings = original_settings
        _state.settings.clear()
        _state.settings.update(snapshot)


# ── F-2: /api/browse confined to media_dir root ─────────────────────────


@pytest.fixture
def browse_root(tmp_path):
    """Create a media_dir root with a subdir and set it as the live media_dir.

    Uses monkeypatch-style settings injection via _get_settings so api_browse
    (which reads load_settings()) sees the temp root.
    """
    root = tmp_path / 'rootX'
    root.mkdir()
    sub = root / 'sub'
    sub.mkdir()
    (root / 'file.txt').write_text('x')
    (sub / 'nested.txt').write_text('y')
    return str(root), str(sub)


def _browse_settings(media_dir):
    from app.config import load_settings as _load

    def _patched():
        s = _load()
        s['media_dir'] = media_dir
        return s

    return _patched


def test_browse_requires_admin_role(user_client, browse_root, monkeypatch):
    """F-2 §0 (security-gates pass 3): browse is `require_admin`, not `require_auth`.

    The root-containment gates (F-2a..e) all run as an ADMIN or with the
    zero-user open-access shortcut, so none of them can tell
    `Depends(require_admin)` from `Depends(require_auth)`: swapping the
    dependency to `require_auth` left every one of them green while handing a
    plain `user` account a filesystem tree walker. This is the only gate that
    pins the ROLE, not the path.
    """
    root, _ = browse_root
    monkeypatch.setattr('app.routes.media._get_settings', _browse_settings(root))
    resp = user_client.get('/api/browse', params={'path': root})
    assert resp.status_code == 403, f'non-admin reached /api/browse: {resp.status_code} {resp.text}'
    data = resp.json()
    assert 'forbidden' in str(data), f'unexpected denial body: {data}'


def test_browse_outside_root_forbidden(auth_client, browse_root, monkeypatch):
    """F-2a: path=/etc (outside media_dir root) → 403."""
    root, _ = browse_root
    monkeypatch.setattr('app.routes.media._get_settings', _browse_settings(root))
    resp = auth_client.get('/api/browse', params={'path': '/etc'})
    assert resp.status_code == 403


def test_browse_root_ok(auth_client, browse_root, monkeypatch):
    """F-2b: path=root → 200 with entries."""
    root, _ = browse_root
    monkeypatch.setattr('app.routes.media._get_settings', _browse_settings(root))
    resp = auth_client.get('/api/browse', params={'path': root})
    assert resp.status_code == 200
    data = resp.json()
    assert data['path'] == os.path.abspath(os.path.realpath(root))
    names = [e['name'] for e in data['entries']]
    assert 'sub' in names
    assert 'file.txt' in names


def test_browse_subdir_ok(auth_client, browse_root, monkeypatch):
    """F-2c: path=root/sub → 200."""
    root, sub = browse_root
    monkeypatch.setattr('app.routes.media._get_settings', _browse_settings(root))
    resp = auth_client.get('/api/browse', params={'path': sub})
    assert resp.status_code == 200
    data = resp.json()
    names = [e['name'] for e in data['entries']]
    assert 'nested.txt' in names


def test_browse_parent_outside_root_forbidden(auth_client, browse_root, monkeypatch):
    """F-2d: path=parent-of-root (outside media_dir) → 403."""
    root, _ = browse_root
    monkeypatch.setattr('app.routes.media._get_settings', _browse_settings(root))
    parent = os.path.dirname(root)
    resp = auth_client.get('/api/browse', params={'path': parent})
    assert resp.status_code == 403


def test_browse_open_access_confined_to_root(client, browse_root, monkeypatch):
    """F-2e: no users (open-access gate) → browse auto-auths but stays in root."""
    import app.auth as auth_module

    async def _no_users():
        return False

    monkeypatch.setattr(auth_module, '_has_users', _no_users)
    root, _ = browse_root
    monkeypatch.setattr('app.routes.media._get_settings', _browse_settings(root))
    resp = client.get('/api/browse', params={'path': '/etc'})
    assert resp.status_code == 403
    resp2 = client.get('/api/browse', params={'path': root})
    assert resp2.status_code == 200


# ── F-4: /api/gallery requires auth ─────────────────────────────────────


def test_gallery_requires_auth(client):
    """F-4: anonymous GET /api/gallery → 401."""
    resp = client.get('/api/gallery', params={'page': 1})
    assert resp.status_code == 401


# ── F-7: /api/pick_folder hybrid {path: null} ───────────────────────────


def test_pick_folder_returns_null_when_gui_unavailable(auth_client, monkeypatch):
    """F-7: GUI picker unavailable (FileNotFoundError) → 200 {path: null}."""
    def _raise(*args, **kwargs):  # noqa: ARG001
        raise FileNotFoundError('zenity not found')

    monkeypatch.setattr(subprocess, 'run', _raise)
    resp = auth_client.post('/api/pick_folder', json={'type': 'folder'})
    assert resp.status_code == 200
    assert resp.json() == {'path': None}


# ── F-11: global security headers middleware ─────────────────────────────


def _assert_security_headers(resp):
    """F-11: every response carries the minimal security-header set."""
    assert resp.headers.get('x-content-type-options') == 'nosniff'
    assert resp.headers.get('x-frame-options') == 'DENY'
    assert resp.headers.get('referrer-policy') == 'no-referrer'
    # Full CSP (pass 1). Policy text is owned by `app/csp.py`; assert the shape,
    # not the exact string, so the other lane can add hashes without touching
    # this test. The old `frame-ancestors 'none'`-only stub must not return.
    csp = resp.headers.get('content-security-policy', '')
    assert csp != "frame-ancestors 'none'", 'CSP regressed to the frame-ancestors-only stub'
    assert 'default-src' in csp, f'CSP has no default-src: {csp!r}'
    assert "object-src 'none'" in csp, f"CSP has no object-src 'none': {csp!r}"
    assert resp.headers.get('permissions-policy') == 'camera=(), microphone=(), geolocation=()'
    assert resp.headers.get('cross-origin-opener-policy') == 'same-origin'


def test_security_headers_on_page(client):
    """F-11: rendered HTML page (GET /login) carries all security headers."""
    resp = client.get('/login')
    assert resp.status_code == 200
    _assert_security_headers(resp)


def test_security_headers_on_api(auth_client):
    """F-11: /api/ JSON response carries all security headers."""
    resp = auth_client.get('/api/settings')
    assert resp.status_code == 200
    _assert_security_headers(resp)


def test_security_headers_on_static(client):
    """F-11: static file response carries all security headers."""
    resp = client.get('/static/favicon/favicon-dark.svg')
    assert resp.status_code == 200
    _assert_security_headers(resp)
