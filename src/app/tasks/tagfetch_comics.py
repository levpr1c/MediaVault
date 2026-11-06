"""Comics tagfetch background tasks — extracted from routes/tagfetch.py.

Background coroutine for comics auto-create. No route handlers here.
"""

import asyncio
import json
import os
import time
from typing import cast

from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ..config import _MEDIA_EXTS
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services.tagfetch_helpers import (
    _natural_sort_key,
    _walk_tree,
)
from ..state import scan_progress, scan_progress_lock, settings

log = get_logger(__name__)


async def _comics_auto_create_bg(media_dir):
    """Walk Comics/ and Downloads/<comics_sources>/ subdirs, create comics from folders.
    
    Dynamically determines which Downloads/ subfolders contain comics by:
    1. Built-in comics sources: Comics/ and Downloads/nHentai/
    2. ALL first-level folders inside Downloads/ (folder-driven, no registry)

    This ensures HentaiChan and any other download folder is scanned.
    """
    async with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_autocreate'
        scan_progress['current_folder'] = ''
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log.info('comics_auto_create: starting background task')

    created = skipped = errors = 0
    folders = []
    
    # Get settings for directory names
    s = settings
    comics_dir = s.get('comics_dir', 'Comics')
    downloads_dir = s.get('downloads_dir', 'Downloads')

    # Build list of ALL folders to scan for comics:
    # 1. Standard comics directory
    # 2. ALL subfolders inside Downloads/ (regardless of source)
    #    This ensures HentaiChan, nHentai, and any other download folder
    #    with images is scanned for comics
    comics_prefixes = [f'{comics_dir}/']
    
    # Scan ALL folders inside Downloads/ - this is the key fix!
    # Users can have comics in any download folder (HentaiChan, nHentai, etc.)
    # regardless of which source wrote them
    downloads_full_path = os.path.join(media_dir, downloads_dir)
    if os.path.isdir(downloads_full_path):
        try:
            for folder_name in os.listdir(downloads_full_path):
                folder_path = os.path.join(downloads_full_path, folder_name)
                if os.path.isdir(folder_path):
                    # Add this Downloads/subfolder/ to scan prefixes
                    comics_prefixes.append(f'{downloads_dir}/{folder_name}/')
        except (OSError, PermissionError) as e:
            log.error('comics_auto_create: failed to list Downloads/ directory', error=e)
    
    # Sort by length (longest first) to ensure nested paths match correctly
    known_prefixes = sorted(comics_prefixes, key=len, reverse=True)
    
    # Build skip list (root directories themselves - we only want subfolders)
    skip_root_dirs = {comics_dir, downloads_dir}
    for root, dirs, files in await asyncio.to_thread(_walk_tree, media_dir):
        rel = os.path.relpath(root, media_dir)
        if not any(rel.startswith(p) for p in known_prefixes):
            continue
        if rel in skip_root_dirs:
            continue
        img_files = [f for f in files if not f.startswith('.') and os.path.splitext(f)[1].lower() in _MEDIA_EXTS]
        if img_files:
            folders.append((rel, sorted(img_files, key=_natural_sort_key)))

    async with scan_progress_lock:
        scan_progress['total_folders'] = len(folders)
    log.info('comics_auto_create: found comic folders', folders=len(folders))

    for idx, (folder_rel, img_files) in enumerate(folders, 1):
        async with scan_progress_lock:
            scan_progress['folders_done'] = idx
            scan_progress['current_folder'] = folder_rel
        folder_name = os.path.basename(folder_rel)
        try:
            # Check if any file from this folder is already in comic_pages
            existing = None
            async with get_async_session() as session:
                existing = (await session.execute(
                    text('SELECT 1 FROM comic_pages cp JOIN comics c ON cp.comic_id = c.id WHERE cp.file_path LIKE :prefix LIMIT 1'),
                    {'prefix': folder_rel + '/%'}
                )).fetchone()
            if existing:
                log.debug('comics_auto_create: SKIP — already in DB', index=idx, total=len(folders), folder=folder_rel)
                skipped += 1
                continue

            rel_paths = [os.path.join(folder_rel, f) for f in img_files]
            cover = rel_paths[0]

            meta_path = os.path.join(media_dir, folder_rel, 'metadata.json')
            meta_title = folder_name
            # Detect source: built-in nhentai, or comics
            if folder_rel.startswith('Downloads/nHentai/'):
                meta_source = 'nhentai'
            else:
                meta_source = 'comics'
            meta_source_id = ''
            meta_tags_list = []
            meta_tbc = {}
            if os.path.exists(meta_path):
                try:
                    with open(meta_path, encoding='utf-8') as mf:
                        meta = json.load(mf)
                    meta_title = (meta.get('title') or '').strip() or folder_name
                    meta_source = meta.get('source') or meta_source
                    meta_source_id = meta.get('source_id') or ''
                    meta_tags_list = meta.get('tags') or []
                    meta_tbc = meta.get('tags_by_category') or {}
                    log.debug('comics_auto_create: metadata.json found',
                              index=idx, total=len(folders), folder=folder_rel, title=meta_title)
                except Exception as e:
                    log.error('comics_auto_create: metadata.json parse error',
                              index=idx, total=len(folders), folder=folder_rel, error=e)

            tags_set = set()
            async with get_async_session() as session:
                for rp in rel_paths:
                    row = (await session.execute(text('SELECT tags FROM files WHERE path = :path'), {'path': rp})).fetchone()
                    if row and row[0]:
                        for t in row[0].split(','):
                            t = t.strip()
                            if t and not t.startswith('_'):
                                tags_set.add(t)
                for t in meta_tags_list:
                    t = t.strip()
                    if t:
                        tags_set.add(t)

            tags_str = ','.join(sorted(tags_set)) if tags_set else ''

            async with get_async_session() as session:
                try:
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (:title, :cover, :source, :source_id, :tags)'),
                        {'title': meta_title, 'cover': cover, 'source': meta_source, 'source_id': meta_source_id, 'tags': tags_str}
                    )
                    comic_id = cast(CursorResult, c).lastrowid
                    for i, rp in enumerate(rel_paths, 1):
                        await session.execute(text('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (:comic_id, :page_number, :file_path)'),
                                              {'comic_id': comic_id, 'page_number': i, 'file_path': rp})
                    for cat_name, tag_list in meta_tbc.items():
                        await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                                              {'name': cat_name, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')})
                        for tag in tag_list:
                            await session.execute(text("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                                VALUES (:tag, :cat, 'auto', :ts, '') ON CONFLICT(tag_name) DO UPDATE SET
                                    category = excluded.category, last_updated = excluded.last_updated,
                                    site_id = excluded.site_id"""),
                                                  {'tag': tag, 'cat': cat_name, 'ts': int(time.time())})
                    await session.commit()
                    created += 1
                    log.debug('comics_auto_create: CREATED',
                              index=idx, total=len(folders), comic_id=comic_id, title=meta_title,
                              pages=len(rel_paths), tags=len(tags_set),
                              meta_json=1 if os.path.exists(meta_path) else 0)
                except Exception as e:
                    log.error('comics_auto_create: DB ERROR', index=idx, total=len(folders), folder=folder_rel, error=e)
                    errors += 1
        except Exception as e:
            log.error('comics_auto_create: ERROR', index=idx, total=len(folders), folder=folder_rel, error=e)
            errors += 1

    async with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = len(folders)
        scan_progress['total_folders'] = len(folders)
        scan_progress['current_folder'] = ''
    log.info('comics_auto_create: done', created=created, skipped=skipped, errors=errors, total=len(folders))


