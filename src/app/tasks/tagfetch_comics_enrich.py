"""Comics metadata enrichment background task — extracted from routes/tagfetch.py.

Background coroutine that enriches existing comics: creates metadata.json if
missing and fetches NHentai tags by gid. No route handlers here.
"""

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
from ..logging_setup import get_logger
from ..state import scan_progress, scan_progress_lock

log = get_logger(__name__)


async def _comics_enrich_metadata_bg(media_dir):
    """Enrich existing comics: create metadata.json if missing, fetch NHentai tags by gid."""
    async with scan_progress_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['type'] = 'comics_enrich'
        scan_progress['current_folder'] = ''
        scan_progress['total_folders'] = 0
        scan_progress['folders_done'] = 0
        scan_progress['error'] = ''
    log.info('comics_enrich_metadata: starting background task')

    async with get_async_session() as session:
        comics = (await session.execute(text('SELECT id, title, cover_path, source, source_id, tags FROM comics ORDER BY id'))).fetchall()

    processed = errors = 0
    total = len(comics)
    async with scan_progress_lock:
        scan_progress['total_folders'] = total
    log.info('comics_enrich_metadata: found comics to process', total=total)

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
                log.debug('comics_enrich_metadata: SKIP — no pages', index=idx, total=total, comic_id=comic_id)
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
                    log.debug('comics_enrich_metadata: extracted gid from folder name',
                              index=idx, total=total, gid=source_id, folder=folder_basename)

            nhentai_tags = []
            nhentai_tag_types = {}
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
                    log.error('comics_enrich_metadata: NHentai API error',
                              index=idx, total=total, gid=source_id, error=e)

            all_tags_set = set(tag_list)
            if nhentai_tags:
                all_tags_set.update(nhentai_tags)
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
                log.error('comics_enrich_metadata: write error', index=idx, total=total, meta_path=meta_path, error=e)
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
                        await session.execute(text(f'UPDATE comics SET {set_clause} WHERE id = :comic_id'),  # nosec B608  # set_clause holds only the literals tags/source/source_id (:158-162); values are bound
                                              params)
                        await session.commit()
                    except Exception as e:
                        log.error('comics_enrich_metadata: DB update error', index=idx, total=total, error=e)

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
                    log.error('comics_enrich_metadata: tag_category_members error', index=idx, total=total, error=e)

            log.debug('comics_enrich_metadata: OK',
                      index=idx, total=total, comic_id=comic_id, title=title,
                      tags=len(all_tags), nhentai=len(nhentai_tags),
                      meta='updated' if existing_meta else 'created')
            processed += 1
        except Exception as e:
            log.error('comics_enrich_metadata: ERROR', index=idx, total=total, comic_id=comic_id, error=e)
            errors += 1

    async with scan_progress_lock:
        scan_progress['status'] = 'done'
        scan_progress['folders_done'] = total
        scan_progress['total_folders'] = total
        scan_progress['current_folder'] = ''
    log.info('comics_enrich_metadata: done', processed=processed, errors=errors, total=total)
