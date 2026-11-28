"""DNS-rebinding SSRF: the gate and the socket must share ONE resolution.

The boolean gate (`download_original._validate_download_url`) resolves the host
and answers "public". The connection that follows used to resolve the SAME name
again inside httpx, so an attacker-controlled answer could be public on the
gate's lookup and `127.0.0.1` / `169.254.169.254` on the socket's — the gate said
yes and the fetch went inside.

`app.config.PinnedAsyncTransport` closes that gap: it resolves once, refuses a
name with any non-public answer, and substitutes the validated address into the
request URL, so httpx dials a literal IP and cannot re-resolve anything. `Host:`
and the TLS SNI name stay the caller's, so one name still answers for one origin.

No network in this file: `httpx.AsyncHTTPTransport.handle_async_request` is
replaced by a recorder, and DNS by a stub on the shared `socket` module (the same
seam `tests/test_download_original_ssrf.py` uses for the gate).
"""

import pytest

import app.config as app_config
from app.services import download_original as guard
from app.services import download_post

#: Public answers used to prove "which lookup actually connected".
PUBLIC_A = '93.184.216.34'
PUBLIC_B = '93.184.216.35'

INTERNAL_URLS = [
    'http://127.0.0.1/a.jpg',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/a.jpg',
    'http://[::ffff:127.0.0.1]/a.jpg',
    # shared address space (CGNAT): is_private == False, is_global == False
    'http://100.64.0.1/a.jpg',
]


def _resolver(answers):
    """`socket.getaddrinfo` stub answering one address per call (last repeats)."""
    calls: list[tuple] = []

    def _getaddrinfo(host, port, *args, **kwargs):
        calls.append((host, port))
        index = min(len(calls) - 1, len(answers) - 1)
        return [(2, 1, 6, '', (answers[index], 0))]

    _getaddrinfo.calls = calls
    return _getaddrinfo


@pytest.fixture(autouse=True)
def no_outbound_proxy(monkeypatch):
    """Pin no matter what the shell environment exports (ALL_PROXY would unpin)."""
    monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: '')


@pytest.fixture
def wire(monkeypatch):
    """Record every request that reaches the socket layer; answer 200 + body."""
    seen: list[dict] = []

    async def _fake(self, request):
        seen.append({
            'url': str(request.url),
            'host': request.headers.get('host'),
            'sni': request.extensions.get('sni_hostname'),
        })
        return httpx_response(request)

    monkeypatch.setattr(app_config.httpx.AsyncHTTPTransport, 'handle_async_request', _fake)
    return seen


def httpx_response(request):
    """A 200 with a real body, built by httpx so streaming works unchanged."""
    import httpx

    return httpx.Response(200, content=b'BODY', request=request)


async def _download(url: str, dest, *, validate_url: bool = True) -> int:
    return await download_post.fetch_original(
        url, str(dest), settings={}, validate_url=validate_url,
    )


# ── the rebinding case ────────────────────────────────────────────────────


async def test_rebinding_answer_cannot_redirect_the_download(monkeypatch, wire, tmp_path):
    """Public on the gate's lookup, loopback on the socket's: the fetch never happens."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A, '127.0.0.1']))
    dest = tmp_path / 'rebind.jpg'

    with pytest.raises(download_post.DownloadError, match='blocked_url'):
        await _download('https://cdn.example/rebind.jpg', dest)

    assert wire == [], 'the pinned transport must refuse before opening a socket'
    assert not dest.exists()


async def test_loopback_on_the_first_lookup_is_refused_too(monkeypatch, wire, tmp_path):
    """Order must not matter: either lookup seeing a private answer is enough."""
    resolver = _resolver(['127.0.0.1'])
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', resolver)

    with pytest.raises(download_post.DownloadError, match='blocked_url'):
        await _download('https://cdn.example/first.jpg', tmp_path / 'first.jpg')
    assert wire == []
    assert len(resolver.calls) == 1, 'the gate refuses before any second lookup'


async def test_mixed_answer_is_refused(monkeypatch, wire, tmp_path):
    """One private address in the answer set marks the whole name hostile."""

    def _mixed(host, port, *args, **kwargs):
        return [(2, 1, 6, '', (PUBLIC_A, 0)), (2, 1, 6, '', ('10.0.0.5', 0))]

    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _mixed)
    with pytest.raises(download_post.DownloadError, match='blocked_url'):
        await _download('https://cdn.example/mixed.jpg', tmp_path / 'mixed.jpg')
    assert wire == []


# ── internal literals ─────────────────────────────────────────────────────


@pytest.mark.parametrize('url', INTERNAL_URLS)
async def test_internal_target_is_refused_by_the_gate_and_the_pin(url, wire, tmp_path):
    """Both halves refuse, and nothing is written: no hang, no body."""
    assert guard._validate_download_url(url) is False
    with pytest.raises(download_post.DownloadError, match='blocked_url'):
        await _download(url, tmp_path / 'internal.jpg')
    assert wire == []
    assert not (tmp_path / 'internal.jpg').exists()


# ── the normal path still works ───────────────────────────────────────────


async def test_public_url_downloads_against_the_validated_address(monkeypatch, wire, tmp_path):
    """A public URL downloads, and the socket was handed the IP, not the name."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A]))
    dest = tmp_path / 'ok.jpg'

    written = await _download('https://cdn.example/path/ok.jpg', dest)

    assert written == 4
    assert dest.read_bytes() == b'BODY'
    assert wire == [{
        'url': f'https://{PUBLIC_A}/path/ok.jpg',
        'host': 'cdn.example',            # Host: unchanged
        'sni': 'cdn.example',             # TLS still verifies the NAME
    }]


