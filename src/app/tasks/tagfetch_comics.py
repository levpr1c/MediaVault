"""Comics tagfetch background tasks — extracted from routes/tagfetch.py.

Background coroutines for comics auto-tagfetch, comics auto-create, and comics
metadata enrichment. No route handlers here.
"""

import asyncio
import json
import os
import re
import time
from typing import cast

import httpx
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from backends import fetch_tags

from ..config import (
    API_DELAY,
    _MEDIA_EXTS,
    _safe_media_path,
    HTTP_TIMEOUT_MEDIUM,
)
from ..database import (
    _NHENTAI_TYPE_MAP,
    _ensure_categories,
    _ensure_r34_categories,
    _has_non_meta_tags,
    find_file_in_db,
    get_async_session,
)
from ..helpers import log_debug, log_error, log_info
from ..plugins import get_plugin_for_site, get_plugin_site_folders
from ..state import settings
from ..services.media_helpers import (
    _md5_from_filename,
    compute_md5,
    get_file_type as _get_file_type,
    get_image_dimensions as _get_image_dimensions,
)
from ..services.tagfetch_helpers import (
    _natural_sort_key,
    _walk_tree,
    merge_tags,
)
from ..state import api_cache, md5_cache, scan_progress, scan_progress_lock, settings
from ..tasks.scan import (
    ensure_auto_scan_table,
    ensure_scan_results_table,
    get_auto_tags,
    is_auto_scanned,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
    was_tags_not_found,
)


