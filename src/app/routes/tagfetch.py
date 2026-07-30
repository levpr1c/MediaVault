"""Routes for tagfetch — auto/manual tag fetching.

13 routes + 4 background helper functions.

Export: tagfetch_router
"""

import asyncio
import concurrent.futures
import contextlib
import json
import os
import re
import threading
import time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from ..auth import _admin_required
from ..config import (
    API_DELAY,
    _DB_PATH,
    _MEDIA_EXTS,
    _get_file_type,
    _get_image_dimensions,
    _md5_from_filename,
    _safe_media_path,
    HTTP_TIMEOUT_MEDIUM,
    HTTP_TIMEOUT_SHORT,
    compute_md5,
    load_settings,
    save_settings,
)
from ..database import (
    _NHENTAI_TYPE_MAP,
    _ensure_categories,
    _ensure_db_schema,
    _ensure_r34_categories,
    _get_tag_categories,
    _has_non_meta_tags,
    find_file_in_db,
    get_db,
)
from ..helpers import (
    log_debug,
    log_debug_green,
    log_debug_red,
    log_error,
    log_info,
)
from ..plugins import get_plugin_for_site, get_plugin_site_folders
from ..state import (
    api_cache,
    credential_store,
    md5_cache,
    scan_progress,
    scan_progress_lock,
    settings,
)
from ..tasks.scan import (
    _scan_in_progress,
    _scan_lock,
    ensure_auto_scan_table,
    ensure_scan_results_table,
    get_aspect_ratio_tag,
    get_auto_tags,
    has_tags_found,
    is_auto_scanned,
    mark_auto_scanned,
    mark_tags_found,
    mark_tags_not_found,
    was_tags_not_found,
)
from backends import fetch_tags

tagfetch_router = APIRouter()
_db_lock = threading.Lock()


def _check_internet():
    """Quick internet connectivity check."""
    for url in ('https://rule34.xxx/', 'https://danbooru.donmai.us/'):
        try:
            r = httpx.get(url, timeout=HTTP_TIMEOUT_SHORT)
            if r.status_code < 500:
                return True
        except Exception:
            continue
    return False


def merge_tags(existing, new):
    """Merge existing comma-separated tags with new tag list, dedup and sort."""
    parts = {t.strip() for t in existing.split(',') if t.strip()}
    for t in new:
        parts.add(t.strip())
    return ','.join(sorted(parts))


# ── Helper functions (background tasks) ─────────────────────────────────


