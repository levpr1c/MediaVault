"""Async HTTP transport for the HentaiChan client.

Why async: the owner's module used a synchronous ``httpx.Client``. MediaVault is
a single Granian worker on one event loop, so a sync GET inside a request would
stall every other request for the duration of the page fetch (seconds on a bad
day). The transport therefore uses ``httpx.AsyncClient`` and the HTML parsing
stays synchronous — it is regex/select work over an already-downloaded string,
which is what the module was doing too, minus the socket.

Conventions reused rather than reinvented:

* ``pinned_transport`` — the project's single outbound-proxy resolution plus the
  SSRF pin. The client is built with an explicit proxy inside the transport,
  never ambient settings alone (see ``app/config.py``), and every connection
  dials the address the gate validated instead of re-resolving the name.
* ``_validate_download_url`` — the project's SSRF gate. Anything this transport
  fetches is checked first; the gate resolves DNS, so it runs in a worker thread
  (``asyncio.to_thread``) and never blocks the loop. It is injectable so tests can
  exercise the parser without DNS.
* one ``log.debug``/``log.warning`` line per fetch, via ``app.logging_setup``.
"""

from __future__ import annotations

import asyncio
import functools
import time
from collections.abc import Callable
from urllib.parse import urljoin

import httpx

from app.config import HTTP_TIMEOUT_MEDIUM, SSRFBlocked, pinned_transport
from app.logging_setup import get_logger

from .errors import HentaiChanBlocked, HentaiChanNotFound, HentaiChanUnreachable

log = get_logger(__name__)

#: Both domains are one DLE server; ``x9.h-chan.me`` is the mirror that answers.
DEFAULT_BASE_URL = 'https://x9.h-chan.me'

#: Impersonation on purpose: the site's markup differs for unknown clients, and
#: the owner's module shipped this exact string. ``app.config.UA`` is the bot UA
#: the booru APIs ask for, which is the wrong tool for a DLE scrape.
BROWSER_UA = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
    'AppleWebKit/537.36 (KHTML, like Gecko) '
    'Chrome/125.0.0.0 Safari/537.36'
)
DEFAULT_HEADERS = {
    'User-Agent': BROWSER_UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'ru-RU,ru;q=0.8,en-US;q=0.5,en;q=0.3',
}

#: Per-instance spacing between requests. The site is a scraper target, and
#: ``search_all`` walks pages in a loop; 0.5 s is the same floor JoyReactor's
#: transport uses. Injectable so tests do not sleep.
MIN_INTERVAL = 0.5

UrlGuard = Callable[[str], bool]


def _public_url_only(url: str, settings: dict | None = None) -> bool:
    """SSRF gate: True only for http(s) URLs resolving to public addresses.

    Two questions: is the NAME public (the gate), and may the configured PROXY
    resolve that name itself (an http(s) proxy does — the CONNECT target is
    the name, so the host must be one the app trusts).

    Lazy import: ``app.services.download_original`` pulls the DB layer, which
    a backend must not touch at import time (tests/conftest.py patches the DB
    path before any ``app`` import).
    """
    from app.services.download_original import _url_may_be_proxied, _validate_download_url

    if not _validate_download_url(url):
        return False
    return _url_may_be_proxied(url, settings)


