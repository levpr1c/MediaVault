"""Comics metadata enrichment background task — extracted from routes/tagfetch.py.

Background coroutine that enriches existing comics: creates metadata.json if
missing and fetches NHentai tags by gid. No route handlers here.
"""

import asyncio
import json
import os
import re
import time

import httpx
from sqlalchemy import text

from ..config import HTTP_TIMEOUT_MEDIUM, UA, proxy_client_kwargs
from ..database import (
    _NHENTAI_TYPE_MAP,
    get_async_session,
)
from ..helpers import log_debug, log_error, log_info
from ..plugins import get_plugin_for_site
from ..state import scan_progress, scan_progress_lock


async def _comics_enrich_metadata_bg(media_dir):
    """Enrich existing comics: create metadata.json if missing, fetch NHentai tags by gid."""
    async with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_enrich'
        scan_progress['current_folder'] = ''
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log_info('comics_enrich_metadata: starting background task')

    async with get_async_session() as session:
        comics = (await session.execute(text('SELECT id, title, cover_path, source, source_id, tags FROM comics ORDER BY id'))).fetchall()

    processed = errors = 0
    total = len(comics)
    async with scan_progress_lock:
        scan_progress['total_folders'] = total
    log_info('comics_enrich_metadata: found %d comics to process', total)

    for idx, row in enumerate(comics, 1):
        comic_id, title, cover_path, source, source_id, tags_str = row
        async with scan_progress_lock:
            scan_progress['folders_done'] = idx
            scan_progress['current_folder'] = title or f'#{comic_id}'
        try:
            page = None
            async with get_async_session() as session:
                page = (await session.execute(
                    text('SELECT file_path FROM comic_pages WHERE comic_id = :comic_id ORDER BY page_number LIMIT 1'),
                    {'comic_id': comic_id}
                )).fetchone()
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
                    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_MEDIUM, **proxy_client_kwargs()) as client:
                        r = await client.get(f'https://nhentai.net/api/v2/galleries/{source_id}',
                            headers={'User-Agent': UA})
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
                        details = await asyncio.to_thread(instance.scraper.get_details, manga_url)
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

            async with get_async_session() as session:
                pages = (await session.execute(
                    text('SELECT file_path FROM comic_pages WHERE comic_id = :comic_id ORDER BY page_number'),
                    {'comic_id': comic_id}
                )).fetchall()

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
            if new_tags_str != (tags_str or ''):
                update_fields.append(('tags', new_tags_str))
            # Save source/source_id if extracted from folder name
            _orig_source, orig_source_id = row[3], row[4]
            if not orig_source_id and source_id:
                update_fields.append(('source', source))
                update_fields.append(('source_id', source_id))
            if update_fields:
                async with get_async_session() as session:
                    try:
                        set_clause = ', '.join(f'{col} = :{col}' for col, _ in update_fields)
                        params = {col: val for col, val in update_fields}
                        params['comic_id'] = comic_id
                        await session.execute(text(f'UPDATE comics SET {set_clause} WHERE id = :comic_id'),
                                              params)
                        await session.commit()
                    except Exception as e:
                        log_error('comics_enrich_metadata[%d/%d] DB update error: %s', idx, total, e)

            if nhentai_tags and nhentai_tag_types:
                try:
                    async with get_async_session() as session:
                        for cat_name in set(_NHENTAI_TYPE_MAP.values()):
                            await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                                                  {'name': cat_name, 'color': {'artist':'#ff4444','character':'#44cc44',
                                                                              'copyright':'#4488ff','translator':'#ff8800',
                                                                              'general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')})
                        for tag_name in nhentai_tags:
                            ntype = nhentai_tag_types.get(tag_name, 'tag')
                            cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                            await session.execute(text("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                                VALUES (:tag, :cat, 'nhentai', :ts, :site_id) ON CONFLICT(tag_name) DO UPDATE SET
                                    category = excluded.category,
                                    source = 'nhentai',
                                    last_updated = excluded.last_updated,
                                    site_id = excluded.site_id"""),
                                                  {'tag': tag_name, 'cat': cat, 'ts': int(time.time()), 'site_id': ''})
                        await session.commit()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] tag_category_members error: %s', idx, total, e)

            if plugin_extra_tags:
                try:
                    async with get_async_session() as session:
                        for cat_name in ('artist', 'character', 'copyright', 'translator', 'general', 'meta'):
                            await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                                                  {'name': cat_name, 'color': {'artist':'#ff4444','character':'#44cc44',
                                                                              'copyright':'#4488ff','translator':'#ff8800',
                                                                              'general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')})
                        for tag_name, cat in plugin_extra_tags.items():
                            await session.execute(text("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                                VALUES (:tag, :cat, :source, :ts, '') ON CONFLICT(tag_name) DO UPDATE SET
                                    category = excluded.category,
                                    source = excluded.source,
                                    last_updated = excluded.last_updated,
                                    site_id = excluded.site_id"""),
                                                  {'tag': tag_name, 'cat': cat, 'source': source, 'ts': int(time.time())})
                        await session.commit()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] plugin tag_category_members error for source=%s: %s', idx, total, source, e)

            log_debug('comics_enrich_metadata[%d/%d] OK id=%d title=%s tags=%d nhentai=%d meta=%s',
                     idx, total, comic_id, title, len(all_tags), len(nhentai_tags),
                     'updated' if existing_meta else 'created')
            processed += 1
        except Exception as e:
            log_error('comics_enrich_metadata[%d/%d] ERROR id=%d: %s', idx, total, comic_id, e)
            errors += 1

    async with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log_info('comics_enrich_metadata done: processed=%d errors=%d total=%d', processed, errors, total)
