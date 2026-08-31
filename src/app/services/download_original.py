"""Download original file from booru by URL and store in media_dir.

Business logic extracted from routes/misc.py api_download_original
as part of F-28 monolith split.
"""

import os
import time

import httpx
from sqlalchemy import text

from .. import state as _state
from ..config import HTTP_TIMEOUT_MEDIUM, UA
from ..database import get_async_session
from ..helpers import log_info_green, log_warning


async def download_and_store_original(
    md5: str, file_url: str, source: str, tags: list[str] | str,
) -> dict[str, object]:
    """Download file from *file_url*, store in media_dir under the source dir.

    Returns ``{'ok': True, 'path': ..., 'tags': ...}`` on success or
    ``{'error': ...}`` on failure.
    """
    media_dir = _state.settings.get('media_dir', '')
    if not media_dir:
        return {'error': 'media_dir not set'}
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_MEDIUM) as client:
        r = await client.get(file_url, headers={'User-Agent': UA})
    if r.status_code != 200:
        return {'error': f'HTTP {r.status_code}'}
    ext = os.path.splitext(file_url.split('?')[0])[1] or '.jpg'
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
    async with get_async_session() as session:
        # Remove sample files from disk first
        sample_rows = (await session.execute(
            text('SELECT path FROM files WHERE name LIKE :pattern'), {'pattern': f'sample_{md5}%'}
        )).fetchall()
        for (spath,) in sample_rows:
            sample_full = os.path.join(media_dir, spath) if media_dir else spath
            try:
                if os.path.exists(sample_full):
                    os.remove(sample_full)
            except OSError as e:
                log_warning('download-original: could not delete sample file %s: %s', spath, e)
        # Remove sample entries for this md5
        await session.execute(text('DELETE FROM files WHERE name LIKE :pattern'), {'pattern': f'sample_{md5}%'})
        # Insert new file
        await session.execute(
            text('INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (:path, :name, :type, :size, :mtime, :tags)'),
            {'path': rel_path, 'name': filename, 'type': ftype, 'size': len(r.content), 'mtime': mtime, 'tags': tags_str},
        )
        await session.commit()
    log_info_green('download-original: saved %s with %d tags from %s', filename, len(tags) if isinstance(tags, list) else 1, source)
    return {'ok': True, 'path': rel_path, 'tags': tags_str}
