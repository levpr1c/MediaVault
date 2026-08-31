"""bg_download_manga: загрузка nhentai-галереи с индексацией в БД."""

import asyncio
import os
import re
import time
from typing import cast

import httpx
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ..config import HTTP_TIMEOUT_MEDIUM, load_settings
from ..database import _NHENTAI_TYPE_MAP, find_file_in_db, get_async_session
from ..helpers import log_debug, log_error, log_info
from .content_search_helpers import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_image_dimensions,
)


async def bg_download_manga(gid, media_id, num_pages, title, tags_str, overwrite=False):
    """Download helper for manga that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)

    # If overwrite requested, delete existing files
    if overwrite and os.path.isdir(target_dir):
        for f in os.listdir(target_dir):
            fp = os.path.join(target_dir, f)
            try:
                if os.path.isfile(fp):
                    os.remove(fp)
            except Exception:
                pass
        log_info('[BgTask] manga gid=%s: cleared existing files for re-download', gid)

    os.makedirs(target_dir, exist_ok=True)

    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        async with httpx.AsyncClient() as client:
            r = await client.get(f'https://nhentai.net/api/v2/galleries/{gid}', timeout=HTTP_TIMEOUT_MEDIUM,
                                headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'})
            if r.status_code == 200:
                d = r.json()
                for t in d.get('tags', []):
                    name = t.get('name', '')
                    ttype = t.get('type', 'tag')
                    if name:
                        api_tags.append(name)
                        api_tag_types[name] = ttype
                pages = d.get('pages', [])
                for _i, pg in enumerate(pages, 1):
                    path = pg.get('path', '')
                    if path:
                        page_urls.append(f"https://i.nhentai.net/{path}")
    except Exception:
        pass
    # Merge frontend tags with API tags
    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))
        log_debug('[BgTask] manga gid=%s: merged %d API tags with frontend tags -> %d total', gid, len(api_tags), len(all_tags))
    if not page_urls:
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    async def _dl(url, path):
        async with httpx.AsyncClient() as client:
            r = await client.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=HTTP_TIMEOUT_MEDIUM)
            r.raise_for_status()
            with open(path, 'wb') as f:
                f.write(r.content)

    downloaded = {}
    errors = 0
    dl_tasks = []
    dl_meta = []
    for n, url in enumerate(page_urls, 1):
        ext = url.rsplit('.', 1)[-1]
        filename = str(n) + '.' + ext
        target_path = os.path.join(target_dir, filename)
        if os.path.exists(target_path):
            downloaded[n] = (target_path, filename, ext)
            continue
        dl_tasks.append(_dl(url, target_path))
        dl_meta.append((n, filename, ext))
    total_pages = len(page_urls)
    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log_error('[BgTask] manga gid=%s: page %d FAILED: %s', gid, n, result)
            errors += 1
        else:
            downloaded[n] = (os.path.join(target_dir, filename), filename, ext)
            done = len(downloaded)
            log_debug('[BgTask] manga gid=%s: page %d/%d downloaded (%d/%d)',
                     gid, n, total_pages, done, total_pages)

    count = 0
    log_debug('[BgTask] manga gid=%s: saving %d pages to DB...', gid, len(downloaded))
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = 'image'
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        w, h = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        existing = await find_file_in_db(rel_path)
        async with get_async_session() as session:
            if existing:
                existing_tags = existing['tags'] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height WHERE path=:path'),
                    {'tags': merged, 'width': w or existing.get('width', 0),
                     'height': h or existing.get('height', 0), 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': filename, 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            # Save individual tags to file_tags table
            if api_tags:
                for tag in api_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': 'nhentai'}
                    )
            await session.commit()
        count += 1

    comics_id = None
    if count > 0:
        try:
            async with get_async_session() as session:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': 'nhentai', 'source_id': str(gid)}
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    if tags_str:
                        await session.execute(
                            text('UPDATE comics SET tags=:tags WHERE id=:id'),
                            {'tags': tags_str, 'id': comics_id}
                        )
                    await session.commit()
                    log_info('[BgTask] manga gid=%s: comics already exists id=%d, updated tags', gid, comics_id)
                else:
                    comics_title = title or 'NHentai #' + str(gid)
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f))
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover, :source, :source_id, :tags)'),
                        {'title': comics_title, 'cover': cover, 'source': 'nhentai',
                         'source_id': str(gid), 'tags': tags_str or None}
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p}
                        )
                    await session.commit()
                    log_info('[BgTask] manga gid=%s: comics created id=%d title="%s" pages=%d tags=%d',
                             gid, comics_id, comics_title, len(pages_rel), len(api_tags))
        except Exception as e:
            log_error('[BgTask] Comics auto-create failed for gid=%s: %s', gid, e)

    # Insert NHentai tags into tag_category_members for left panel
    if api_tags and api_tag_types:
        try:
            async with get_async_session() as session:
                for _ntype, cat in _NHENTAI_TYPE_MAP.items():
                    await session.execute(
                        text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                        {'name': cat, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')}
                    )
                for tag_name in api_tags:
                    ntype = api_tag_types.get(tag_name, 'tag')
                    cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                    await session.execute(
                        text("""
                            INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (:tag, :cat, 'nhentai', :ts, '')
                            ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = 'nhentai',
                                last_updated = excluded.last_updated,
                                site_id = excluded.site_id
                        """),
                        {'tag': tag_name, 'cat': cat, 'ts': int(time.time())}
                    )
                await session.commit()
                log_info('[BgTask] manga gid=%s: inserted %d tags into tag_category_members',
                         gid, len(api_tags))
        except Exception as e:
            log_error('[BgTask] Failed to insert NHentai categories for gid=%s: %s', gid, e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}