def _comics_auto_tagfetch_bg(media_dir):
    """Walk Comics/ and Downloads/nHentai/, fetch tags via R34+Dan, save to DB."""
    with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_tagfetch'
        scan_progress['current_folder'] = 'tagfetch'
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('comics_auto_tagfetch: starting background task')

    all_files = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'):
                continue
            rel = os.path.relpath(os.path.join(root, f), media_dir)
            if rel.startswith('Comics/') or rel.startswith('Downloads/nHentai/'):
                all_files.append(rel)

    total = len(all_files)
    log_info('comics_auto_tagfetch: found %d files', total)

    _ensure_db_schema()
    ensure_auto_scan_table()
    ensure_scan_results_table()


    saved = errors = skipped = 0
    for idx, rel_path in enumerate(all_files, 1):
        try:
            filepath = _safe_media_path(rel_path, settings)
            if not filepath or not os.path.exists(filepath):
                skipped += 1
                continue

            existing = find_file_in_db(rel_path)
            if existing and _has_non_meta_tags(existing['tags']):
                skipped += 1
                continue
            if was_tags_not_found(rel_path):
                skipped += 1
                continue
            if is_auto_scanned(rel_path):
                skipped += 1
                continue

            fname_md5 = _md5_from_filename(os.path.basename(rel_path))
            md5 = md5_cache.get(rel_path)
            if not md5:
                md5 = fname_md5 or compute_md5(filepath)
                md5_cache[rel_path] = md5

            r34_result = asyncio.run(fetch_tags('rule34', md5, settings))
            time.sleep(API_DELAY)
            api_cache[f'{md5}_r34'] = r34_result
            dan_result = asyncio.run(fetch_tags('danbooru', md5, settings))
            time.sleep(API_DELAY)
            api_cache[f'{md5}_dan'] = dan_result

            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            # Content MD5 fallback if filename-MD5 only hit one site
            if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                content_md5 = compute_md5(filepath)
                if content_md5 != fname_md5:
                    if not r34_tags:
                        r34_result = asyncio.run(fetch_tags('rule34', content_md5, settings))
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_r34'] = r34_result
                    if not dan_tags:
                        dan_result = asyncio.run(fetch_tags('danbooru', content_md5, settings))
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_dan'] = dan_result
                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            # Filename MD5 fallback if content MD5 found nothing
            if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                r34_result = asyncio.run(fetch_tags('rule34', fname_md5, settings))
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_r34'] = r34_result
                dan_result = asyncio.run(fetch_tags('danbooru', fname_md5, settings))
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_dan'] = dan_result
                r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            all_tags = list(set(r34_tags + dan_tags))
            has_tags = bool(all_tags)

            mark_auto_scanned(rel_path)
            if has_tags:
                mark_tags_found(rel_path)
            else:
                mark_tags_not_found(rel_path)

            if has_tags:
                db = get_db()
                try:
                    existing_tags = existing['tags'] if existing else ''
                    auto_tags_str = get_auto_tags(filepath)
                    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
                    merged = merge_tags(existing_tags, all_tags + auto_tags_list)

                    if existing:
                        db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, rel_path])
                    else:
                        fname = os.path.basename(rel_path)
                        ext = os.path.splitext(fname)[1].lower()
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(filepath)
                        mtime = int(os.path.getmtime(filepath))
                        w, h = _get_image_dimensions(filepath) if ftype == 'image' else (0, 0)
                        db.execute(
                            'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                            'VALUES (?,?,?,?,?,?,?,?,?)',
                            [rel_path, fname, ftype, size, mtime, merged, w, h, int(time.time())]
                        )
                    db.commit()
                finally:
                    db.close()

                if dan_tags:
                    _ensure_categories(dan_result)
                if r34_tags:
                    _ensure_r34_categories(r34_tags)

            if total > 0 and idx % 10 == 0:
                with scan_progress_lock:
                    scan_progress['folders_done'] = idx
                    scan_progress['total_folders'] = total
                    scan_progress['current_folder'] = rel_path

            saved += 1
            log_debug('comics_auto_tagfetch[%d/%d] %s tags=%d', idx, total, rel_path, len(all_tags))

        except Exception as e:
            log_error('comics_auto_tagfetch[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
            errors += 1

    with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log_info('comics_auto_tagfetch done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)


# ── Comics auto-create from folders (Downloads/nHentai/*, Comics/*) ──

def _comics_auto_create_bg(media_dir):
    """Walk Comics/ and Downloads/nHentai/ subdirs, create comics from folders."""
    with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_autocreate'
        scan_progress['current_folder'] = ''
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('comics_auto_create: starting background task')

    created = skipped = errors = 0
    folders = []

    # Build plugin download path map dynamically: {'Downloads/HentaiChan/': 'hentailive', ...}
    plugin_path_map = {}
    for site, folder in get_plugin_site_folders().items():
        if folder:
            plugin_path_map[f'Downloads/{folder}/'] = site
    plugin_root_dirs = set()
    for p in plugin_path_map:
        plugin_root_dirs.add(p.rstrip('/'))

    # Walk Comics/, Downloads/nHentai/, and plugin download folders
    known_prefixes = ['Comics/', 'Downloads/nHentai/'] + sorted(plugin_path_map.keys(), key=len, reverse=True)
    skip_root_dirs = {'Comics', 'Downloads', 'Downloads/nHentai'} | plugin_root_dirs
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        rel = os.path.relpath(root, media_dir)
        if not any(rel.startswith(p) for p in known_prefixes):
            continue
        if rel in skip_root_dirs:
            continue
        img_files = [f for f in files if not f.startswith('.') and os.path.splitext(f)[1].lower() in _MEDIA_EXTS]
        if img_files:
            folders.append((rel, sorted(img_files, key=str.lower)))

    with scan_progress_lock:
        scan_progress['total_folders'] = len(folders)
    log_info('comics_auto_create: found %d comic folders', len(folders))

    for idx, (folder_rel, img_files) in enumerate(folders, 1):
        with scan_progress_lock:
            scan_progress['folders_done'] = idx
            scan_progress['current_folder'] = folder_rel
        folder_name = os.path.basename(folder_rel)
        try:
            # Check if any file from this folder is already in comic_pages
            db = get_db()
            try:
                existing = db.execute(
                    'SELECT 1 FROM comic_pages cp JOIN comics c ON cp.comic_id = c.id WHERE cp.file_path LIKE ? LIMIT 1',
                    [folder_rel + '/%']
                ).fetchone()
            finally:
                db.close()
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
                for p, s in plugin_path_map.items():
                    if folder_rel.startswith(p):
                        meta_source = s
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
            db = get_db()
            try:
                for rp in rel_paths:
                    row = db.execute('SELECT tags FROM files WHERE path = ?', [rp]).fetchone()
                    if row and row[0]:
                        for t in row[0].split(','):
                            t = t.strip()
                            if t and not t.startswith('_'):
                                tags_set.add(t)
                for t in meta_tags_list:
                    t = t.strip()
                    if t:
                        tags_set.add(t)
            finally:
                db.close()

            tags_str = ','.join(sorted(tags_set)) if tags_set else ''

            db = get_db()
            try:
                c = db.execute(
                    'INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (?, ?, ?, ?, ?)',
                    [meta_title, cover, meta_source, meta_source_id, tags_str]
                )
                comic_id = c.lastrowid
                for i, rp in enumerate(rel_paths, 1):
                    db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
                               [comic_id, i, rp])
                for cat_name, tag_list in meta_tbc.items():
                    db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                               [cat_name, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    for tag in tag_list:
                        db.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (?, ?, ?, ?, '') ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category, last_updated = excluded.last_updated,
                                site_id = excluded.site_id""",
                                   [tag, cat_name, 'auto', int(time.time())])
                db.commit()
                created += 1
                log_debug('comics_auto_create[%d/%d] CREATED comic=%d title=%s pages=%d tags=%d meta_json=%d',
                         idx, len(folders), comic_id, meta_title, len(rel_paths), len(tags_set), 1 if os.path.exists(meta_path) else 0)
            except Exception as e:
                log_error('comics_auto_create[%d/%d] DB ERROR %s: %s', idx, len(folders), folder_rel, e)
                errors += 1
            finally:
                db.close()
        except Exception as e:
            log_error('comics_auto_create[%d/%d] ERROR %s: %s', idx, len(folders), folder_rel, e)
            errors += 1

    with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = len(folders)
        scan_progress['total_folders'] = len(folders)
        scan_progress['current_folder'] = ''
    log_info('comics_auto_create done: created=%d skipped=%d errors=%d total=%d',
             created, skipped, errors, len(folders))


def _comics_enrich_metadata_bg(media_dir):
    """Enrich existing comics: create metadata.json if missing, fetch NHentai tags by gid."""
    with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_enrich'
        scan_progress['current_folder'] = ''
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('comics_enrich_metadata: starting background task')

    db = get_db()
    try:
        comics = db.execute('SELECT id, title, cover_path, source, source_id, tags FROM comics ORDER BY id').fetchall()
    finally:
        db.close()

    processed = errors = 0
    total = len(comics)
    with scan_progress_lock:
        scan_progress['total_folders'] = total
    log_info('comics_enrich_metadata: found %d comics to process', total)

    for idx, row in enumerate(comics, 1):
        comic_id, title, cover_path, source, source_id, tags_str = row
        with scan_progress_lock:
            scan_progress['folders_done'] = idx
            scan_progress['current_folder'] = title or f'#{comic_id}'
        try:
            db2 = get_db()
            try:
                page = db2.execute(
                    'SELECT file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number LIMIT 1',
                    [comic_id]
                ).fetchone()
            finally:
                db2.close()
            if not page:
                log_debug('comics_enrich_metadata[%d/%d] SKIP id=%d — no pages', idx, total, comic_id)
                continue

            folder = os.path.dirname(os.path.join(media_dir, page[0]))
            meta_path = os.path.join(folder, 'metadata.json')

            tag_list = [t.strip() for t in (tags_str or '').split(',') if t.strip()] if tags_str else []

            # Try to extract gid from folder name if source_id is empty
            if not source_id:
                folder_basename = os.path.basename(folder)
                gid_candidate = None
                m = re.search(r'_(\d+)$', folder_basename)
                if m:
                    gid_candidate = m.group(1)
                elif folder_basename.isdigit():
                    gid_candidate = folder_basename
                if gid_candidate:
                    source_id = gid_candidate
                    source = 'nhentai'
                    log_debug('comics_enrich_metadata[%d/%d] extracted gid=%s from folder name %s',
                             idx, total, source_id, folder_basename)

            nhentai_tags = []
            nhentai_tag_types = {}
            plugin_extra_tags = {}  # prefixed tag -> category
            plugin_extra_fields = {}  # author/series/translator/source_url
            if source == 'nhentai' and source_id:
                try:
                    r = httpx.get(f'https://nhentai.net/api/v2/galleries/{source_id}', timeout=HTTP_TIMEOUT_MEDIUM,
                        headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'})
                    if r.status_code == 200:
                        d = r.json()
                        for t in d.get('tags', []):
                            name = t.get('name', '')
                            ttype = t.get('type', 'tag')
                            if name:
                                nhentai_tags.append(name)
                                nhentai_tag_types[name] = ttype
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] NHentai API error for gid=%s: %s',
                              idx, total, source_id, e)

            if source_id:
                plugin_name, instance = get_plugin_for_site(source)
                if instance and hasattr(instance, 'scraper') and instance.scraper:
                    try:
                        manga_url = None
                        if os.path.exists(meta_path):
                            try:
                                with open(meta_path, encoding='utf-8') as mf:
                                    old_meta = json.load(mf)
                                manga_url = old_meta.get('source_url', '')
                            except Exception:
                                pass
                        if not manga_url:
                            manga_url = source_id
                        details = instance.scraper.get_details(manga_url)
                        if details:
                            inner = details.get('details') if isinstance(details, dict) else details
                            if inner and inner.get('author'):
                                author_val = inner['author']
                                if isinstance(author_val, dict):
                                    author_name = author_val.get('username', '') or author_val.get('name', '')
                                else:
                                    author_name = author_val
                                if author_name:
                                    plugin_extra_fields['author'] = author_name
                                    t = 'author:' + author_name
                                    plugin_extra_tags[t] = 'artist'
                            if inner and inner.get('series'):
                                series_val = inner['series']
                                if isinstance(series_val, dict):
                                    series_name = series_val.get('name', '') or series_val.get('title', '')
                                else:
                                    series_name = series_val
                                if series_name:
                                    plugin_extra_fields['series'] = series_name
                                    t = 'series:' + series_name
                                    plugin_extra_tags[t] = 'copyright'
                            if inner and inner.get('translator'):
                                translator_val = inner['translator']
                                if isinstance(translator_val, dict):
                                    translator_name = translator_val.get('name', '') or translator_val.get('username', '')
                                else:
                                    translator_name = translator_val
                                if translator_name:
                                    plugin_extra_fields['translator'] = translator_name
                                    t = 'translator:' + translator_name
                                    plugin_extra_tags[t] = 'translator'
                            if inner and inner.get('url'):
                                plugin_extra_fields['source_url'] = inner['url']
                    except Exception as e:
                        log_error('comics_enrich_metadata[%d/%d] plugin fetch error for source=%s id=%s: %s',
                                  idx, total, source, source_id, e)

            all_tags_set = set(tag_list)
            if nhentai_tags:
                all_tags_set.update(nhentai_tags)
            if plugin_extra_tags:
                all_tags_set.update(plugin_extra_tags.keys())
            all_tags = sorted(all_tags_set)

            tbc = {}
            if nhentai_tags and nhentai_tag_types:
                for tag in sorted(set(nhentai_tags)):
                    ntype = nhentai_tag_types.get(tag, 'tag')
                    cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                    tbc.setdefault(cat, []).append(tag)

            db3 = get_db()
            try:
                pages = db3.execute(
                    'SELECT file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number',
                    [comic_id]
                ).fetchall()
            finally:
                db3.close()

            page_basenames = [os.path.basename(p[0]) for p in pages]
            cover_basename = os.path.basename(cover_path) if cover_path else ''

            metadata = {
                'version': 1,
                'title': title,
                'source': source or '',
                'source_id': source_id or '',
                'tags': all_tags,
                'cover': cover_basename,
                'pages': page_basenames
            }
            if source == 'nhentai' and source_id:
                metadata['source_url'] = f'https://nhentai.net/g/{source_id}/'
            if plugin_extra_fields:
                metadata.update(plugin_extra_fields)
            if tbc:
                metadata['tags_by_category'] = tbc

            # Preserve extra fields from existing metadata.json (author, series, translator, source_url, etc.)
            existing_meta = os.path.exists(meta_path)
            if existing_meta:
                try:
                    with open(meta_path, encoding='utf-8') as mf:
                        old_meta = json.load(mf)
                    for preserved_key in ('author', 'series', 'translator', 'source_url', 'download_date'):
                        if preserved_key in old_meta and preserved_key not in metadata:
                            metadata[preserved_key] = old_meta[preserved_key]
                except Exception:
                    pass

            try:
                with open(meta_path, 'w', encoding='utf-8') as f:
                    json.dump(metadata, f, ensure_ascii=False, indent=2)
            except Exception as e:
                log_error('comics_enrich_metadata[%d/%d] write error %s: %s', idx, total, meta_path, e)
                errors += 1
                continue

            new_tags_str = ','.join(all_tags) if all_tags else ''
            update_fields = []
            update_vals = []
            if new_tags_str != (tags_str or ''):
                update_fields.append('tags=?')
                update_vals.append(new_tags_str)
            # Save source/source_id if extracted from folder name
            _orig_source, orig_source_id = row[3], row[4]
            if not orig_source_id and source_id:
                update_fields.append('source=?')
                update_vals.append(source)
                update_fields.append('source_id=?')
                update_vals.append(source_id)
            if update_fields:
                db4 = get_db()
                try:
                    db4.execute(f'UPDATE comics SET {",".join(update_fields)} WHERE id=?',
                               update_vals + [comic_id])
                    db4.commit()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] DB update error: %s', idx, total, e)
                finally:
                    db4.close()

            if nhentai_tags and nhentai_tag_types:
                try:
                    db5 = get_db()
                    for cat_name in set(_NHENTAI_TYPE_MAP.values()):
                        db5.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                                    [cat_name, {'artist':'#ff4444','character':'#44cc44',
                                                'copyright':'#4488ff','translator':'#ff8800',
                                                'general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    for tag_name in nhentai_tags:
                        ntype = nhentai_tag_types.get(tag_name, 'tag')
                        cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                        db5.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (?, ?, ?, ?, ?) ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = 'nhentai',
                                last_updated = excluded.last_updated,
                                site_id = excluded.site_id""",
                                   [tag_name, cat, 'nhentai', int(time.time()), ''])
                    db5.commit()
                    db5.close()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] tag_category_members error: %s', idx, total, e)

            if plugin_extra_tags:
                try:
                    db6 = get_db()
                    for cat_name in ('artist', 'character', 'copyright', 'translator', 'general', 'meta'):
                        db6.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                                    [cat_name, {'artist':'#ff4444','character':'#44cc44',
                                                'copyright':'#4488ff','translator':'#ff8800',
                                                'general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    for tag_name, cat in plugin_extra_tags.items():
                        db6.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (?, ?, ?, ?, '') ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = excluded.source,
                                last_updated = excluded.last_updated,
                                site_id = excluded.site_id""",
                                   [tag_name, cat, source, int(time.time())])
                    db6.commit()
                    db6.close()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] plugin tag_category_members error for source=%s: %s', idx, total, source, e)

            log_debug('comics_enrich_metadata[%d/%d] OK id=%d title=%s tags=%d nhentai=%d meta=%s',
                     idx, total, comic_id, title, len(all_tags), len(nhentai_tags),
                     'updated' if existing_meta else 'created')
            processed += 1
        except Exception as e:
            log_error('comics_enrich_metadata[%d/%d] ERROR id=%d: %s', idx, total, comic_id, e)
            errors += 1

    with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log_info('comics_enrich_metadata done: processed=%d errors=%d total=%d', processed, errors, total)


def _gallery_auto_tagfetch_bg(media_dir):
    """Walk gallery files (non-Comics/nHentai), fetch tags via R34+Dan, save to DB."""
    with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'gallery_tagfetch'
        scan_progress['current_folder'] = 'tagfetch'
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('gallery_auto_tagfetch: starting background task')

    all_files = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'):
                continue
            rel = os.path.relpath(os.path.join(root, f), media_dir)
            if rel.startswith('Comics/') or rel.startswith('Downloads/nHentai/'):
                continue
            all_files.append(rel)

    total = len(all_files)
    log_info('gallery_auto_tagfetch: found %d files', total)

    _ensure_db_schema()
    ensure_auto_scan_table()
    ensure_scan_results_table()

    saved = errors = skipped = 0
    for idx, rel_path in enumerate(all_files, 1):
        try:
            filepath = _safe_media_path(rel_path, settings)
            if not filepath or not os.path.exists(filepath):
                skipped += 1
                continue

            existing = find_file_in_db(rel_path)
            if existing and _has_non_meta_tags(existing['tags']):
                skipped += 1
                continue
            if was_tags_not_found(rel_path):
                skipped += 1
                continue
            if is_auto_scanned(rel_path):
                skipped += 1
                continue

            fname_md5 = _md5_from_filename(os.path.basename(rel_path))
            md5 = md5_cache.get(rel_path)
            if not md5:
                md5 = fname_md5 or compute_md5(filepath)
                md5_cache[rel_path] = md5

            r34_result = asyncio.run(fetch_tags('rule34', md5, settings))
            time.sleep(API_DELAY)
            api_cache[f'{md5}_r34'] = r34_result
            dan_result = asyncio.run(fetch_tags('danbooru', md5, settings))
            time.sleep(API_DELAY)
            api_cache[f'{md5}_dan'] = dan_result

            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                content_md5 = compute_md5(filepath)
                if content_md5 != fname_md5:
                    if not r34_tags:
                        r34_result = asyncio.run(fetch_tags('rule34', content_md5, settings))
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_r34'] = r34_result
                    if not dan_tags:
                        dan_result = asyncio.run(fetch_tags('danbooru', content_md5, settings))
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_dan'] = dan_result
                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                r34_result = asyncio.run(fetch_tags('rule34', fname_md5, settings))
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_r34'] = r34_result
                dan_result = asyncio.run(fetch_tags('danbooru', fname_md5, settings))
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_dan'] = dan_result
                r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            all_tags = list(set(r34_tags + dan_tags))
            has_tags = bool(all_tags)

            mark_auto_scanned(rel_path)
            if has_tags:
                mark_tags_found(rel_path)
            else:
                mark_tags_not_found(rel_path)

            if has_tags:
                db = get_db()
                try:
                    existing_tags = existing['tags'] if existing else ''
                    auto_tags_str = get_auto_tags(filepath)
                    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
                    merged = merge_tags(existing_tags, all_tags + auto_tags_list)

                    if existing:
                        db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, rel_path])
                    else:
                        fname = os.path.basename(rel_path)
                        ext = os.path.splitext(fname)[1].lower()
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(filepath)
                        mtime = int(os.path.getmtime(filepath))
                        w, h = _get_image_dimensions(filepath) if ftype == 'image' else (0, 0)
                        db.execute(
                            'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                            'VALUES (?,?,?,?,?,?,?,?,?)',
                            [rel_path, fname, ftype, size, mtime, merged, w, h, int(time.time())]
                        )
                    db.commit()
                finally:
                    db.close()

                if dan_tags:
                    _ensure_categories(dan_result)
                if r34_tags:
                    _ensure_r34_categories(r34_tags)

            if total > 0 and idx % 10 == 0:
                with scan_progress_lock:
                    scan_progress['folders_done'] = idx
                    scan_progress['total_folders'] = total
                    scan_progress['current_folder'] = rel_path

            saved += 1
            log_debug('gallery_auto_tagfetch[%d/%d] %s tags=%d', idx, total, rel_path, len(all_tags))
        except Exception as e:
            log_error('gallery_auto_tagfetch[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
            errors += 1

    with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log_info('gallery_auto_tagfetch done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)


# ── Routes ──────────────────────────────────────────────────────────────


# Статус автосканирования для списка файлов.
@tagfetch_router.post('/api/auto_status')
async def api_auto_status(request: Request):
    data = await request.json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return {}
    log_debug('auto_status checking %d paths', len(paths))
    ensure_scan_results_table()
    result = {}
    for p in paths:
        md5 = md5_cache.get(p, '')
        status = 'no_tags'
        found_src = []
        has_db_tags = False
        if os.path.exists(_DB_PATH):
            row = find_file_in_db(p)
            if row and _has_non_meta_tags(row['tags']):
                has_db_tags = True
        if has_db_tags:
            status = 'db'
        elif has_tags_found(p):
            status = 'found'
        elif was_tags_not_found(p):
            status = 'not_found'
        elif md5:
            r34 = api_cache.get(f'{md5}_r34', {})
            dan = api_cache.get(f'{md5}_dan', {})
            if isinstance(r34, dict) and r34.get('tags'):
                found_src.append('r34')
            if isinstance(dan, dict) and dan.get('tags'):
                found_src.append('dan')
            if found_src:
                status = 'found'
        # File in DB with auto-tags only (or no MD5 yet) → needs checking
        elif row:
            status = 'no_tags'
        result[p] = {'status': status}
    return result


# Статус проверки для списка файлов (ручной режим Tagfetch).
@tagfetch_router.post('/api/check_status')
async def api_check_status(request: Request):
    """Return per-file status (db/found/not_found/no_tags) for a list of file paths."""
    data = await request.json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return {}
    _ensure_db_schema()
    ensure_scan_results_table()
    result = {}
    for p in paths:
        status = 'no_tags'
        has_db_tags = False
        if os.path.exists(_DB_PATH):
            row = find_file_in_db(p)
            if row and _has_non_meta_tags(row['tags']):
                has_db_tags = True
        if has_db_tags:
            status = 'db'
        elif has_tags_found(p):
            status = 'found'
        elif was_tags_not_found(p):
            status = 'not_found'
        else:
            md5 = md5_cache.get(p, '')
            if md5:
                r34 = api_cache.get(f'{md5}_r34', {})
                dan = api_cache.get(f'{md5}_dan', {})
                if (isinstance(r34, dict) and r34.get('tags')) or (isinstance(dan, dict) and dan.get('tags')):
                    status = 'found'
        result[p] = {'status': status}
    return result


# Очистка кэша API/MD5 для одного файла.
@tagfetch_router.post('/api/clear_cache')
async def api_clear_cache(request: Request):
    """Clear API/MD5 cache for a single file (Tagfetch manual view)."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    rel_path = data.get('path', '') if data else ''
    if not rel_path:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    log_debug('clear_cache path=%s', rel_path)
    md5 = md5_cache.get(rel_path, '')
    if md5:
        api_cache.pop(f'{md5}_r34', None)
        api_cache.pop(f'{md5}_dan', None)
        log_debug('clear_cache removed cache for md5=%s', md5)
    return {'ok': True}


# Популярные теги: GET — глобальная статистика.
@tagfetch_router.get('/api/popular_tags')
async def api_popular_tags_get(request: Request):
    """Return aggregated list of popular tags (global counts from all files)."""
    if not os.path.exists(_DB_PATH):
        return {'tags': []}
    try:
        db = get_db()
        rows = db.execute('SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ""').fetchall()
        db.close()
        counter = {}
        for r in rows:
            tag_str = r[0]
            for t in tag_str.split(','):
                t = t.strip()
                if t:
                    counter[t] = counter.get(t, 0) + 1
        sorted_tags = sorted(counter.items(), key=lambda x: -x[1])
        return {'tags': [{'name': t, 'count': c} for t, c in sorted_tags]}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# Популярные теги: POST — по конкретным путям.
@tagfetch_router.post('/api/popular_tags')
async def api_popular_tags_post(request: Request):
    """Return contextual tag counts for given paths."""
    if not os.path.exists(_DB_PATH):
        return {'tags': []}
    try:
        db = get_db()
        data = await request.json()
        paths = data.get('paths', []) if data else []
        if paths:
            placeholders = ','.join(['?'] * len(paths))
            rows = db.execute(
                f'SELECT tags FROM files WHERE path IN ({placeholders}) AND tags IS NOT NULL AND tags != ""',
                paths
            ).fetchall()
        else:
            rows = []
        db.close()
        counter = {}
        for r in rows:
            tag_str = r[0]
            for t in tag_str.split(','):
                t = t.strip()
                if t:
                    counter[t] = counter.get(t, 0) + 1
        sorted_tags = sorted(counter.items(), key=lambda x: -x[1])
        return {'tags': [{'name': t, 'count': c} for t, c in sorted_tags]}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Единый эндпоинт категорий (GET — чтение) ──
@tagfetch_router.get('/api/categories')
async def api_categories_get(request: Request):
    """GET: return categories with tags/colors."""
    if not os.path.exists(_DB_PATH):
        return {'categories': [], 'members': {}, 'cat_colors': {}, 'cat_map': {}}
    try:
        _ensure_db_schema()
        db = get_db()
        sources_param = request.query_params.get('sources', '')
        if sources_param:
            sources_list = [s.strip().lower() for s in sources_param.split(',') if s.strip()]
            placeholders = ','.join('?' * len(sources_list))
            rows = db.execute(f'''
                SELECT c.name, c.color, m.tag_name
                FROM tag_categories c
                LEFT JOIN tag_category_members m ON c.name = m.category AND LOWER(m.source) IN ({placeholders})
                ORDER BY c.name, m.tag_name
            ''', sources_list).fetchall()
        else:
            rows = db.execute('''
                SELECT c.name, c.color, m.tag_name
                FROM tag_categories c
                LEFT JOIN tag_category_members m ON c.name = m.category
                ORDER BY c.name, m.tag_name
            ''').fetchall()
        db.close()
        cat_names = []
        cat_colors = {}
        members_full = {}
        cat_map = {}
        for cat_name, color, tag_name in rows:
            if cat_name not in cat_colors:
                cat_names.append(cat_name)
                cat_colors[cat_name] = color
                members_full[cat_name] = []
            if tag_name:
                members_full[cat_name].append(tag_name)
                cat_map[tag_name] = cat_name
        categories = [{'name': n, 'color': cat_colors[n]} for n in cat_names]
        return {
            'categories': categories,
            'members': members_full,
            'cat_colors': cat_colors,
            'cat_map': cat_map,
        }
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Единый эндпоинт категорий (POST — мутации, admin only) ──
@tagfetch_router.post('/api/categories')
async def api_categories_post(request: Request):
    """POST: mutate categories (admin only)."""
    auth = _admin_required(request)
    if auth:
        return auth
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=500, content={'error': 'no database'})
    try:
        _ensure_db_schema()
        db = get_db()
        data = await request.json()
        if data is None:
            return JSONResponse(status_code=400, content={'error': 'no data'})
        action = data.get('action', '')
        if action == 'add_category':
            db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)", [data['name'], data.get('color', '#888888')])
        elif action == 'assign_tag':
            existing = db.execute("SELECT source FROM tag_category_members WHERE tag_name = ?", [data['tag']]).fetchone()
            source = existing[0] if existing else data.get('source', 'manual')
            db.execute("INSERT OR IGNORE INTO tag_category_members (tag_name, category, source, last_updated, site_id) VALUES (?, ?, ?, ?, '')", [data['tag'], data['category'], source, int(time.time())])
        elif action == 'add_tag':
            tag_name = data.get('tag_name') or data.get('tag')
            cat_name = data.get('cat_name') or data.get('category')
            log_debug('[Tagfetch] add_tag: tag=%s category=%s source=%s', tag_name, cat_name, data.get('source', 'manual'))
            existing = db.execute("SELECT category, source FROM tag_category_members WHERE tag_name = ?", [tag_name]).fetchone()
            if existing:
                existing_category = existing[0]
                source = existing[1]
                if existing_category != cat_name:
                    log_debug('[Tagfetch] add_tag: tag=%s conflict — exists in category=%s, requested=%s', tag_name, existing_category, cat_name)
                    db.close()
                    return {'ok': True, 'conflict': True, 'existing_category': existing_category}
                else:
                    log_debug('[Tagfetch] add_tag: tag=%s already exists in category=%s (source=%s, unchanged)', tag_name, existing_category, source)
                    db.close()
                    return {'ok': True, 'already_exists': True}
            source = data.get('source', 'manual')
            cur = db.execute("INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id) VALUES (?, ?, ?, ?, '')", [tag_name, cat_name, source, int(time.time())])
            if cur.rowcount > 0:
                log_debug('[Tagfetch] add_tag: tag=%s inserted (source=%s)', tag_name, source)
        elif action == 'remove_tag':
            db.execute("DELETE FROM tag_category_members WHERE tag_name = ?", [data['tag']])
        elif action == 'rename':
            db.execute("UPDATE tag_categories SET name = ? WHERE name = ?", [data['new_name'], data['old_name']])
        elif action == 'rename_tag':
            old = data['old_tag']
            new = data['new_tag']
            db.execute("UPDATE tag_category_members SET tag_name = ? WHERE tag_name = ?", [new, old])
            db.execute("UPDATE files SET tags = REPLACE(tags, ?, ?) WHERE tags LIKE ?", [old, new, '%' + old + '%'])
        elif action == 'delete_category':
            name = data['name']
            db.execute("DELETE FROM tag_category_members WHERE category = ?", [name])
            db.execute("DELETE FROM tag_categories WHERE name = ?", [name])
        elif action == 'update_color':
            db.execute("UPDATE tag_categories SET color = ? WHERE name = ?", [data['color'], data['name']])
        elif action == 'delete_all':
            db.execute("DELETE FROM tag_category_members")
            db.execute("DELETE FROM tag_categories")
        elif action == 'check_exists':
            exists = db.execute("SELECT 1 FROM tag_categories WHERE name = ?", [data['name']]).fetchone() is not None
            db.close()
            return {'exists': exists}
        db.commit()
        db.close()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# Сохранение тегов для одного файла (r34/dan/both/tag_editor).