async def _comics_auto_tagfetch_bg(media_dir):
    """Walk Comics/ and Downloads/nHentai/, fetch tags via R34+Dan, save to DB."""
    async with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_tagfetch'
        scan_progress['current_folder'] = 'tagfetch'
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('comics_auto_tagfetch: starting background task')

    all_files = []
    for root, dirs, files in await asyncio.to_thread(_walk_tree, media_dir):
        for f in files:
            if f.startswith('.'):
                continue
            rel = os.path.relpath(os.path.join(root, f), media_dir)
            if rel.startswith('Comics/') or rel.startswith('Downloads/nHentai/'):
                all_files.append(rel)

    total = len(all_files)
    log_info('comics_auto_tagfetch: found %d files', total)

    await ensure_auto_scan_table()
    await ensure_scan_results_table()

    saved = errors = skipped = 0
    for idx, rel_path in enumerate(all_files, 1):
        try:
            filepath = _safe_media_path(rel_path, settings)
            if not filepath or not os.path.exists(filepath):
                skipped += 1
                continue

            existing = await find_file_in_db(rel_path)
            if existing and _has_non_meta_tags(existing['tags']):
                skipped += 1
                continue
            # Ленивый импорт: обратное ребро scan_markers → этот модуль на
            # уровне модуля образовал бы цикл (см. tagfetch_gallery.py).
            from ..tasks.scan_markers import should_skip_scan

            skip, _reason = await should_skip_scan(rel_path)
            if skip:
                skipped += 1
                continue

            fname_md5 = _md5_from_filename(os.path.basename(rel_path))
            md5 = md5_cache.get(rel_path)
            if not md5:
                md5 = fname_md5 or await asyncio.to_thread(compute_md5, filepath)
                md5_cache[rel_path] = md5

            r34_result = await fetch_tags('rule34', md5, settings)
            await asyncio.sleep(API_DELAY)
            api_cache[f'{md5}_r34'] = r34_result
            dan_result = await fetch_tags('danbooru', md5, settings)
            await asyncio.sleep(API_DELAY)
            api_cache[f'{md5}_dan'] = dan_result

            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            # Content MD5 fallback if filename-MD5 only hit one site
            if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                content_md5 = await asyncio.to_thread(compute_md5, filepath)
                if content_md5 != fname_md5:
                    if not r34_tags:
                        r34_result = await fetch_tags('rule34', content_md5, settings)
                        await asyncio.sleep(API_DELAY)
                        api_cache[f'{content_md5}_r34'] = r34_result
                    if not dan_tags:
                        dan_result = await fetch_tags('danbooru', content_md5, settings)
                        await asyncio.sleep(API_DELAY)
                        api_cache[f'{content_md5}_dan'] = dan_result
                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            # Filename MD5 fallback if content MD5 found nothing
            if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                r34_result = await fetch_tags('rule34', fname_md5, settings)
                await asyncio.sleep(API_DELAY)
                api_cache[f'{fname_md5}_r34'] = r34_result
                dan_result = await fetch_tags('danbooru', fname_md5, settings)
                await asyncio.sleep(API_DELAY)
                api_cache[f'{fname_md5}_dan'] = dan_result
                r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            all_tags = list(set(r34_tags + dan_tags))
            has_tags = bool(all_tags)

            # Пустой ответ может означать недоступность, а не промах. Импорт
            # ленивый: tagfetch_scan тянет _do_lookup из этого пакета на уровне
            # модуля, и прямой импорт замкнул бы цикл.
            unreachable: list[str] = []
            if not has_tags:
                from ..services.tagfetch_scan import source_reachable

                if not await source_reachable('rule34'):
                    unreachable.append('rule34')
                if not await source_reachable('danbooru'):
                    unreachable.append('danbooru')

            if has_tags:
                await mark_auto_scanned(rel_path)
                await mark_tags_found(rel_path)
            elif not unreachable:
                await mark_auto_scanned(rel_path)
                await mark_tags_not_found(rel_path)
            else:
                log_error('comics_auto_tagfetch[%d/%d] %s: source unreachable (%s) — verdict withheld',
                          idx, total, rel_path, '+'.join(unreachable))

            if has_tags:
                async with get_async_session() as session:
                    existing_tags = existing['tags'] if existing else ''
                    auto_tags_str = await get_auto_tags(filepath)
                    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
                    merged = merge_tags(existing_tags, all_tags + auto_tags_list)

                    if existing:
                        await session.execute(text('UPDATE files SET tags = :tags WHERE path = :path'), {'tags': merged, 'path': rel_path})
                    else:
                        fname = os.path.basename(rel_path)
                        ext = os.path.splitext(fname)[1].lower()
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(filepath)
                        mtime = int(os.path.getmtime(filepath))
                        w, h = await asyncio.to_thread(_get_image_dimensions, filepath) if ftype in ('image', 'video') else (0, 0)
                        await session.execute(
                            # TODO(db_index): unify with services/db_index.index_downloaded_file (different column schema — out of P2 scope)
                            text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                                 'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at)'),
                            {'path': rel_path, 'name': fname, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': w, 'height': h, 'created_at': int(time.time())}
                        )
                    await session.commit()

                if dan_tags:
                    await _ensure_categories(dan_result)
                if r34_tags:
                    r34_info = r34_result.get('tag_info') if isinstance(r34_result, dict) else None
                    await _ensure_r34_categories(r34_tags, r34_info)

            if total > 0 and idx % 10 == 0:
                async with scan_progress_lock:
                    scan_progress['folders_done'] = idx
                    scan_progress['total_folders'] = total
                    scan_progress['current_folder'] = rel_path

            saved += 1
            log_debug('comics_auto_tagfetch[%d/%d] %s tags=%d', idx, total, rel_path, len(all_tags))

        except Exception as e:
            log_error('comics_auto_tagfetch[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
            errors += 1

    async with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log_info('comics_auto_tagfetch done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)


async def _comics_auto_create_bg(media_dir):
    """Walk Comics/ and Downloads/<comics_sources>/ subdirs, create comics from folders.
    
    Dynamically determines which Downloads/ subfolders contain comics by:
    1. Built-in comics sources: Comics/ and Downloads/nHentai/
    2. Plugin folders that are marked as comics sources (via _is_comics_source check)
    
    This ensures HentaiChan and other comics-only plugin folders are scanned.
    """
    async with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_autocreate'
        scan_progress['current_folder'] = ''
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('comics_auto_create: starting background task')

    created = skipped = errors = 0
    folders = []
    
    # Get settings for directory names
    s = settings
    comics_dir = s.get('comics_dir', 'Comics')
    downloads_dir = s.get('downloads_dir', 'Downloads')

    # Build list of ALL folders to scan for comics:
    # 1. Standard comics directory
    # 2. ALL subfolders inside Downloads/ (regardless of plugin status)
    #    This ensures HentaiChan, nHentai, and any other download folder
    #    with images is scanned for comics
    comics_prefixes = [f'{comics_dir}/']
    
    # Scan ALL folders inside Downloads/ - this is the key fix!
    # Users can have comics in any download folder (HentaiChan, nHentai, etc.)
    # regardless of whether a plugin is loaded or not
    downloads_full_path = os.path.join(media_dir, downloads_dir)
    if os.path.isdir(downloads_full_path):
        try:
            for folder_name in os.listdir(downloads_full_path):
                folder_path = os.path.join(downloads_full_path, folder_name)
                if os.path.isdir(folder_path):
                    # Add this Downloads/subfolder/ to scan prefixes
                    comics_prefixes.append(f'{downloads_dir}/{folder_name}/')
        except (OSError, PermissionError) as e:
            log_error('comics_auto_create: failed to list Downloads/ directory: %s', e)
    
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
    log_info('comics_auto_create: found %d comic folders', len(folders))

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
                log_debug('comics_auto_create[%d/%d] SKIP %s — already in DB', idx, len(folders), folder_rel)
                skipped += 1
                continue

            rel_paths = [os.path.join(folder_rel, f) for f in img_files]
            cover = rel_paths[0]

            meta_path = os.path.join(media_dir, folder_rel, 'metadata.json')
            meta_title = folder_name
            # Detect source: built-in nhentai, plugin download folders, or comics
            if folder_rel.startswith('Downloads/nHentai/'):
                meta_source = 'nhentai'
            else:
                meta_source = 'comics'
                # Build plugin path map: {download_folder_prefix: site_name}
                plugin_site_folders = get_plugin_site_folders()
                for site_name, folder_name in plugin_site_folders.items():
                    if folder_rel.startswith(f'{downloads_dir}/{folder_name}/'):
                        meta_source = site_name
                        break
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
                    log_debug('comics_auto_create[%d/%d] metadata.json found in %s: title=%s',
                             idx, len(folders), folder_rel, meta_title)
                except Exception as e:
                    log_error('comics_auto_create[%d/%d] metadata.json parse error %s: %s',
                              idx, len(folders), folder_rel, e)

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
                    log_debug('comics_auto_create[%d/%d] CREATED comic=%d title=%s pages=%d tags=%d meta_json=%d',
                             idx, len(folders), comic_id, meta_title, len(rel_paths), len(tags_set), 1 if os.path.exists(meta_path) else 0)
                except Exception as e:
                    log_error('comics_auto_create[%d/%d] DB ERROR %s: %s', idx, len(folders), folder_rel, e)
                    errors += 1
        except Exception as e:
            log_error('comics_auto_create[%d/%d] ERROR %s: %s', idx, len(folders), folder_rel, e)
            errors += 1

    async with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = len(folders)
        scan_progress['total_folders'] = len(folders)
        scan_progress['current_folder'] = ''
    log_info('comics_auto_create done: created=%d skipped=%d errors=%d total=%d',
             created, skipped, errors, len(folders))


