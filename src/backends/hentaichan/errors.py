"""Typed failures for the HentaiChan client.

Every error carries a ``reason`` token, so a service layer can put it straight
into the project's ``{'error': snake_string}`` response shape without parsing a
message. Nothing here subclasses ``httpx``: the transport translates transport
and status failures into these types, and a caller that wants to distinguish
"site is down" from "URL was blocked" never has to catch an ``httpx`` class.

``CancelledError`` is a ``BaseException`` and is deliberately NOT wrapped: a
request the client aborted must stay aborted.
"""

from __future__ import annotations


class HentaiChanError(Exception):
    """Base failure of the HentaiChan client; ``reason`` is the API token."""

    reason = 'hentaichan_error'

    def __init__(self, message: str = '', *, url: str = '') -> None:
        super().__init__(message or self.reason)
        self.url = url


class HentaiChanUnreachable(HentaiChanError):
    """Connection error, timeout, or a non-404 HTTP failure."""

    reason = 'unreachable'


class HentaiChanNotFound(HentaiChanError):
    """The site answered 404 — a manga, reader page, or cover is absent."""

    reason = 'not_found'


class HentaiChanBlocked(HentaiChanError):
    """The SSRF gate refused the URL; no request was made."""

    reason = 'blocked_url'
