"""Content-type hardening for media serving and both outbound proxies (I1/I2/F1).

- `/api/media` serves only real media extensions inline (`image/*`/`video/*`/
  `audio/*`); an `.html`/`.svg` file planted in the media tree comes back as
  `application/octet-stream` + `Content-Disposition: attachment`.
- video still streams with Range (206) and its real `video/*` type, and a real
  `.jpg` still renders as `image/jpeg`.
- the external branch of `/api/media?path=http…` shares `/api/cdn`'s exact-host
  allow-list; anything else is refused before an outbound call.
- both proxies downgrade `image/svg+xml` to an opaque attachment.
"""


import httpx
import pytest

from app.routes import media as media_module
from app.services.content_search_download import safe_download_extension

_HTML = b'<html><script>document.title=document.cookie</script></html>'
_SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
_PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
)


@pytest.fixture
def media_root(tmp_path, monkeypatch):
    """Isolated media_dir wired into the route's settings seam."""
    root = tmp_path / 'media'
    (root / 'thumbs').mkdir(parents=True)
    settings = {'media_dir': str(root), 'downloads_dir': 'Downloads'}
    monkeypatch.setattr(media_module, '_get_settings', lambda: settings)
    return root


def _write(root, name: str, data: bytes) -> str:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return name


# ── /api/media: allow-list by extension (I1) ─────────────────────────────


def test_html_in_media_tree_is_an_attachment(auth_client, media_root):
    rel = _write(media_root, 'planted.html', _HTML)
    resp = auth_client.get('/api/media', params={'path': rel})
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('application/octet-stream')
    assert resp.headers['content-disposition'].startswith('attachment')
    assert resp.content == _HTML


def test_svg_in_media_tree_is_an_attachment(auth_client, media_root):
    rel = _write(media_root, 'planted.svg', _SVG)
    resp = auth_client.get('/api/media', params={'path': rel})
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('application/octet-stream')
    assert resp.headers['content-disposition'].startswith('attachment')


def test_head_html_also_attachment(auth_client, media_root):
    rel = _write(media_root, 'head.html', _HTML)
    resp = auth_client.head('/api/media', params={'path': rel})
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('application/octet-stream')
    assert resp.headers['content-disposition'].startswith('attachment')


def test_real_jpeg_still_inline(auth_client, media_root):
    rel = _write(media_root, 'photo.jpg', b'\xff\xd8\xff\xe0fake-jpeg')
    resp = auth_client.get('/api/media', params={'path': rel})
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('image/jpeg')
    assert 'content-disposition' not in resp.headers


def test_video_range_still_206_with_video_type(auth_client, media_root):
    rel = _write(media_root, 'clip.mp4', b'0123456789')
    resp = auth_client.get('/api/media', params={'path': rel}, headers={'Range': 'bytes=0-3'})
    assert resp.status_code == 206
    assert resp.headers['content-type'].startswith('video/mp4')
    assert resp.headers['accept-ranges'] == 'bytes'
    assert resp.headers['content-range'] == 'bytes 0-3/10'
    assert resp.content == b'0123'
    assert 'content-disposition' not in resp.headers


def test_video_range_head_also_206(auth_client, media_root):
    rel = _write(media_root, 'clip-head.mp4', b'0123456789')
    resp = auth_client.head('/api/media', params={'path': rel}, headers={'Range': 'bytes=0-'})
    assert resp.status_code == 206
    assert resp.headers['content-type'].startswith('video/mp4')
    assert resp.headers['content-range'] == 'bytes 0-9/10'
    assert resp.headers['content-length'] == '10'


# ── /api/media external branch: host allow-list (F1) ─────────────────────


def test_external_url_on_unknown_host_is_refused(auth_client, monkeypatch):
    def explode(*_a, **_kw):
        raise AssertionError('outbound fetch must not happen for a non-allowed host')

    monkeypatch.setattr(media_module, '_proxy_with_retry', explode)
    resp = auth_client.get('/api/media', params={'path': 'https://evil.example/x.jpg'})
    assert resp.status_code == 404


def test_external_url_on_allowed_cdn_host_still_proxies(auth_client, monkeypatch):
    async def fake_proxy(url):
        return httpx.Response(200, headers={'content-type': 'image/png'}, content=_PNG)

    monkeypatch.setattr(media_module, '_proxy_with_retry', fake_proxy)
    resp = auth_client.get('/api/media', params={'path': 'https://cdn.donmai.us/x.png'})
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('image/png')
    assert resp.content == _PNG


async def test_external_svg_downgraded_to_attachment(monkeypatch):
    async def fake_proxy(url):
        return httpx.Response(200, headers={'content-type': 'image/svg+xml'}, content=_SVG)

    monkeypatch.setattr(media_module, '_proxy_with_retry', fake_proxy)
    resp = await media_module._proxy_external('https://cdn.donmai.us/x.svg', False)
    assert resp.media_type == 'application/octet-stream'
    assert resp.headers['content-disposition'] == 'attachment'


# ── /api/cdn: upgrade the same guard (I2) ────────────────────────────────


class _FakeStreamResponse:
    def __init__(self, body: bytes, ctype: str):
        self._body = body
        self.status_code = 200
        self.headers = httpx.Headers({'content-type': ctype})

    async def aiter_bytes(self, chunk_size=65536):
        yield self._body

    async def aclose(self):
        return None


class _FakeStreamContext:
    def __init__(self, response):
        self._response = response

    async def __aenter__(self):
        return self._response

    async def __aexit__(self, *exc):
        await self._response.aclose()
        return False


def _install_cdn_fake(monkeypatch, ctype: str, body: bytes = b'x'):
    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        def stream(self, method, url, headers=None):
            return _FakeStreamContext(_FakeStreamResponse(body, ctype))

        async def aclose(self):
            return None

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)


def test_cdn_svg_is_an_attachment(auth_client, monkeypatch):
    _install_cdn_fake(monkeypatch, 'image/svg+xml', _SVG)
    resp = auth_client.get(
        '/api/cdn',
        params={'url': 'https://cdn.donmai.us/original/ab/cd/x.svg'},
    )
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('application/octet-stream')
    assert resp.headers['content-disposition'] == 'attachment'
    assert 'nosniff' in resp.headers['x-content-type-options']


def test_cdn_jpeg_still_inline(auth_client, monkeypatch):
    _install_cdn_fake(monkeypatch, 'image/jpeg', _PNG)
    resp = auth_client.get(
        '/api/cdn',
        params={'url': 'https://cdn.donmai.us/original/ab/cd/x.jpg'},
    )
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('image/jpeg')
    assert 'content-disposition' not in resp.headers


# ── remote-extension clamp at the download site ───────────────────────────


@pytest.mark.parametrize(
    ('url', 'expected'),
    [
        ('https://booru.example/x.html', '.jpg'),
        ('https://booru.example/x.svg', '.jpg'),
        ('https://booru.example/x.php?f=1.jpg', '.jpg'),
        ('https://booru.example/x.PNG?token=abc', '.png'),
        ('https://booru.example/x.webm', '.webm'),
        ('https://booru.example/no-extension', '.jpg'),
    ],
)
def test_safe_download_extension_clamp(url, expected):
    assert safe_download_extension(url) == expected


def test_safe_download_extension_handles_garbage():
    assert safe_download_extension('') == '.jpg'
    assert safe_download_extension('not a url::') == '.jpg'
    assert safe_download_extension('https://x/y.html') == '.jpg'