@tagfetch_router.post('/api/save_file')
async def api_save_file(request: Request):
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    rel_path = data.get('path', '')
    tags_str = data.get('tags', '')
    source = data.get('source', '')
    if not source and data.get('tags'):
        source = data['tags']
    media_dir = settings.get('media_dir', '')
    if not rel_path or not source or not media_dir:
        return JSONResponse(status_code=400, content={'error': 'bad params'})

    filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return JSONResponse(status_code=404, content={'error': 'file not found'})

    _ensure_db_schema()

    # ── Resolve tags to save ──
    api_tags = []

    if source in ('r34', 'dan', 'both'):
        # Tagfetch Manual: look up API cache for previously fetched tags
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = compute_md5(filepath)
            md5_cache[rel_path] = md5
        if source in ('r34', 'both'):
            r34_res = api_cache.get(f'{md5}_r34', {})
            if isinstance(r34_res, dict):
                api_tags.extend(r34_res.get('tags', []))
        if source in ('dan', 'both'):
            dan_res = api_cache.get(f'{md5}_dan', {})
            if isinstance(dan_res, dict):
                api_tags.extend(dan_res.get('tags', []))
        save_tags_str = ','.join(api_tags)
    elif source == 'tag_editor':
        save_tags_str = tags_str
    else:
        # MediaVault lightbox/bulk: source IS the tag string
        save_tags_str = source

    try:
        existing = find_file_in_db(rel_path)
        if existing:
            existing_tags = existing['tags'] or ''
            merged_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            for t in save_tags_str.split(','):
                t = t.strip()
                if t:
                    merged_set.add(t)
            # Add aspect ratio if dimensions available (try to detect if DB has 0/None)
            w = existing.get('width') or 0
            h = existing.get('height') or 0
            if (not w or not h) and os.path.exists(filepath):
                w, h = _get_image_dimensions(filepath)
            if w and h:
                ar_tag = get_aspect_ratio_tag(w, h)
                if ar_tag:
                    merged_set.add(ar_tag)
                if not existing.get('width') or not existing.get('height'):
                    db = get_db()
                    db.execute('UPDATE files SET width=?, height=? WHERE path=?', [w, h, rel_path])
                    db.commit()
                    db.close()
            new_tags = ','.join(sorted(merged_set))
            db = get_db()
            db.execute('UPDATE files SET tags=? WHERE path=?', [new_tags, rel_path])
            db.commit()
            db.close()
        else:
            ext = os.path.splitext(filepath)[1].lower()
            ftype = _get_file_type(ext)
            auto_tags = get_auto_tags(filepath)
            auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
            for t in save_tags_str.split(','):
                t = t.strip()
                if t:
                    auto_set.add(t)
            stat = os.stat(filepath)
            name = os.path.basename(rel_path)
            width = height = 0
            if ftype == 'image':
                width, height = _get_image_dimensions(filepath)
            ar_tag = get_aspect_ratio_tag(width, height) if width and height else ''
            if ar_tag:
                auto_set.add(ar_tag)
            merged = ','.join(sorted(auto_set))
            db = get_db()
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
                [rel_path, name, ftype, stat.st_size, int(stat.st_mtime), merged, width, height, int(time.time())]
            )
            db.commit()
            db.close()
            new_tags = merged

        # Mark persistent found status
        ensure_scan_results_table()
        if api_tags:
            mark_tags_found(rel_path)
        else:
            mark_tags_not_found(rel_path)

        # Categorise tags from APIs if available
        if source in ('dan', 'both'):
            md5 = md5_cache.get(rel_path)
            if md5:
                dan_result = api_cache.get(f'{md5}_dan', {})
                if dan_result:
                    _ensure_categories(dan_result)
        if source in ('r34', 'both'):
            md5 = md5_cache.get(rel_path)
            if md5:
                r34_result = api_cache.get(f'{md5}_r34', {})
                if r34_result:
                    _ensure_r34_categories(r34_result.get('tags', []))

        return {'ok': True, 'tags': new_tags}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# Массовое сохранение тегов для списка файлов (ручной режим Tagfetch).
