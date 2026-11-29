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

A PROXY changes who resolves the name, and that is the second half of the
story, measured against httpx 0.28.1 / httpcore 1.0.9:

* **socks5 / socks5h** — the SOCKS CONNECT carries the ADDRESS when the URL
  holds an IP literal (socksio encodes it as ATYP=1). The name survives only
  in `Host:` and in the TLS SNI, so the proxy never learns it. `socks5h` is
  therefore run in the `socks5` mode: WE resolve, the proxy is handed the
  address, and the "public" verdict is about the socket that opens.
* **http / https** — the CONNECT target is the NAME and httpcore takes the TLS
  server name from the same URL host, so an `https://` origin cannot be pinned
  at all. Such a request is REFUSED unless the host is one the app trusts
  (`app.config.TRUSTED_PROXY_HOSTS`) — an honest `blocked_url`, never a hang.
  An `http://` origin has no TLS: the absolute-form request URI carries the
  address and `Host:` carries the name, so it is pinned like a direct one.

No network in this file: `httpx.AsyncHTTPTransport.handle_async_request` is
replaced by a recorder, DNS by a stub on the shared `socket` module (the same
seam `tests/test_download_original_ssrf.py` uses for the gate), and the proxy
doubles are loopback servers that speak just enough SOCKS5 / HTTP-proxy to
record what they were handed.
"""

import asyncio
import time

import httpx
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


def _resolver_with_proxy(answers):
    """Same stub, but the loopback PROXY keeps resolving to loopback.

    The proxy double is a real socket on 127.0.0.1, and the stub replaces
    `socket.getaddrinfo` for the whole process — so the proxy's own lookup has
    to be answered with 127.0.0.1, while the DESTINATION host walks the
    scripted answers.
    """
    calls: list[tuple] = []

    def _getaddrinfo(host, port, *args, **kwargs):
        if host in ('127.0.0.1', 'localhost', '::1'):
            return [(2, 1, 6, '', ('127.0.0.1', port or 0))]
        calls.append((host, port))
        index = min(len(calls) - 1, len(answers) - 1)
        return [(2, 1, 6, '', (answers[index], 0))]

    _getaddrinfo.calls = calls
    return _getaddrinfo


class _FakeProxy:
    """A loopback SOCKS5 / HTTP-proxy double that records what it was handed.

    It speaks just enough of the protocol to complete the handshake and one
    request, and it writes down the two things the pin is about: the address
    the tunnel was pointed at, and the request head (whose `Host:` carries the
    name). Nothing leaves the loopback interface.
    """

    def __init__(self, kind: str) -> None:
        self.kind = kind
        self.connects: list[dict] = []
        self.heads: list[str] = []
        self._server = None

    @property
    def url(self) -> str:
        port = self._server.sockets[0].getsockname()[1]
        scheme = 'socks5h' if self.kind == 'socks5' else 'http'
        return f'{scheme}://127.0.0.1:{port}'

    async def __aenter__(self) -> '_FakeProxy':
        handler = self._socks if self.kind == 'socks5' else self._http
        self._server = await asyncio.start_server(handler, '127.0.0.1', 0)
        return self

    async def __aexit__(self, *exc_info) -> None:
        self._server.close()
        await self._server.wait_closed()

    @staticmethod
    async def _read_head(reader) -> str:
        data = b''
        while b'\r\n\r\n' not in data:
            chunk = await reader.read(1024)
            if not chunk:
                break
            data += chunk
        return data.decode('latin1')

    async def _socks(self, reader, writer) -> None:
        await reader.readexactly(2)               # version + method count
        nmethods = (await reader.readexactly(1))[0]
        await reader.readexactly(nmethods)
        writer.write(b'\x05\x00')                 # "no authentication required"
        await writer.drain()
        header = await reader.readexactly(4)      # version, command, reserved, ATYP
        atyp = header[3]
        if atyp == 1:
            address = '.'.join(str(byte) for byte in await reader.readexactly(4))
        elif atyp == 3:
            length = (await reader.readexactly(1))[0]
            address = (await reader.readexactly(length)).decode()
        else:
            address = (await reader.readexactly(16)).hex()
        port = int.from_bytes(await reader.readexactly(2), 'big')
        self.connects.append({'atyp': atyp, 'address': address, 'port': port})
        writer.write(b'\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00')
        await writer.drain()
        self.heads.append(await self._read_head(reader))
        writer.write(b'HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nBODY')
        await writer.drain()
        writer.close()

    async def _http(self, reader, writer) -> None:
        head = await self._read_head(reader)
        self.heads.append(head)
        if head.split('\r\n')[0].startswith('CONNECT'):
            writer.write(b'HTTP/1.1 200 Connection established\r\n\r\n')
        else:
            writer.write(b'HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nBODY')
        await writer.drain()
        writer.close()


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
    """Both transports build their client through the pinned transport.

    The refusal is the typed "blocked URL" error of that backend (its
    `reason` is `blocked_url`), not a generic transport failure: the pin
    refused before a socket was opened.
    """
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A, '127.0.0.1']))

    if module_name == 'hentaichan':
        from backends.hentaichan.errors import HentaiChanBlocked as Blocked
        from backends.hentaichan.transport import HentaiChanTransport as Transport
    else:
        from backends.yandere.errors import YandereBlockedURL as Blocked
        from backends.yandere.transport import YandereTransport as Transport

    async with Transport() as transport:  # default guard: the real gate
        with pytest.raises(Blocked) as excinfo:
            await transport._fetch('/post/1')
    assert excinfo.value.reason == 'blocked_url'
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


# ── the proxy classes: who resolves the name ───────────────────────────────
#
# The doubles below are loopback servers: they record what the proxy was
# handed, which is the only honest way to assert "the proxy never sees the
# hostname" — the transport's own state cannot prove it.


async def test_socks5h_proxy_is_handed_the_address_not_the_hostname(monkeypatch, tmp_path):
    """A socks5h proxy runs in the pinned mode: the CONNECT carries the ADDRESS.

    `socks5h` says "the proxy resolves the name", so the name would reach the
    proxy — and the gate's "public" verdict would be about a name, not about a
    socket. The pin translates it into the `socks5` mode: the tunnel is pointed
    at the validated ADDRESS (ATYP=1), and the name survives only in `Host:`
    and in the TLS SNI.
    """
    async with _FakeProxy('socks5') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A]))
        dest = tmp_path / 'socks.jpg'

        written = await _download('http://cdn.example/socks.jpg', dest)

        assert written == 4
        assert dest.read_bytes() == b'BODY'
        # ATYP=1 is an IPv4 literal: the proxy was told WHERE to connect.
        assert proxy.connects == [{'atyp': 1, 'address': PUBLIC_A, 'port': 80}]
        assert 'Host: cdn.example' in proxy.heads[0]
        assert 'cdn.example' not in proxy.connects[0]['address']


async def test_socks5h_proxy_never_sees_a_rebound_host(monkeypatch, tmp_path):
    """Public on the gate's lookup, loopback on the pin's: refused, no tunnel.

    The proxy must not even be connected to: the pin refuses the address
    before it writes a SOCKS request, so the name never leaves the process.
    """
    async with _FakeProxy('socks5') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(
            app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A, '127.0.0.1']),
        )
        dest = tmp_path / 'rebind.jpg'

        with pytest.raises(download_post.DownloadError, match='blocked_url'):
            await _download('http://cdn.example/rebind.jpg', dest)

        assert proxy.connects == []
        assert proxy.heads == []
        assert not dest.exists()


async def test_http_proxy_may_not_resolve_an_untrusted_host(monkeypatch, tmp_path):
    """CONNECT would carry the NAME — refused before the socket, no hang.

    An http(s) proxy resolves the name itself, so the local "public" verdict
    would say nothing about the socket. A host outside
    `app.config.TRUSTED_PROXY_HOSTS` is therefore refused with the honest
    `blocked_url` — the gate refuses it, and the transport refuses it too when
    the gate is not asked (the default of `fetch_original`).
    """
    async with _FakeProxy('http') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A]))

        for validate in (True, False):
            dest = tmp_path / f'meta-{validate}.jpg'
            started = time.monotonic()
            with pytest.raises(download_post.DownloadError, match='blocked_url'):
                await _download('https://cdn.example/meta.jpg', dest, validate_url=validate)
            assert time.monotonic() - started < 1.0, 'the refusal must be immediate'
            assert not dest.exists()

        assert proxy.heads == [], 'the proxy must never receive the name'


async def test_http_proxy_still_refuses_a_rebound_answer_for_a_trusted_host(monkeypatch, tmp_path):
    """A trusted host does not buy a rebound answer: the second lookup is checked.

    The allow-list only says "this name may be resolved by the proxy" — the
    local answers are still validated, so a name that flips to
    `169.254.169.254` is refused exactly like a direct connection.
    """
    async with _FakeProxy('http') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(
            app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A, '169.254.169.254']),
        )
        dest = tmp_path / 'meta.jpg'

        with pytest.raises(download_post.DownloadError, match='blocked_url'):
            await _download('https://files.yande.re/meta.jpg', dest)

        assert proxy.heads == []
        assert not dest.exists()


async def test_http_proxy_pins_an_http_origin_in_the_absolute_form_uri(monkeypatch, tmp_path):
    """No TLS on an `http://` origin: the address rides in the request URI.

    The proxy is told WHERE to connect (the absolute-form URI carries the
    validated address) and only the `Host:` header carries the name — the
    origin still routes by name, the proxy still cannot resolve anything.
    """
    async with _FakeProxy('http') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A]))
        dest = tmp_path / 'plain.jpg'

        written = await _download('http://cdn.example/plain.jpg', dest, validate_url=False)

        assert written == 4
        assert proxy.heads[0].startswith(f'GET http://{PUBLIC_A}/plain.jpg HTTP/1.1')
        assert 'Host: cdn.example' in proxy.heads[0]


async def test_the_trusted_host_list_is_exact_or_a_rotating_family():
    """The allow-list names the app's own hosts — and nothing that merely looks like one."""
    trusted = app_config.trusted_proxy_host

    for host in ('files.yande.re', 'yande.re', 'api-cdn.rule34.xxx', 'cdn.donmai.us',
                 'i.nhentai.net', 'x9.h-chan.me', 'x17.h-chan.me', 'img10.joyreactor.cc'):
        assert trusted(host) is True, host

    for host in ('evil.example', 'cdn.example', 'attacker.test',
                 'evil.h-chan.me.attacker.test', 'notjoyreactor.cc', 'joyreactor.cc.evil.test'):
        assert trusted(host) is False, host


