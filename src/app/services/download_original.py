"""Download original file from booru by URL and store in media_dir.

Business logic extracted from routes/misc.py api_download_original
as part of F-28 monolith split.
"""

import asyncio
import ipaddress
import os
import socket
import time
from urllib.parse import urlparse

import httpx
from sqlalchemy import text

from .. import state as _state
from ..config import HTTP_TIMEOUT_MEDIUM, UA, proxy_client_kwargs
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services.content_search_download import resolve_post_stamp, safe_download_extension
from ..services.db_index import coerce_post_date, coerce_post_id
from ..services.trash import trash_file

log = get_logger(__name__)


def _is_private_ip(ip: str) -> bool:
    """True if IP is private/loopback/link-local/unspecified/multicast. ValueError → True (fail closed).

    Same semantics as the guard in routes/media.py (SSRF hardening).
    """
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return True
    return bool(
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_unspecified
        or addr.is_multicast
    )


def _is_public_url(url: str) -> bool:
    """Only http/https URLs whose host resolves to public IPs pass; else False (fail closed)."""
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ('http', 'https'):
            return False
        hostname = parsed.hostname
        if not hostname:
            return False
        results = socket.getaddrinfo(hostname, None)
        resolved = {str(r[4][0]) for r in results}
        if not resolved or any(_is_private_ip(ip) for ip in resolved):
            return False
    except (socket.gaierror, OSError, ValueError):
        return False
    return True


def _validate_download_url(url: str) -> bool:
    """SSRF gate for download-original: *url* must resolve to a public address."""
    if _is_public_url(url):
        return True
    log.error('download-original: blocked non-public URL (SSRF guard)', url=url)
    return False


async def download_and_store_original(
    md5: str, file_url: str, source: str, tags: list[str] | str,
    post_id=None, post_date=None,
) -> dict[str, object]:
    """Download file from *file_url*, store in media_dir under the source dir.

    *post_id* / *post_date* are the source post this file came from, already
    known by the caller from the md5 lookup that produced *file_url*. They are
    written to ``files.post_id`` / ``files.post_date`` (``services.search_v2``
    reads them to derive the "what's new" watermark). ``None`` stores NULL —
    ``mtime`` is never substituted, because it is the download time and always
    later than the post.

    Returns ``{'ok': True, 'path': ..., 'tags': ...}`` on success or
    ``{'error': ...}`` on failure.
    """
    media_dir = _state.settings.get('media_dir', '')
    if not media_dir:
        return {'error': 'media_dir not set'}
    if not await asyncio.to_thread(_validate_download_url, file_url):
        return {'error': 'blocked_url'}
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_MEDIUM, follow_redirects=False, **proxy_client_kwargs(_state.settings)) as client:
        r = await client.get(file_url, headers={'User-Agent': UA})
    if r.status_code != 200:
        return {'error': f'HTTP {r.status_code}'}
    # SSRF defense-in-depth: re-check r.url in case follow_redirects is enabled later.
    if not await asyncio.to_thread(_validate_download_url, str(r.url)):
        return {'error': 'blocked_url'}
    # Extension is attacker-influenced: it comes from the remote URL and it
    # decides what /api/media renders later. Clamped to real media extensions
    # (`.html`/`.svg` on a hostile booru would plant an executable document).
    ext = safe_download_extension(file_url)
    filename = f'{md5}{ext}'

    # Map source to download directory (same logic as content-search)
    source_map = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
    source_dir = source_map.get(source.lower(), source.lower())
    if not source_dir or source_dir == 'unknown':
        source_dir = 'unknown'

    dl_dir = _state.settings.get('downloads_dir', 'Downloads')
    rel_dir = os.path.join(dl_dir, source_dir)
    rel_path = os.path.join(rel_dir, filename)
    dest_dir = os.path.join(media_dir, rel_dir)
    os.makedirs(dest_dir, exist_ok=True)
    dest = os.path.join(dest_dir, filename)
    with open(dest, 'wb') as f:
        f.write(r.content)
    tags_str = ','.join(tags) if isinstance(tags, list) else tags
    ftype = 'image'
    mtime = int(time.time())
    if post_date is None and not post_id:
        # The caller brought no post identity, so spend ONE md5→post lookup (the
        # same query the tag fetch already makes) instead of storing a row whose
        # date nobody knows. Failure is silent by design: the columns stay NULL.
        stamp = await resolve_post_stamp(source, md5=md5, settings=_state.settings)
        post_id, post_date = stamp.get('post_id'), stamp.get('post_date')
    async with get_async_session() as session:
        # Remove sample files from disk first — but never outright: they move
        # into <media_dir>/.mv-trash/. A failed move keeps the file, and with it
        # the DB row, so nothing disappears from the gallery without a target.
        trashed_samples: list[str] = []
        sample_rows = (await session.execute(
            text('SELECT path FROM files WHERE name LIKE :pattern'), {'pattern': f'sample_{md5}%'}
        )).fetchall()
        for (spath,) in sample_rows:
            sample_full = os.path.join(media_dir, spath) if media_dir else spath
            if not os.path.exists(sample_full):
                trashed_samples.append(spath)  # already gone — the row can go
                continue
            entry = await trash_file(sample_full, reason='superseded_by_original', settings=_state.settings)
            if entry is None:
                log.warning(
                    'download-original: could not trash sample file, keeping DB row',
                    spath=spath,
                )
                continue
            trashed_samples.append(spath)
        # Remove sample entries whose files are either trashed or already gone
        for spath in trashed_samples:
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': spath})
        # Insert new file
        await session.execute(
            # TODO(db_index): unify with services/db_index.index_downloaded_file (different column schema — out of P2 scope)
            text('INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, post_date, post_id) '
                 'VALUES (:path, :name, :type, :size, :mtime, :tags, :post_date, :post_id)'),
            {'path': rel_path, 'name': filename, 'type': ftype, 'size': len(r.content), 'mtime': mtime,
             'tags': tags_str,
             'post_date': coerce_post_date(post_date), 'post_id': coerce_post_id(post_id)},
        )
        await session.commit()
    log.info(
        'download-original: saved with tags from',
        filename=filename,
        count=len(tags) if isinstance(tags, list) else 1,
        source=source,
    )
    return {'ok': True, 'path': rel_path, 'tags': tags_str}
