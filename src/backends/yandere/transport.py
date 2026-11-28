"""Async HTTP transport for the yande.re client.

Same shape as ``backends/hentaichan/transport.py`` — one ``httpx.AsyncClient``
per instance, the project's proxy resolution, the project's SSRF gate, typed
errors and a per-instance request spacing — with two differences that the site
itself forces:

* **The User-Agent is the project's bot UA** (``app.config.UA``), not a browser
  impersonation. yande.re asks scripts to identify themselves, and its API is
  documented for scripted use; the HTML-scrape impersonation in the hentaichan
  transport would be the wrong tool here. This was also the point of a measured
  probe: the same URL answered as JSON with any User-Agent and 404 (an nginx
  error page) when the header was stripped, so a real UA is load-bearing.
* **Politeness is explicit**: the site asks for at most ~2 requests/second, so
  ``MIN_INTERVAL`` is 0.5 s between requests on one instance.

A JS / Chinese-wall challenge is the reason ``YandereBlocked`` exists: the
endpoint promises ``application/json``, so an HTML body (or an empty body under a
non-JSON content type) is translated into ``reason='blocked'`` instead of being
parsed into an empty result list. Measured 2026-11-08 from this host: no
challenge seen — ``post.json``, ``tag.json`` and md5 search all answered 200
JSON on every probe; the only refusal observed was the UA-less 404 above.
"""

from __future__ import annotations

import asyncio
import functools
import json
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import urljoin

import httpx

from app.config import HTTP_TIMEOUT_MEDIUM, UA, SSRFBlocked, pinned_transport
from app.logging_setup import get_logger

from .errors import (
    YandereBlocked,
    YandereBlockedURL,
    YandereNotFound,
    YandereThrottled,
    YandereUnreachable,
)

log = get_logger(__name__)

#: The site's own host. Both the API and the file CDN live under it.
DEFAULT_BASE_URL = 'https://yande.re'

#: yande.re documents a hard cap of 100 posts per request.
MAX_LIMIT = 100

DEFAULT_HEADERS = {
    'User-Agent': UA,
    'Accept': 'application/json',
}

#: Per-instance spacing between requests. The site asks for ~2 req/s; 0.5 s is
#: that ceiling expressed as a floor, and matches JoyReactor's transport.
MIN_INTERVAL = 0.5

UrlGuard = Callable[[str], bool]


def _public_url_only(url: str, settings: dict | None = None) -> bool:
    """SSRF gate: True only for http(s) URLs resolving to public addresses.

    Two questions: is the NAME public (the gate), and may the configured PROXY
    resolve that name itself (an http(s) proxy does — the CONNECT target is
    the name, so the host must be one the app trusts).

    Lazy import: ``app.services.download_original`` pulls the DB layer, which a
    backend must not touch at import time (tests/conftest.py patches the DB
    path before any ``app`` import).
    """
    from app.services.download_original import _url_may_be_proxied, _validate_download_url

    if not _validate_download_url(url):
        return False
    return _url_may_be_proxied(url, settings)


class YandereTransport:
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
            # address (DNS rebinding). ``_guard`` stays the cheap pre-check.
            transport=pinned_transport(settings),
        )

    # ── lifecycle ──────────────────────────────────────────────────────────

    async def aclose(self) -> None:
        """Close the session this transport created (an injected one is left alone)."""
        if self._owns_session:
            await self.session.aclose()

    async def __aenter__(self) -> YandereTransport:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()

    def set_timeout(self, seconds: float) -> None:
        """Narrow the per-request ceiling after construction.

        The search path needs this: a content search answers only after every
        selected source settled, so one dead site holds the whole response for
        the full ``HTTP_TIMEOUT_MEDIUM`` (30 s). Both copies are set — the
        attribute is informational for callers, ``session.timeout`` is what httpx
        actually enforces.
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
        log.warning('yandere.request blocked by the SSRF gate', url=url)
        raise YandereBlockedURL('blocked URL', url=url)

    async def _rate_limit(self) -> None:
        if not self._min_interval:
            return
        elapsed = time.monotonic() - self._last_request_at
        if self._last_request_at and elapsed < self._min_interval:
            await asyncio.sleep(self._min_interval - elapsed)
        self._last_request_at = time.monotonic()

    async def _fetch(self, path_or_url: str, *, params: dict | None = None) -> httpx.Response:
        """One guarded GET; raises the typed errors, never a raw ``httpx`` one."""
        url = self.absolute(path_or_url)
        await self._guard(url)
        await self._rate_limit()

        started = time.monotonic()
        try:
            response = await self.session.get(url, params=params)
            response.raise_for_status()
        except SSRFBlocked as exc:
            # The pinned transport refused BEFORE opening a socket: the host is
            # not one this app may let the PROXY resolve (config.TRUSTED_PROXY_HOSTS)
            # or the address is not public. Same shape as the gate's refusal.
            log.warning('yandere.request blocked by the SSRF pin', url=url)
            raise YandereBlockedURL('blocked URL', url=url) from exc
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            log.debug(
                'yandere.request',
                url=url,
                status=status,
                duration_ms=round((time.monotonic() - started) * 1000, 1),
            )
            if status == 404:
                raise YandereNotFound(f'not found: {url}', url=url) from exc
            if status in (403, 421, 429):
                # 403 = access denied, 421 = user throttled, 429 = too many
                # requests. All three are the site refusing THIS client, which
                # is a different message to the user than "site is down".
                if status == 403:
                    raise YandereBlocked(f'HTTP 403: {url}', url=url) from exc
                raise YandereThrottled(f'HTTP {status}: {url}', url=url) from exc
            raise YandereUnreachable(f'HTTP {status}: {url}', url=url) from exc
        except httpx.HTTPError as exc:
            log.warning(
                'yandere.request failed',
                url=url,
                error_type=type(exc).__name__,
                duration_ms=round((time.monotonic() - started) * 1000, 1),
            )
            raise YandereUnreachable(f'{type(exc).__name__}: {exc}', url=url) from exc

        log.debug(
            'yandere.request',
            url=url,
            status=response.status_code,
            duration_ms=round((time.monotonic() - started) * 1000, 1),
        )
        return response

    async def get_json(self, path_or_url: str, *, params: dict | None = None) -> Any:
        """GET an API endpoint and decode JSON, or raise ``YandereBlocked``.

        A challenge page is HTML/JS served at the JSON URL, so the check is on
        the CONTENT, not on the status: 200 + ``text/html`` is a refusal here.
        """
        response = await self._fetch(path_or_url, params=params)

        content_type = (response.headers.get('content-type') or '').lower()
        body = response.text
        if 'json' not in content_type or body.lstrip()[:1] == '<':
            log.warning(
                'yandere.challenge',
                url=str(response.url),
                status=response.status_code,
                content_type=content_type,
                body_head=body[:120],
            )
            raise YandereBlocked(
                f'non-JSON body from {response.url}', url=str(response.url)
            )

        try:
            return json.loads(body)
        except json.JSONDecodeError as exc:
            log.warning(
                'yandere.bad_payload',
                url=str(response.url),
                error_type=type(exc).__name__,
            )
            raise YandereBlocked(f'invalid JSON from {response.url}', url=str(response.url)) from exc


__all__ = [
    'DEFAULT_BASE_URL',
    'DEFAULT_HEADERS',
    'MAX_LIMIT',
    'MIN_INTERVAL',
    'YandereTransport',
]