async def test_connection_uses_the_pins_own_resolution(monkeypatch, wire, tmp_path):
    """The gate resolved A, the pin resolved B: the socket must see B.

    This is the property that kills the race. If the connecting lookup were the
    gate's, the URL here would carry `PUBLIC_A`; it carries `PUBLIC_B`, i.e. the
    address that was validated immediately before the connect.
    """
    resolver = _resolver([PUBLIC_A, PUBLIC_B])
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', resolver)

    await _download('https://cdn.example/race.jpg', tmp_path / 'race.jpg')

    assert len(resolver.calls) == 2, 'gate lookup + pin lookup, exactly one of each'
    assert wire[0]['url'] == f'https://{PUBLIC_B}/race.jpg'


# ── the named TOCTOU call sites: hentaichan / yandere ─────────────────────


@pytest.mark.parametrize('module_name', ['hentaichan', 'yandere'])
async def test_site_transport_refuses_a_rebound_answer(module_name, monkeypatch, wire):
    """Both transports build their client through the pinned transport."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A, '127.0.0.1']))

    if module_name == 'hentaichan':
        from backends.hentaichan.errors import HentaiChanUnreachable as Unreachable
        from backends.hentaichan.transport import HentaiChanTransport as Transport
    else:
        from backends.yandere.errors import YandereUnreachable as Unreachable
        from backends.yandere.transport import YandereTransport as Transport

    async with Transport() as transport:  # default guard: the real gate
        with pytest.raises(Unreachable):
            await transport._fetch('/post/1')
    assert wire == []


# ── mutation checks: each protection is load-bearing ──────────────────────


async def test_mutation_without_the_pin_the_rebinding_download_succeeds(monkeypatch, wire, tmp_path):
    """Remove the pin (straight to the parent transport) and the attack lands.

    Proves `test_rebinding_answer_cannot_redirect_the_download` fails for the
    right reason: with the hook gone the same rebinding answer downloads fine.
    """
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A, '127.0.0.1']))
    monkeypatch.setattr(
        app_config.PinnedAsyncTransport, 'handle_async_request',
        app_config.httpx.AsyncHTTPTransport.handle_async_request,
    )

    written = await _download('https://cdn.example/rebind.jpg', tmp_path / 'rebind.jpg')

    assert written == 4
    assert wire and wire[0]['url'] == 'https://cdn.example/rebind.jpg'


async def test_mutation_without_the_address_classifier_the_rebinding_download_succeeds(
    monkeypatch, wire, tmp_path,
):
    """Neuter `blocked_address` and the pin accepts the loopback answer.

    Proves the CGNAT/metadata-aware classifier is what stops the pin, not some
    incidental failure of the transport.
    """
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A, '127.0.0.1']))
    monkeypatch.setattr(app_config, 'blocked_address', lambda ip: False)

    written = await _download('https://cdn.example/rebind.jpg', tmp_path / 'rebind.jpg')

    assert written == 4
    assert wire and wire[0]['url'] == 'https://127.0.0.1/rebind.jpg'
