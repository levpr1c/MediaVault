"""HentaiChan client factory.

No credentials exist for this site — it is public HTML — so unlike
``joyreactor/factory.py`` there is no auth/anonymous choice to make. The factory
still exists for two reasons: the source registry declares a *module* path as a
source's client, and keeping construction in one function lets the import stay
lazy, so a test can patch the class the same way the JoyReactor suites do.

The caller owns the session: use ``async with`` or call ``aclose()``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backends.hentaichan.client import HentaiChanClient


def get_hentaichan_client(settings: dict | None = None) -> HentaiChanClient:
    """Build a HentaiChan client bound to the configured outbound proxy."""
    from backends.hentaichan.client import HentaiChanClient

    return HentaiChanClient(settings=settings)


__all__ = ['get_hentaichan_client']
