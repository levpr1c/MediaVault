"""Typed failures for the yande.re client.

Same contract as ``backends/hentaichan/errors.py``: every failure carries a
``reason`` token that a service layer can put straight into the project's
``{'error': snake_string}`` shape, and nothing subclasses ``httpx`` — the
transport translates transport, status and payload failures into these types.

``CancelledError`` is a ``BaseException`` and is deliberately NOT wrapped: a
request the client aborted must stay aborted.
"""

from __future__ import annotations


class YandereError(Exception):
    """Base failure of the yande.re client; ``reason`` is the API token."""

    reason = 'yandere_error'

    def __init__(self, message: str = '', *, url: str = '') -> None:
        super().__init__(message or self.reason)
        self.url = url


class YandereUnreachable(YandereError):
    """Connection error, timeout, or a 5xx/other HTTP failure."""

    reason = 'unreachable'


class YandereNotFound(YandereError):
    """The site answered 404 — the post or the endpoint is absent."""

    reason = 'not_found'


class YandereBlocked(YandereError):
    """The site refused: 403, a JS/Chinese-wall challenge page, or a non-JSON body.

    This is the reason a challenge must become. Moebooru answers ``post.json``
    with ``application/json`` in normal operation, so an HTML document (or an
    empty body where JSON was promised) means the request never reached the API
    — the SPA renders this token instead of an empty wall.
    """

    reason = 'blocked'


class YandereThrottled(YandereError):
    """421 (user throttled) or 429 from the site's own rate guard."""

    reason = 'throttled'


class YandereBlockedURL(YandereError):
    """The SSRF gate refused the URL; no request was made."""

    reason = 'blocked_url'
