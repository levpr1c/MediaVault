"""Tests for security fixes v1.4.7.2 — _safe_media_path containment.

TDD: vulnerability tests FAIL before the fix (red), all PASS after (green).
Covers C2a (arbitrary file READ via /api/media), C2c (fileinfo leak),
and the read-side of C1.
"""

import os
import tempfile

import httpx
import pytest

from app.config import _safe_media_path
from app.routes import media as media_module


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
        ('::1', True),
        ('fe80::1', True),
        ('8.8.8.8', False),
        ('1.1.1.1', False),
    ],
)
def test_is_private_ip(ip, expected):
    """_is_private_ip correctly classifies private/public IPs."""
    assert media_module._is_private_ip(ip) is expected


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

        async def get(self, url, headers=None):
            return httpx.Response(
                302,
                headers={'location': 'http://169.254.169.254/latest/meta-data/'},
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

        async def get(self, url, headers=None):
            return httpx.Response(200, content=b'OK', headers={'content-type': 'image/jpeg'})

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

        async def get(self, url, headers=None):
            call_count[0] += 1
            return httpx.Response(200)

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

        async def get(self, url, headers=None):
            redirect_count[0] += 1
            return httpx.Response(
                302,
                headers={'location': f'http://cdn.example.com/redirect{redirect_count[0]}'},
            )

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)

    with pytest.raises(media_module._BlockedAddressError):
        await media_module._proxy_with_retry('http://cdn.example.com/start')
    # Should have attempted _MAX_REDIRECTS + 1 = 6 fetches before giving up
    assert redirect_count[0] == 6


# ── R3 — stored XSS in tags_html builder (pages.py) ──


def test_xss_tag_name_html_escaped():
    """R3: malicious tag name must be HTML-escaped, not raw-interpolated."""
    from app.routes.pages import _build_tags_html

    payload = '<img src=x onerror=alert(1)>'
    html_out = _build_tags_html(payload, {})

    # Escaped entity must appear in output
    assert '&lt;img' in html_out
    # Raw <img must NOT appear (would be parsed as an element)
    assert '<img' not in html_out


def test_xss_tag_href_url_encoded():
    """R3: tag in href must be URL-encoded."""
    from app.routes.pages import _build_tags_html

    payload = '<script>alert(1)</script>'
    html_out = _build_tags_html(payload, {})

    # The href must contain URL-encoded payload, not raw <
    assert 'q=%23%3Cscript' in html_out
    # Raw <script> must not appear anywhere
    assert '<script>' not in html_out


def test_xss_legit_tag_renders_correctly():
    """Legit tag `cat_ears` → rendered as #cat_ears with URL-encoded href."""
    from app.routes.pages import _build_tags_html

    html_out = _build_tags_html('cat_ears', {})

    assert '#cat_ears' in html_out
    assert 'q=%23cat_ears' in html_out


def test_xss_color_escaped_in_style():
    """R3: attacker-controllable color must be escaped in style attributes."""
    from app.routes.pages import _build_tags_html

    malicious_color = 'red"onclick="alert(1)'
    cat_map = {'mytag': ('Category', malicious_color)}
    html_out = _build_tags_html('mytag', cat_map)

    # The double-quote must be escaped to &quot;
    assert '&quot;' in html_out
    # Raw unescaped injection must not appear
    assert '"onclick="' not in html_out


def test_xss_category_name_escaped():
    """R3: attacker-controllable category name must be escaped."""
    from app.routes.pages import _build_tags_html

    malicious_cat = '<b>evil</b>'
    cat_map = {'mytag': (malicious_cat, '#888888')}
    html_out = _build_tags_html('mytag', cat_map)

    assert '&lt;b&gt;evil&lt;/b&gt;' in html_out
    assert '<b>evil</b>' not in html_out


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
