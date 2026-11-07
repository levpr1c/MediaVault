"""yande.re (moebooru) — a real source client.

Layers, mirroring ``backends/hentaichan/``:

* ``transport.py`` — the only module that speaks HTTP (async, guarded, proxied,
  rate-spaced, JSON-only).
* ``parsers/`` — pure wire-dict → models; no HTTP, no I/O.
* ``client.py`` — one method per capability the site really has.
* ``factory.py`` — the single construction point the source registry names.
"""

from .client import DEFAULT_LIMIT, YandereClient
from .errors import (
    YandereBlocked,
    YandereBlockedURL,
    YandereError,
    YandereNotFound,
    YandereThrottled,
    YandereUnreachable,
)
from .factory import get_yandere_client
from .models import YanderePost, YandereSearchPage
from .transport import DEFAULT_BASE_URL, MAX_LIMIT

__all__ = [
    'DEFAULT_BASE_URL',
    'DEFAULT_LIMIT',
    'MAX_LIMIT',
    'YandereBlocked',
    'YandereBlockedURL',
    'YandereClient',
    'YandereError',
    'YandereNotFound',
    'YanderePost',
    'YandereSearchPage',
    'YandereThrottled',
    'YandereUnreachable',
    'get_yandere_client',
]
