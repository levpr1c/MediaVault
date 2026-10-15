"""Unit tests for GET /api/cdn (Danbooru CDN display proxy).

Covers src/app/routes/media.py:api_cdn_proxy (streaming passthrough):

- allowlisted hosts (cdn.donmai.us, danbooru.donmai.us) are streamed chunked
  via httpx.AsyncClient.stream + Starlette StreamingResponse WITHOUT a full
  body read (fake stream response exposes no .content/.read — any buffering
  attempt raises AttributeError)
- outbound client carries the resolved proxy kwargs (proxy_client_kwargs),
  central UA + Danbooru Referer, no cookies/credentials
- client Range header is forwarded upstream; upstream 206 + Content-Range /
  Content-Length / Accept-Ranges pass through so video seeking works
- caps without buffering: 50 MB for image/*, 500 MB for video/* — enforced
  upfront via Content-Length when present, plus a mid-stream byte counter
  that aborts (truncates + closes upstream) when exceeded
- non-allowlisted URLs (evil host, suffix trick, userinfo trick, bad scheme)
  are rejected 400 WITHOUT any outbound call
- non-image/video content-type → 502, upstream non-200/206 → 502

No network access: httpx.AsyncClient is faked via monkeypatch (stream seam).
"""

import httpx
import pytest

from app.routes import media as media_module

_CDN_IMG = 'https://cdn.donmai.us/sample/ab/cd/sample123.jpg'
_API_IMG = 'https://danbooru.donmai.us/original/ab/cd/file123.png'
_CDN_MP4 = 'https://cdn.donmai.us/original/ab/cd/file123.mp4'


class FakeStreamResponse:
    """Minimal httpx streaming response double. Deliberately NO .content/.read."""

    def __init__(self, *, body=b'', status=200, ctype='image/jpeg', clen=None, extra=None):
        self._body = body
        self.status_code = status
        self.closed = False
        self.iterations = 0
        headers = {'content-type': ctype}
        if clen is not None:
            headers['content-length'] = str(clen)
        headers.update(extra or {})
        self.headers = httpx.Headers(headers)

    async def aiter_bytes(self, chunk_size=65536):
        body = self._body
        chunks = body() if callable(body) else [body[i:i + chunk_size] for i in range(0, len(body), chunk_size)]
        for chunk in chunks:
            self.iterations += 1
            yield chunk

    async def aclose(self):
        self.closed = True


class FakeStreamContext:
    def __init__(self, response=None, exc=None):
        self._response = response
        self._exc = exc

    async def __aenter__(self):
        if self._exc is not None:
            raise self._exc
        return self._response

    async def __aexit__(self, *exc):
        if self._response is not None:
            await self._response.aclose()
        return False


def _install_fake_client(monkeypatch, *, body=b'\x89fakeimg', ctype='image/jpeg',
                         status=200, clen=None, extra=None, exc=None):
    """Replace httpx.AsyncClient with a streaming double. Returns (calls, kwargs, responses)."""
    calls = []
    seen_kwargs = {}
    responses = []

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            seen_kwargs.update(kwargs)
            self._headers = dict(kwargs.get('headers') or {})
            self.closed = False

        def stream(self, method, url, headers=None):
            merged = {**self._headers, **dict(headers or {})}
            calls.append({'method': method, 'url': url, 'headers': merged})
            if exc is not None:
                return FakeStreamContext(exc=exc)
            resp = FakeStreamResponse(body=body, status=status, ctype=ctype, clen=clen, extra=extra)
            responses.append(resp)
            return FakeStreamContext(response=resp)

        async def aclose(self):
            self.closed = True

    monkeypatch.setattr(media_module.httpx, 'AsyncClient', FakeAsyncClient)
    return calls, seen_kwargs, responses


# ── allowlisted hosts streamed ───────────────────────────────────────


@pytest.mark.parametrize('url', [_CDN_IMG, _API_IMG])
def test_allowlisted_host_proxied_with_passthrough(auth_client, monkeypatch, url):
    calls, seen_kwargs, _ = _install_fake_client(monkeypatch)
    resp = auth_client.get('/api/cdn', params={'url': url})
    assert resp.status_code == 200
    assert resp.content == b'\x89fakeimg'
    assert resp.headers['content-type'].startswith('image/jpeg')
    assert 'nosniff' in resp.headers['x-content-type-options']
    assert resp.headers['accept-ranges'] == 'bytes'
    assert len(calls) == 1
    assert calls[0]['method'] == 'GET'
    assert calls[0]['url'] == url
    assert 'proxy' in seen_kwargs
    assert 'trust_env' in seen_kwargs


def test_chunked_passthrough_without_full_read(auth_client, monkeypatch):
    body = b'x' * (3 * 64 * 1024 + 1000)
    calls, _, responses = _install_fake_client(monkeypatch, body=body)
    resp = auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    assert resp.status_code == 200
    assert resp.content == body
    # Multiple upstream iterations prove chunked streaming, not one full read.
    assert responses[0].iterations > 1
    assert responses[0].closed is True


def test_outbound_client_sends_bot_ua_and_danbooru_referer(auth_client, monkeypatch):
    calls, _ = _install_fake_client(monkeypatch)[:2]
    auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    sent = calls[0]['headers']
    assert sent['Referer'] == 'https://danbooru.donmai.us/'
    assert 'MediaVault' in sent['User-Agent']