class HentaiChanTransport:
    """One ``httpx.AsyncClient`` per instance, plus the fetch rules."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = HTTP_TIMEOUT_MEDIUM,
        session: httpx.AsyncClient | None = None,
        settings: dict | None = None,
        url_guard: UrlGuard | None = None,
        min_interval: float = MIN_INTERVAL,
    ) -> None:
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip('/')
        self.timeout = timeout
        # The default guard knows the settings, because the SSRF gate also
        # decides whether the configured PROXY may resolve the name itself.
        self._url_guard: UrlGuard = url_guard or functools.partial(
            _public_url_only, settings=settings,
        )
        self._min_interval = max(0.0, min_interval)
        self._last_request_at = 0.0
        self._owns_session = session is None
        self.session = session or httpx.AsyncClient(
            headers=dict(DEFAULT_HEADERS),
            timeout=timeout,
            # Pinned connection: resolve once, validate every answer, dial that
            # address (DNS rebinding). The boolean guard in ``_guard`` cannot
            # bind the socket that follows, so it is only the cheap pre-check.
            transport=pinned_transport(settings),
        )

    # ── lifecycle ──────────────────────────────────────────────────────────

    async def aclose(self) -> None:
        """Close the session this transport created (an injected one is left alone)."""
        if self._owns_session:
            await self.session.aclose()

    async def __aenter__(self) -> HentaiChanTransport:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()

    def set_timeout(self, seconds: float) -> None:
        """Narrow this client's per-request ceiling after construction.

        Why a method instead of a constructor argument: the constructor's
        default (``HTTP_TIMEOUT_MEDIUM``, 30 s) is right for gallery and
        reader-page fetches — a cover or a page image can be slow without being
        broken. The SEARCH path is different: the content search answers only
        after every selected source has settled, so one dead site holds the whole
        response for the full ceiling. That caller narrows to
        ``HTTP_TIMEOUT_SHORT`` here, and the download path keeps its long one.

        Both copies are set: ``self.timeout`` is informational for callers, and
        ``self.session.timeout`` is what httpx actually enforces per request
        (``_fetch`` passes no per-request timeout).
        """
        self.timeout = seconds
        self.session.timeout = httpx.Timeout(seconds)

    # ── URL + request plumbing ─────────────────────────────────────────────

    def absolute(self, path_or_url: str) -> str:
        """Resolve a site path against the base URL; absolute URLs pass through."""
        return urljoin(self.base_url + '/', (path_or_url or '').lstrip('/'))

    async def _guard(self, url: str) -> None:
        if await asyncio.to_thread(self._url_guard, url):
            return
        log.warning('hentaichan.request blocked by the SSRF gate', url=url)
        raise HentaiChanBlocked('blocked URL', url=url)

    async def _rate_limit(self) -> None:
        if not self._min_interval:
            return
        elapsed = time.monotonic() - self._last_request_at
        if self._last_request_at and elapsed < self._min_interval:
            await asyncio.sleep(self._min_interval - elapsed)
        self._last_request_at = time.monotonic()

    async def _fetch(
        self,
        path_or_url: str,
        *,
        params: dict | None = None,
        headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        """One guarded GET; raises the typed errors, never a raw ``httpx`` one."""
        url = self.absolute(path_or_url)
        await self._guard(url)
        await self._rate_limit()

        started = time.monotonic()
        try:
            response = await self.session.get(url, params=params, headers=headers)
            response.raise_for_status()
        except SSRFBlocked as exc:
            # The pinned transport refused BEFORE opening a socket: the host is
            # not one this app may let the PROXY resolve (config.TRUSTED_PROXY_HOSTS)
            # or the address is not public. Same shape as the gate's refusal.
            log.warning('hentaichan.request blocked by the SSRF pin', url=url)
            raise HentaiChanBlocked('blocked URL', url=url) from exc
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            log.debug(
                'hentaichan.request',
                url=url,
                status=status,
                duration_ms=round((time.monotonic() - started) * 1000, 1),
            )
            if status == 404:
                raise HentaiChanNotFound(f'not found: {url}', url=url) from exc
            raise HentaiChanUnreachable(f'HTTP {status}: {url}', url=url) from exc
        except httpx.HTTPError as exc:
            log.warning(
                'hentaichan.request failed',
                url=url,
                error_type=type(exc).__name__,
                duration_ms=round((time.monotonic() - started) * 1000, 1),
            )
            raise HentaiChanUnreachable(f'{type(exc).__name__}: {exc}', url=url) from exc

        log.debug(
            'hentaichan.request',
            url=url,
            status=response.status_code,
            duration_ms=round((time.monotonic() - started) * 1000, 1),
        )
        return response

    async def get_html(self, path_or_url: str, *, params: dict | None = None) -> str:
        """GET a page and return decoded HTML (the site is UTF-8)."""
        response = await self._fetch(path_or_url, params=params)
        # DLE pages carry a UTF-8 BOM/meta charset that httpx may not pick up;
        # the owner's scraper forced utf-8 for the same reason.
        response.encoding = 'utf-8'
        return response.text

    async def get_bytes(self, path_or_url: str, *, headers: dict[str, str] | None = None) -> bytes:
        """GET a binary asset (a reader page image)."""
        response = await self._fetch(path_or_url, headers=headers)
        return response.content


__all__ = [
    'BROWSER_UA',
    'DEFAULT_BASE_URL',
    'DEFAULT_HEADERS',
    'MIN_INTERVAL',
    'HentaiChanTransport',
]
