"""Static registry of the external sources MediaVault already knows about.

This module replaced plugin discovery: instead of asking every importable
plugin what sites it registers, the app reads one frozen table. The plugin
loader itself is gone (pass 2c), so this table is the only source of site
identity — callers use ``get()``/``is_comics()`` and fall back to their old
behaviour for ids this registry does not know.

``kind`` is the split that will change behaviour later:

* ``gallery`` — ordinary image boards; their downloads are gallery rows.
* ``comics``  — manga/comic collections (nhentai, hentaichan); hidden from the
  gallery feed and used to drive the split comics viewer.

The ids below are the ones already written by settings, routes and the download
folder map — they are not invented here. Evidence per id:

* ``rule34`` / ``danbooru`` / ``nhentai`` / ``ehentai`` — ``backends._DEFAULT_BACKEND``
  and the credential keys in ``credential_store.SITE_CREDENTIAL_FIELDS``.
* ``realbooru`` / ``gelbooru`` / ``e621`` — ``services/source_testing._EXTRA_SOURCES``
  and the clients in ``services/booru_client.py``.
* ``joyreactor`` — ``_EXTRA_SOURCES`` plus its own transport in ``backends/joyreactor/``.
* ``hentaichan`` — named by the comics tests and by the old plugin loader
  (deleted in pass 2c); it now has its own async client in
  ``backends/hentaichan/``, replacing the plugin rather than vendoring it.
* ``yandere`` — not an id any earlier build wrote; it arrives with the source
  itself. Its spelling is the site's own (no alias: ``yande.re`` is a display
  name, never an id), and the content-search token the SPA sends is ``yandere``
  too, so a ``sites=yandere`` request lands on the entry below.

The ``comics`` value written to ``comics.source`` by ``tasks/tagfetch_comics.py``
is deliberately absent: that is a local folder-provenance marker with no client,
not an external source, and it must never appear in a source picker.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from types import MappingProxyType
from typing import Final

__all__ = [
    'ALLOWED_CAPABILITIES',
    'SOURCES',
    'Source',
    'SourceKind',
    'all_sources',
    'by_kind',
    'comics_source_ids',
    'get',
    'is_comics',
]


class SourceKind(StrEnum):
    """How a source's downloads are presented.

    ``GALLERY`` sources feed the gallery wall; ``COMICS`` sources are hidden
    from it and drive the split manga viewer instead.
    """

    GALLERY = 'gallery'
    COMICS = 'comics'


# The closed vocabulary for ``Source.capabilities``. Kept separate from the
# admin ping-test vocabulary ('ping', 'preview') on purpose: those describe a
# diagnostic probe, these describe what a Source can actually do for the app.
ALLOWED_CAPABILITIES: Final[frozenset[str]] = frozenset({'search', 'details', 'download', 'pages'})


@dataclass(frozen=True, slots=True)
class Source:
    """One external site the app can talk to.

    Attributes:
        id: Canonical id already used by settings, routes and the download
            folder map. Never a display name and never an alias (``r34``,
            ``dan``, ``eh`` are aliases, not ids).
        label: Human-facing name; matches the download-folder spelling in
            ``services/content_search_download._SOURCE_FOLDER`` where one exists.
        kind: Gallery or comics — see ``SourceKind``.
        capabilities: Subset of ``ALLOWED_CAPABILITIES``, derived from what the
            built-in client implements today rather than from aspiration.
        client: Importable *module* path of the built-in client (a module, not a
            symbol, so ``importlib.util.find_spec`` can validate it), or None
            when the source has no implementation yet.
    """

    id: str
    label: str
    kind: SourceKind
    capabilities: frozenset[str]
    client: str | None


# Read-only so the table cannot be mutated at runtime; a frozen mapping is the
# point of replacing a discovery scan with a declaration.
SOURCES: Mapping[str, Source] = MappingProxyType(
    {
        # Rule34 and Danbooru: search + md5 fetch (details) live in
        # backends/api_raw.py, download in services/content_search_download.py.
        # No pages capability: a post is a single file, not a page list.
        'rule34': Source(
            id='rule34',
            label='Rule34',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'details', 'download'}),
            client='backends.api_raw',
        ),
        'danbooru': Source(
            id='danbooru',
            label='Danbooru',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'details', 'download'}),
            client='backends.api_raw',
        ),
        # nhentai is the one source with a full pipeline: search
        # (_search_nhentai), details (_fetch_nhentai), download
        # (tasks/content_search_dl_manga.py) and pages (_fetch_nhentai's
        # page_urls feed the split viewer).
        'nhentai': Source(
            id='nhentai',
            label='nHentai',
            kind=SourceKind.COMICS,
            capabilities=frozenset({'search', 'details', 'download', 'pages'}),
            client='backends.api_raw',
        ),
        # e-hentai has metadata only: api_raw.search() returns an empty result
        # for it, and source_testing._SOURCE_CAPABILITIES lists ping+details.
        'ehentai': Source(
            id='ehentai',
            label='E-Hentai',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'details'}),
            client='backends.api_raw',
        ),
        # JoyReactor is the only source with a client factory rather than a
        # class: backends/joyreactor/factory.get_joyreactor_client() picks the
        # auth or anonymous client from settings.
        'joyreactor': Source(
            id='joyreactor',
            label='JoyReactor',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'details', 'download', 'pages'}),
            client='backends.joyreactor.factory',
        ),
        # The three booru clients expose search() only; they are absent from
        # backends._DEFAULT_BACKEND, so fetch/details never dispatch to them.
        'realbooru': Source(
            id='realbooru',
            label='Realbooru',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'download'}),
            client='app.services.booru_client',
        ),
        'gelbooru': Source(
            id='gelbooru',
            label='Gelbooru',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'download'}),
            client='app.services.booru_client',
        ),
        'e621': Source(
            id='e621',
            label='E621',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'download'}),
            client='app.services.booru_client',
        ),
        # yande.re is an ordinary booru (moebooru): search over /post.json, md5
        # lookup for details, single-file download. No pages capability — a post
        # is one image or one video, never a page list. Its client is the async
        # rewrite in backends/yandere/ (transport + pure parser + factory), not
        # api_raw: moebooru speaks its own JSON shape, described in
        # backends/yandere/parsers/post.py.
        'yandere': Source(
            id='yandere',
            label='Yande.re',
            kind=SourceKind.GALLERY,
            capabilities=frozenset({'search', 'details', 'download'}),
            client='backends.yandere.factory',
        ),
        # hentaichan is a comics source with its own client in
        # backends/hentaichan/ (an async rewrite of the owner's h-chan-module
        # plugin — no plugins.* import, no app-level routes, no blocking httpx).
        # Capabilities are what the site really exposes: search, details, the
        # reader page list, and per-page download. The RAR archives the site
        # links are NOT downloaded by the app, so nothing here claims a
        # whole-manga download.
        'hentaichan': Source(
            id='hentaichan',
            label='HentaiChan',
            kind=SourceKind.COMICS,
            capabilities=frozenset({'search', 'details', 'pages', 'download'}),
            client='backends.hentaichan.factory',
        ),
    }
)


def get(source_id: str) -> Source | None:
    """Return the entry for *source_id*, or None when the id is unknown."""
    return SOURCES.get(source_id)


def all_sources() -> tuple[Source, ...]:
    """Every known source in declaration order (stable for pickers and tests)."""
    return tuple(SOURCES.values())


def by_kind(kind: SourceKind) -> tuple[Source, ...]:
    """Every source whose ``kind`` equals *kind*, in declaration order."""
    return tuple(source for source in SOURCES.values() if source.kind == kind)


def comics_source_ids() -> frozenset[str]:
    """Ids of the sources whose downloads belong to the comics surface."""
    return frozenset(source.id for source in SOURCES.values() if source.kind == SourceKind.COMICS)


def is_comics(source_id: str) -> bool:
    """Report whether *source_id* is a comics source.

    Unknown ids return False instead of raising: settings files and on-disk
    paths can still carry ids this registry does not know (for example a source
    name from an older install), and every caller must keep working through that.
    """
    source = SOURCES.get(source_id)
    return source is not None and source.kind == SourceKind.COMICS