async def test_direct_public_url_still_downloads(monkeypatch, wire, tmp_path):
    """No proxy at all: the plain path is untouched — the socket gets the IP."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A]))
    dest = tmp_path / 'direct.jpg'

    written = await _download('https://cdn.example/direct.jpg', dest)

    assert written == 4
    assert dest.read_bytes() == b'BODY'
    assert wire == [{
        'url': f'https://{PUBLIC_A}/direct.jpg',
        'host': 'cdn.example',
        'sni': 'cdn.example',
    }]


# ── mutation checks: the proxy branch is load-bearing ──────────────────────


async def test_mutation_without_the_proxy_branch_the_name_reaches_the_proxy(monkeypatch, tmp_path):
    """Remove the allow-list → the CONNECT carries the NAME and the proxy resolves it.

    Proves the refusal in `test_http_proxy_may_not_resolve_an_untrusted_host`
    comes from the allow-list and not from an incidental failure of the
    transport: with the check neutered the same request reaches the proxy with
    the name in the CONNECT target — exactly the hole the check closes.
    """
    async with _FakeProxy('http') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A]))
        monkeypatch.setattr(app_config, 'trusted_proxy_host', lambda host: True)
        dest = tmp_path / 'mutated.jpg'

        with pytest.raises(download_post.DownloadError) as excinfo:
            await _download('https://cdn.example/mutated.jpg', dest, validate_url=False)

        assert 'blocked_url' not in str(excinfo.value)
        assert proxy.heads, 'the proxy was reached'
        assert proxy.heads[0].startswith('CONNECT cdn.example:443')


async def test_mutation_restoring_name_passing_the_socks_proxy_sees_the_name(monkeypatch, tmp_path):
    """Un-pin the SOCKS path → the tunnel is pointed at the NAME again.

    Proves the socks5h → socks5 translation is what keeps the hostname away
    from the proxy: with the pin removed the SOCKS CONNECT carries the domain
    (ATYP=3), and the proxy would resolve it itself.
    """
    async with _FakeProxy('socks5') as proxy:
        monkeypatch.setattr(app_config, 'resolve_proxy_url', lambda settings=None: proxy.url)
        monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver_with_proxy([PUBLIC_A]))
        monkeypatch.setattr(
            app_config.PinnedAsyncTransport, '_hands_over_the_name', lambda self, host, scheme: True,
        )
        dest = tmp_path / 'mutated.jpg'

        written = await _download('http://files.yande.re/mutated.jpg', dest)

        assert written == 4
        assert proxy.connects == [{'atyp': 3, 'address': 'files.yande.re', 'port': 80}]


# ── one aggregate body cap for every written original ─────────────────────
#
# `fetch_original` is the ONE streaming download onto the media disk (wall
# button → `bg_download_wall_post`, search downloads, and the JoyReactor /
# nhentai multi-file paths). `services.replace_original` applies the same
# invariant from the same constant (`config.MAX_DOWNLOAD_BYTES`), so these
# tests pin the shared behaviour, not a route-local check. The cap is
# monkeypatched on the module the function reads it from, so a few kilobytes
# exercise what a hostile gigabyte would.


def _wire_stream(monkeypatch, factory):
    """Record the request and answer with a factory-built streaming response."""
    seen: list[str] = []

    async def _fake(self, request):
        seen.append(str(request.url))
        return factory(request)

    monkeypatch.setattr(app_config.httpx.AsyncHTTPTransport, 'handle_async_request', _fake)
    return seen


async def test_declared_length_above_the_cap_is_refused_before_writing(monkeypatch, tmp_path):
    """A declared oversized body is refused before the destination is opened."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A]))
    monkeypatch.setattr(download_post, 'MAX_DOWNLOAD_BYTES', 1024)

    async def _body():
        yield b'never read'

    seen = _wire_stream(
        monkeypatch,
        lambda request: httpx.Response(
            200, headers={'content-length': '999999'}, content=_body(), request=request,
        ),
    )
    dest = tmp_path / 'declared.jpg'

    with pytest.raises(download_post.DownloadError, match='too_large'):
        await _download('https://cdn.example/declared.jpg', dest)

    assert len(seen) == 1, 'the response was received; the refusal is about its declaration'
    assert not dest.exists(), 'no destination file — not even an empty one — may survive'