@tagfetch_router.post('/api/save_all_fetched')
async def api_save_all_fetched(request: Request):
    """Save all fetched tags (Tagfetch auto view). Returns per-file results."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    paths = data.get('paths', []) if data else []
    dry_run = data.get('dry_run', False)
    media_dir = settings.get('media_dir', '')
    if not paths or not media_dir:
        return JSONResponse(status_code=400, content={'error': 'bad params'})

    log_info('save_all_fetched starting: %d paths, dry_run=%s', len(paths), dry_run)
    _ensure_db_schema()

    results = []
    saved_count = 0

    for rel_path in paths:
        result = {'path': rel_path, 'name': os.path.basename(rel_path), 'saved': False, 'tags_count': 0}
        filepath = _safe_media_path(rel_path, settings, allow_restricted=True) or ''
        md5 = md5_cache.get(rel_path, '')
        if not md5 and filepath and os.path.exists(filepath):
            md5 = compute_md5(filepath)
            md5_cache[rel_path] = md5
        if not md5:
            results.append(result)
            continue

        r34_result = api_cache.get(f'{md5}_r34', {})
        dan_result = api_cache.get(f'{md5}_dan', {})
        r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        chosen = list(set(r34_tags) | set(dan_tags))

        if not chosen:
            results.append(result)
            continue

        result['tags_count'] = len(chosen)

        if dry_run:
            row = find_file_in_db(rel_path)
            if row and _has_non_meta_tags(row['tags']):
                result['db_tags'] = row['tags']
            results.append(result)
            continue

        try:
            row = find_file_in_db(rel_path)
            existing = row['tags'] if row else ''
            auto_tags_str = get_auto_tags(filepath)
            auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
            merged = merge_tags(existing, chosen + auto_tags_list)
            db = get_db()
            if row:
                db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, row['path']])
            else:
                fname = os.path.basename(rel_path)
                ext = os.path.splitext(fname)[1].lower()
                ftype = _get_file_type(ext)
                size = os.path.getsize(filepath) if filepath and os.path.exists(filepath) else 0
                mtime = int(os.path.getmtime(filepath)) if filepath and os.path.exists(filepath) else 0
                width = height = 0
                if ftype == 'image' and filepath and os.path.exists(filepath):
                    width, height = _get_image_dimensions(filepath)
                db.execute(
                    'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
                    [rel_path, fname, ftype, size, mtime, merged, width, height, int(time.time())]
                )
            db.commit()
            if dan_tags:
                _ensure_categories(dan_result)
            if r34_tags:
                _ensure_r34_categories(r34_tags)
            db.close()
            result['saved'] = True
            saved_count += 1
        except Exception as e:
            log_error('save_all error path=%s: %s', rel_path, e)
        results.append(result)

    return {'results': results, 'saved': saved_count, 'total': len(paths)}


def _do_lookup(item):
    """Thread worker: does ONLY HTTP lookups, returns result dict. NO DB access."""
    from backends import fetch_tags as _fetch_tags

    rel_path = item['rel_path']
    filepath = item['filepath']
    md5 = item['md5']
    fname_md5 = item.get('fname_md5')
    settings = item['settings']

    r34_result = asyncio.run(_fetch_tags('rule34', md5, settings))
    time.sleep(API_DELAY)
    dan_result = asyncio.run(_fetch_tags('danbooru', md5, settings))
    time.sleep(API_DELAY)

    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

    # Content MD5 fallback if filename-MD5 only hit one site
    if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
        content_md5 = None
        with contextlib.suppress(Exception):
            import hashlib
            h = hashlib.md5()
            with open(filepath, 'rb') as f:
                for chunk in iter(lambda: f.read(8192), b''):
                    h.update(chunk)
            content_md5 = h.hexdigest()
        if content_md5 and content_md5 != fname_md5:
            log_debug('auto_scan filename MD5 only found %s, trying content MD5 %s for %s',
                      'dan' if dan_tags else 'r34', content_md5, rel_path)
            if not r34_tags:
                r34_result = asyncio.run(_fetch_tags('rule34', content_md5, settings))
                time.sleep(API_DELAY)
            if not dan_tags:
                dan_result = asyncio.run(_fetch_tags('danbooru', content_md5, settings))
                time.sleep(API_DELAY)
            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

    # Filename MD5 fallback
    if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
        log_debug('auto_scan trying filename MD5 %s for %s', fname_md5, rel_path)
        r34_result = asyncio.run(_fetch_tags('rule34', fname_md5, settings))
        time.sleep(API_DELAY)
        dan_result = asyncio.run(_fetch_tags('danbooru', fname_md5, settings))
        time.sleep(API_DELAY)
        r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

    all_tags = list(set(r34_tags + dan_tags))

    return {
        'rel_path': rel_path,
        'r34_result': r34_result,
        'dan_result': dan_result,
        'r34_tags': r34_tags,
        'dan_tags': dan_tags,
        'all_tags': all_tags,
        'has_tags': bool(all_tags),
    }


# SSE-поток: получает пути, ищет теги на Rule34+Danbooru, отдаёт прогресс.
@tagfetch_router.post('/api/auto_scan')
async def api_auto_scan(request: Request):
    """Receive a list of paths, scan each — mark seen + save all results.

    JSON params:
      - paths: optional list of specific paths to scan
      - scan_type: 'gallery' (default, skips Comics/nHentai) or 'comics' (only Comics/nHentai)
    """
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})

    if not _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'})

    scan_type = (data.get('scan_type') or 'gallery').strip()
    paths = data.get('paths', [])
    total_all = len(paths)
    log_debug('[Tagfetch] auto_scan: start with scan_type=%s paths_count=%d total_all=%d', scan_type, len(paths), total_all)
    if not paths:
        log_debug('auto_scan: no paths provided, walking media_dir')
        all_files = []
        for root, dirs, files in os.walk(media_dir):
            dirs[:] = [d for d in dirs if not d.startswith('.')]
            for f in files:
                if f.startswith('.'):
                    continue
                rel = os.path.relpath(os.path.join(root, f), media_dir)
                all_files.append(rel)
        total_all = len(all_files)
        if scan_type == 'comics':
            paths = [p for p in all_files if p.startswith('Comics/') or p.startswith('Downloads/nHentai/')]
            log_debug('auto_scan[comics]: found %d files out of %d total', len(paths), total_all)
        else:
            paths = [p for p in all_files if not p.startswith('Comics/') and not p.startswith('Downloads/nHentai/')]
            log_debug('auto_scan[gallery]: found %d files (total %d with Comics/nHentai)', len(paths), total_all)
    _ensure_db_schema()
    ensure_auto_scan_table()
    ensure_scan_results_table()
    log_info('auto_scan starting with %d paths', len(paths))

    creds = settings.get('credentials', {})
    log_debug('auto_scan API keys: rule34:uid=%s rule34:key=%s danbooru:login=%s danbooru:key=%s',
              'SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
              'SET' if creds.get('rule34', {}).get('key') else 'MISSING',
              'SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
              'SET' if creds.get('danbooru', {}).get('key') else 'MISSING')

    def generate():
        try:
            filtered_out = total_all - len(paths)
            yield f'data: {json.dumps({"type": "info", "total_filtered": len(paths), "total_all": total_all, "filtered_out": filtered_out, "scan_type": scan_type})}\n\n'
            saved = 0
            errors = 0
            skipped = 0
            total = len(paths)

            items_to_lookup = []
            for idx, rel_path in enumerate(paths, 1):
                log_debug('[Tagfetch] auto_scan: file=%s progress=%d/%d', os.path.basename(rel_path), idx, total)
                try:
                    filepath = _safe_media_path(rel_path, settings)
                    if not filepath or not os.path.exists(filepath):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "not_found"})}\n\n'
                        skipped += 1
                        continue

                    existing = find_file_in_db(rel_path)
                    if existing and _has_non_meta_tags(existing['tags']):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "has_tags"})}\n\n'
                        skipped += 1
                        continue

                    if was_tags_not_found(rel_path):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "no_tags_found"})}\n\n'
                        skipped += 1
                        continue

                    if is_auto_scanned(rel_path):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "already_scanned"})}\n\n'
                        skipped += 1
                        continue

                    fname_md5 = _md5_from_filename(os.path.basename(rel_path))
                    md5 = md5_cache.get(rel_path)
                    if not md5:
                        md5 = fname_md5 or compute_md5(filepath)
                        md5_cache[rel_path] = md5

                    items_to_lookup.append({
                        'rel_path': rel_path,
                        'filepath': filepath,
                        'md5': md5,
                        'fname_md5': fname_md5,
                        'idx': idx,
                        'settings': settings,
                    })

                except Exception as e:
                    log_error('auto_scan[%d/%d] ERROR (pre-filter) %s: %s', idx, total, rel_path, e)
                    errors += 1

            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
                futures = {}
                for item in items_to_lookup:
                    future = executor.submit(_do_lookup, item)
                    futures[future] = item
                    time.sleep(API_DELAY)

                for future in concurrent.futures.as_completed(futures):
                    item = futures[future]
                    idx = item['idx']
                    rel_path = item['rel_path']
                    filepath = item['filepath']
                    try:
                        result = future.result()

                        with _db_lock:
                            _ensure_categories(result['dan_result'])
                            if result['r34_tags']:
                                _ensure_r34_categories(result['r34_tags'])
                            mark_auto_scanned(rel_path)
                            if result['has_tags']:
                                mark_tags_found(rel_path)
                            else:
                                mark_tags_not_found(rel_path)

                        found_count = len(result['all_tags'])

                        w, h = _get_image_dimensions(filepath) if os.path.isfile(filepath) else (0, 0)

                        tag_colors = {}
                        with contextlib.suppress(Exception):
                            tag_colors, _ = _get_tag_categories()

                        r34_result = result['r34_result']
                        dan_result = result['dan_result']

                        result_data = {
                            "type": "progress", "index": idx, "total": total,
                            "status": "ok" if result['has_tags'] else "no_tags",
                            "path": rel_path, "name": os.path.basename(rel_path),
                            "found": found_count,
                            "width": w, "height": h,
                            "tag_colors": tag_colors,
                            "dan_artist": dan_result.get('tag_artist', []) if isinstance(dan_result, dict) else [],
                            "dan_character": dan_result.get('tag_character', []) if isinstance(dan_result, dict) else [],
                            "dan_copyright": dan_result.get('tag_copyright', []) if isinstance(dan_result, dict) else [],
                            "dan_meta": dan_result.get('tag_meta', []) if isinstance(dan_result, dict) else [],
                            "dan_general": dan_result.get('tag_general', []) if isinstance(dan_result, dict) else [],
                            "r34_tags": r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                        }
                        yield f'data: {json.dumps(result_data)}\n\n'
                        if found_count > 0:
                            log_debug_green('auto_scan[%d/%d] RESULT found=%d tags: %s', idx, total, found_count, rel_path)
                        else:
                            log_debug_red('auto_scan[%d/%d] RESULT found=%d tags: %s', idx, total, found_count, rel_path)
                        saved += 1

                    except Exception as e:
                        log_error('auto_scan[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
                        errors += 1

            yield f'data: {json.dumps({"type": "done", "saved": saved, "errors": errors, "skipped": skipped, "total": total})}\n\n'
            log_info('auto_scan done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)
            log_debug('[Tagfetch] auto_scan: complete, total=%d success=%d failed=%d skipped=%d', total, saved, errors, skipped)
        except GeneratorExit:
            pass

    return StreamingResponse(generate(), media_type='text/event-stream')


# Запуск comics auto-tagfetch (POST).
@tagfetch_router.post('/api/comics/auto-tagfetch')
async def api_comics_auto_tagfetch(request: Request):
    auth = _admin_required(request)
    if auth:
        return auth
    if not _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'})

    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})

    with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        threading.Thread(target=_comics_auto_tagfetch_bg, args=(media_dir,), daemon=True).start()
    return {'ok': True, 'async': True}


@tagfetch_router.post('/api/comics/enrich-metadata')
async def api_comics_enrich_metadata(request: Request):
    """Start background task to enrich existing comics: metadata.json + NHentai tag fetch."""
    auth = _admin_required(request)
    if auth:
        return auth
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        threading.Thread(target=_comics_enrich_metadata_bg, args=(media_dir,), daemon=True).start()
    return {'ok': True, 'async': True}


@tagfetch_router.post('/api/comics/auto-fetch')
async def api_comics_auto_fetch(request: Request):
    """Start background task to auto-create comics from folders in Comics/ and Downloads/nHentai/."""
    auth = _admin_required(request)
    if auth:
        return auth
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        threading.Thread(target=_comics_auto_create_bg, args=(media_dir,), daemon=True).start()
    return {'ok': True, 'async': True}


@tagfetch_router.post('/api/auto-fetch-gallery')
async def api_auto_fetch_gallery(request: Request):
    """Start background task to auto-fetch tags for gallery files."""
    auth = _admin_required(request)
    if auth:
        return auth
    if not _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection.'})
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        threading.Thread(target=_gallery_auto_tagfetch_bg, args=(media_dir,), daemon=True).start()
    return {'ok': True, 'async': True}


@tagfetch_router.post('/api/auto-fetch-all')
async def api_auto_fetch_all(request: Request):
    """Start both gallery tag-fetch and comics auto-create in sequence."""
    auth = _admin_required(request)
    if auth:
        return auth
    if not _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection.'})
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}

        def _run_both(md):
            _gallery_auto_tagfetch_bg(md)
            _comics_auto_create_bg(md)

        threading.Thread(target=_run_both, args=(media_dir,), daemon=True).start()
    return {'ok': True, 'async': True}