def test_no_cookies_or_credentials_forwarded(auth_client, monkeypatch):
    calls, _ = _install_fake_client(monkeypatch)[:2]
    auth_client.get('/api/cdn', params={'url': _CDN_IMG}, headers={'Range': 'bytes=0-99'})
    sent = {k.lower(): v for k, v in calls[0]['headers'].items()}
    assert 'cookie' not in sent
    assert 'authorization' not in sent
    assert 'set-cookie' not in sent


def test_video_content_type_allowed(auth_client, monkeypatch):
    _install_fake_client(monkeypatch, body=b'\x00movie', ctype='video/mp4')
    resp = auth_client.get('/api/cdn', params={'url': _CDN_MP4})
    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('video/mp4')


# ── Range → 206 ──────────────────────────────────────────────────────


def test_range_forwarded_upstream_and_206_passed_through(auth_client, monkeypatch):
    body = b'v' * 100
    extra = {'content-range': 'bytes 0-99/1000', 'content-length': '100', 'accept-ranges': 'bytes'}
    calls, _, _ = _install_fake_client(
        monkeypatch, body=body, ctype='video/mp4', status=206, clen=None, extra=extra)
    resp = auth_client.get('/api/cdn', params={'url': _CDN_MP4}, headers={'Range': 'bytes=0-99'})
    assert resp.status_code == 206
    assert resp.headers['content-range'] == 'bytes 0-99/1000'
    assert resp.headers['accept-ranges'] == 'bytes'
    assert resp.headers['content-length'] == '100'
    assert resp.content == body
    assert calls[0]['headers']['Range'] == 'bytes=0-99'


def test_no_range_normal_200_streaming(auth_client, monkeypatch):
    calls, _, _ = _install_fake_client(
        monkeypatch, body=b'data', ctype='video/mp4', extra={'content-length': '4'})
    resp = auth_client.get('/api/cdn', params={'url': _CDN_MP4})
    assert resp.status_code == 200
    assert 'content-range' not in resp.headers
    assert resp.content == b'data'
    assert 'Range' not in calls[0]['headers']


# ── non-allowlisted URLs rejected without outbound call ──────────────


@pytest.mark.parametrize('url', [
    'https://evil.test/x.jpg',
    'http://cdn.donmai.us.evil.test/x.jpg',
    'https://danbooru.donmai.us@evil.test/x.jpg',
    'https://sub.cdn.donmai.us/x.jpg',
    'https://api-cdn.rule34.xxx/sample/x.jpg',
    'ftp://cdn.donmai.us/x.jpg',
    'not-a-url',
])
def test_non_allowlisted_url_rejected_400_no_outbound(auth_client, monkeypatch, url):
    calls, _, _ = _install_fake_client(monkeypatch)
    resp = auth_client.get('/api/cdn', params={'url': url})
    assert resp.status_code == 400
    assert 'error' in resp.json()
    assert calls == []


def test_missing_url_rejected_400(auth_client, monkeypatch):
    calls, _, _ = _install_fake_client(monkeypatch)
    resp = auth_client.get('/api/cdn')
    assert resp.status_code == 400
    assert resp.json()['error'] == 'missing_url'
    assert calls == []


# ── size caps ────────────────────────────────────────────────────────


def test_oversize_body_rejected_413(auth_client, monkeypatch):
    calls, _, _ = _install_fake_client(monkeypatch, body=b'x' * 16, clen=60 * 1024 * 1024)
    resp = auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    assert resp.status_code == 413
    assert resp.json()['error'] == 'response_too_large'
    assert len(calls) == 1


def test_video_cap_500mb_allows_large_content_length(auth_client, monkeypatch):
    _install_fake_client(monkeypatch, body=b'\x00movie', ctype='video/mp4', clen=60 * 1024 * 1024)
    resp = auth_client.get('/api/cdn', params={'url': _CDN_MP4})
    assert resp.status_code == 200
    assert resp.content == b'\x00movie'


def test_video_cap_500mb_rejects_beyond(auth_client, monkeypatch):
    _install_fake_client(monkeypatch, body=b'\x00movie', ctype='video/mp4', clen=600 * 1024 * 1024)
    resp = auth_client.get('/api/cdn', params={'url': _CDN_MP4})
    assert resp.status_code == 413
    assert resp.json()['error'] == 'response_too_large'


def test_mid_stream_abort_truncates_and_closes(auth_client, monkeypatch):
    monkeypatch.setattr(media_module, '_CDN_PROXY_MAX_BYTES', 64 * 1024)
    body = b'z' * (3 * 64 * 1024)
    _, _, responses = _install_fake_client(monkeypatch, body=body)
    resp = auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    assert resp.status_code == 200
    # Byte counter aborts the stream instead of delivering the full body.
    assert len(resp.content) <= 64 * 1024
    assert len(resp.content) < len(body)
    assert responses[0].closed is True


# ── upstream errors ─────────────────────────────────────────────────


def test_non_image_content_type_rejected_502(auth_client, monkeypatch):
    _install_fake_client(monkeypatch, body=b'<html>', ctype='text/html')
    resp = auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    assert resp.status_code == 502
    assert resp.json()['error'] == 'unsupported_content_type'


def test_upstream_non_200_rejected_502(auth_client, monkeypatch):
    _install_fake_client(monkeypatch, status=403, body=b'blocked')
    resp = auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    assert resp.status_code == 502


def test_proxy_error_rejected_502(auth_client, monkeypatch):
    _install_fake_client(monkeypatch, exc=httpx.ConnectError('blocked'))
    resp = auth_client.get('/api/cdn', params={'url': _CDN_IMG})
    assert resp.status_code == 502
    assert resp.json()['error'] == 'proxy_error'
