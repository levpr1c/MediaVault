"""yande.re client factory — the single construction point the registry names.

No credentials exist for this site (the API is public), so unlike
``joyreactor/factory.py`` there is no auth/anonymous choice. The function still
exists because the source registry declares a *module* path as a source's
client, and keeping construction here lets the import stay lazy so a test can
patch the class the same way the hentaichan suites do.

The caller owns the session: use ``async with`` or call ``aclose()``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backends.yandere.client import YandereClient


def get_yandere_client(settings: dict | None = None) -> YandereClient:
    """Build a yande.re client bound to the configured outbound proxy."""
    from backends.yandere.client import YandereClient

    return YandereClient(settings=settings)


__all__ = ['get_yandere_client']