async def test_chunked_body_crossing_the_cap_aborts_and_removes_the_partial(
    monkeypatch, tmp_path,
):
    """No `Content-Length`: the counter must stop the stream and clean up."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A]))
    monkeypatch.setattr(download_post, 'MAX_DOWNLOAD_BYTES', 1024)
    pulled: list[int] = []

    async def _body():
        for index in range(200):          # 51 200 bytes total, 50x the cap
            pulled.append(index)
            yield b'x' * 256

    response = _wire_stream(
        monkeypatch,
        lambda request: httpx.Response(200, content=_body(), request=request),
    )
    dest = tmp_path / 'chunked.jpg'

    with pytest.raises(download_post.DownloadError, match='too_large'):
        await _download('https://cdn.example/chunked.jpg', dest)

    assert response, 'the body was requested'
    assert not dest.exists(), 'the partial file must be deleted, not left half-written'
    assert len(pulled) < 200, 'the read must abort, not run the body to its end'


async def test_body_at_the_cap_still_downloads_byte_identically(monkeypatch, tmp_path):
    """The bound is a maximum, not an off-by-one: exactly the cap is accepted."""
    monkeypatch.setattr(app_config.socket, 'getaddrinfo', _resolver([PUBLIC_A]))
    monkeypatch.setattr(download_post, 'MAX_DOWNLOAD_BYTES', 1024)
    payload = bytes(range(256)) * 4

    async def _body():
        for offset in range(0, len(payload), 128):
            yield payload[offset:offset + 128]

    _wire_stream(
        monkeypatch,
        lambda request: httpx.Response(
            200, headers={'content-length': str(len(payload))}, content=_body(), request=request,
        ),
    )
    dest = tmp_path / 'small.jpg'

    written = await _download('https://cdn.example/small.jpg', dest)

    assert written == len(payload)
    assert dest.read_bytes() == payload
