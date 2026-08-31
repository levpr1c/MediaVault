"""Content-search manga folder helpers — extracted from content_search.

check_manga_dir: check if a manga folder already exists for a gid.
"""

import os
import re

from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import load_settings
from ..database import get_async_session


async def check_manga_dir(gid: str, title: str) -> dict | JSONResponse:
    """Check if a manga folder already exists for this gid."""
    if not gid:
        return JSONResponse(status_code=400, content={'error': 'Missing gid'})

    s = load_settings()
    media_dir = s.get('media_dir', '')
    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name) if media_dir else ''
    dir_exists = bool(target_dir and os.path.isdir(target_dir) and os.listdir(target_dir))

    existing_comics = None
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT id, title FROM comics WHERE source=:source AND source_id=:source_id'),
                    {'source': 'nhentai', 'source_id': str(gid)},
                )
            ).fetchone()
        if row:
            existing_comics = {'id': row[0], 'title': row[1]}
    except Exception:
        pass

    return {
        'exists': dir_exists,
        'dir': target_dir if media_dir else '',
        'comics': existing_comics
    }
