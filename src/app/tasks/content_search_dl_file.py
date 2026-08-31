"""bg_download_file: загрузка одного файла по URL с индексацией в БД."""

import os
import re
import time
from urllib.parse import urlparse

import httpx
from sqlalchemy import text

from ..config import HTTP_TIMEOUT_LONG, load_settings
from ..database import _ensure_categories, find_file_in_db, get_async_session
from .content_search_helpers import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_file_type,
    _get_image_dimensions,
)


async def bg_download_file(url: str, source: str, tags_str: str, tags_by_category: dict):
    """Download helper that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')
    if not re.match(r'^[a-zA-Z0-9]+$', source):
        raise ValueError('Invalid source name')

    _SOURCE_FOLDER = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
    source = _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = s.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    os.makedirs(target_dir, exist_ok=True)

    filename = os.path.basename(urlparse(url).path) or 'download'
    filename = os.path.basename(filename)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_LONG) as client:
            _headers: dict[str, str] = {'User-Agent': 'MediaVault/1.0'}
            if 'donmai.us' in urlparse(url).netloc:
                _headers['Referer'] = 'https://danbooru.donmai.us/'
            async with client.stream('GET', url, headers=_headers) as r:
                r.raise_for_status()
                with open(target_path, 'wb') as f:
                    async for chunk in r.aiter_bytes(chunk_size=8192):
                        f.write(chunk)
        was_downloaded = True

    if tags_str:
        rel_path = os.path.relpath(target_path, media_dir)
        existing = await find_file_in_db(rel_path)
        ext = os.path.splitext(target_path)[1].lower()
        ftype = _get_file_type(ext)
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        width = height = 0
        if ftype == 'image':
            width, height = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        gd = s.get('gallery_dir', 'Gallery')
        cd = s.get('comics_dir', 'Comics')
        dd = s.get('downloads_dir', 'Downloads')
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        async with get_async_session() as session:
            if existing:
                existing_tags = existing['tags'] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height, mtime=:mtime WHERE path=:path'),
                    {'tags': merged, 'width': width or existing.get('width', 0),
                     'height': height or existing.get('height', 0),
                     'mtime': int(os.path.getmtime(target_path)), 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': os.path.basename(rel_path), 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': width, 'height': height,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            await session.commit()

    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dr = {}
        for sc, tl in tags_by_category.items():
            if isinstance(tl, list):
                dr['tag_' + sc] = tl
        await _ensure_categories(dr)

    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)}