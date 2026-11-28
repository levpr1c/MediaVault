"""Sample → ORIGINAL: the SSRF gate, plus the sample-cleanup wrapper.

This module owns exactly two things now:

1. ``_validate_download_url`` — the SSRF gate for every *validated* download
   (this file, ``services/replace_original.py`` and the hentaichan/yandere
   transports import it). It is the security boundary, not a helper: a URL is
   allowed only when every address its host resolves to is public.
2. ``download_and_store_original`` — the md5-keyed flavour of the ONE shared
   download path (:mod:`app.services.download_post`). Everything about fetching
   and indexing lives there; what is left here is the thing that makes this
   path a *replacement*: the `sample_<md5>` rows this download supersedes are
   moved into ``<media_dir>/.mv-trash/`` and their DB rows deleted first.

Deleting a sample is not a delete: ``services.trash.trash_file`` moves it, and a
failed move keeps both the file and its row, so nothing ever vanishes from the
gallery without a target. That asymmetry is why this step is not in the shared
function — no other caller has samples to clean up.
"""

import os
import socket  # noqa: F401 — tests stub `guard.socket.getaddrinfo`; it is the shared module
from urllib.parse import urlparse

from sqlalchemy import text

from .. import state as _state
from ..config import SSRFBlocked, blocked_address, proxy_may_resolve, resolve_public_addresses
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services.content_search_download import resolve_post_stamp
from ..services.download_post import download_post_original
from ..services.trash import trash_file

log = get_logger(__name__)


def _is_private_ip(ip: str) -> bool:
    """True unless *ip* is a globally routable unicast address. ValueError → True (fail closed).

    Classification lives in `app.config.blocked_address` so the DNS gate and the
    pinned transport (`PinnedAsyncTransport`) answer with one rule; the copy in
    `routes/media.py` is still kept in sync with it (SSRF hardening).

    Решается через `is_global`, а не через перечень «плохих» флагов: перечень
    пропускал shared address space `100.64.0.0/10` (CGNAT: `is_private` = False,
    `is_global` = False), то есть `http://100.64.0.1/...` проходил гейт, сервер
    скачивал тело в `media_dir`, и тот же пользователь читал его через
    `/api/media`. Multicast исключён отдельно: `224.0.0.1` в Python отдаёт
    `is_global` = True.
    """
    return blocked_address(ip)


def _is_public_url(url: str) -> bool:
    """Only http/https URLs whose host resolves to public IPs pass; else False (fail closed)."""
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ('http', 'https'):
            return False
        hostname = parsed.hostname
        if not hostname:
            return False
        resolve_public_addresses(hostname, parsed.port)
    except (SSRFBlocked, ValueError):
        return False
    return True


def _validate_download_url(url: str) -> bool:
    """SSRF gate for download-original: *url* must resolve to a public address.

    A fast PRE-CHECK, not the security boundary: the boolean cannot bind the
    connection that follows, so the actual fetch goes through
    `app.config.PinnedAsyncTransport`, which resolves once, validates every
    answer and dials that address (DNS-rebinding fix). A `True` here never
    permits a connection the transport would refuse.
    """
    if _is_public_url(url):
        return True
    log.error('download-original: blocked non-public URL (SSRF guard)', url=url)
    return False


def _url_may_be_proxied(url: str, settings: dict | None = None) -> bool:
    """May the configured PROXY be left to resolve *url*'s host itself?

    The gate above answers "is the NAME public"; the proxy decides WHO
    resolves it. A SOCKS proxy is handed the ADDRESS (the app pins the name),
    so it resolves nothing. An http(s) proxy resolves the name itself (the
    CONNECT target is the name), so "the name is public" says nothing about
    the socket that will be opened — such a URL is refused unless the host is
    one this app trusts (`app.config.TRUSTED_PROXY_HOSTS`).
    """
    if proxy_may_resolve(url, settings):
        return True
    log.error('download-original: blocked — the proxy would resolve the name', url=url)
    return False


async def _trash_superseded_samples(md5: str, media_dir: str) -> None:
    """Move ``sample_<md5>%`` files to trash and drop the rows we could move.

    A file that is already gone loses its row (there is nothing left to keep a
    target for); a file that cannot be moved keeps its row — the download still
    proceeds, but the gallery must not lose an entry that still exists.
    """
    trashed: list[str] = []
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT path FROM files WHERE name LIKE :pattern'),
            {'pattern': f'sample_{md5}%'},
        )).fetchall()
        for (sample_path,) in rows:
            full = os.path.join(media_dir, sample_path) if media_dir else sample_path
            if not os.path.exists(full):
                trashed.append(sample_path)  # already gone — the row can go
                continue
            entry = await trash_file(
                full, reason='superseded_by_original', settings=_state.settings,
            )
            if entry is None:
                log.warning(
                    'download-original: could not trash sample file, keeping DB row',
                    spath=sample_path,
                )
                continue
            trashed.append(sample_path)
        for sample_path in trashed:
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': sample_path})
        if trashed:
            await session.commit()


async def download_and_store_original(
    md5: str, file_url: str, source: str, tags: list[str] | str,
    post_id=None, post_date=None,
) -> dict[str, object]:
    """Download the original for *md5* and store it under ``Downloads/<Site>``.

    *post_id* / *post_date* are the source post this file came from, already
    known by the caller from the md5 lookup that produced *file_url*. They are
    written to ``files.post_id`` / ``files.post_date`` (``services.search_v2``
    reads them to derive the "what's new" watermark). ``None`` stores NULL —
    ``mtime`` is never substituted, because it is the download time and always
    later than the post.

    When the caller knows neither, ONE md5→post lookup answers both (that md5 IS
    the post key on every booru this app talks to). Best effort: a date that
    cannot be read stays NULL rather than failing the download.

    The file is named ``<md5><safe ext>`` — the same key that identifies the
    sample it replaces — and every ``sample_<md5>%`` row is retired first.

    Returns ``{'ok': True, 'path': ..., 'tags': ...}`` on success or
    ``{'error': ...}`` on failure.
    """
    settings = _state.settings
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return {'error': 'media_dir not set'}

    async def _stamp(_path: str) -> dict:
        return await resolve_post_stamp(source, md5=md5, settings=settings)

    async def _retire_samples() -> None:
        await _trash_superseded_samples(md5, media_dir)

    result = await download_post_original(
        source=source,
        file_url=file_url,
        tags=tags,
        post_id=post_id,
        post_date=post_date,
        settings=settings,
        md5=md5,
        overwrite=True,
        include_mtime=True,
        validate_url=True,
        # Only when the caller brought no post identity at all — the same
        # condition this path has always used.
        stamp_resolver=_stamp if (post_date is None and not post_id) else None,
        before_index=_retire_samples,
    )
    if 'error' in result:
        return {'error': result['error']}
    log.info(
        'download-original: saved with tags from',
        filename=os.path.basename(str(result.get('path') or '')),
        count=len(tags) if isinstance(tags, list) else 1,
        source=source,
    )
    return {'ok': True, 'path': result['path'], 'tags': result['tags']}
