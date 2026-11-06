"""HentaiChan (hentaichan.live / x9.h-chan.me) — a real source client.

Replaces the owner's ``h-chan-module`` plugin as a plain library: the same site
knowledge, but no ``plugins.*`` import, no routes registered on the app, no
``app.state`` access, no synchronous ``httpx`` inside the event loop.

Layers:

* ``transport.py`` — the only module that speaks HTTP (async, guarded, proxied).
* ``parsers/`` — pure HTML → models; selectors are the site's DOM.
* ``client.py`` — one method per capability the site really has.
* ``factory.py`` — the single construction point the source registry names.
"""

from .client import HentaiChanClient
from .errors import HentaiChanBlocked, HentaiChanError, HentaiChanNotFound, HentaiChanUnreachable
from .factory import get_hentaichan_client
from .models import MangaDetails, MangaPage, MangaSearchResult, SearchResultPage
from .transport import DEFAULT_BASE_URL

__all__ = [
    'DEFAULT_BASE_URL',
    'HentaiChanBlocked',
    'HentaiChanClient',
    'HentaiChanError',
    'HentaiChanNotFound',
    'HentaiChanUnreachable',
    'MangaDetails',
    'MangaPage',
    'MangaSearchResult',
    'SearchResultPage',
    'get_hentaichan_client',
]
