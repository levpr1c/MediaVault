"""Comics metadata export/import routes.

Экспорт: router
"""

import json
import os
import time

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ...auth import require_admin
from ...database import get_async_session
from ...schemas import MetadataExportResult, MetadataImportResult
from .common import _settings

router = APIRouter()


# ── Metadata export ──

@router.get('/api/comics/metadata-export', response_model=MetadataExportResult,
                response_model_exclude_unset=True)
async def api_comics_metadata_export(request: Request, admin_user: dict = Depends(require_admin)):
    """Render the comic's metadata as a READ-ONLY payload.

    It used to write ``metadata.json`` into the first page's folder on a GET,
    which meant a cross-site navigation or ``<img>`` carrying the admin cookie
    could overwrite that file (the CSRF gate covers only mutating methods).
    Now the GET computes and returns the payload and touches no file. The
    persistence path already exists, CSRF-protected: ``POST
    /api/comics/enrich-metadata`` → ``tasks.tagfetch_comics_enrich``, which
    writes ``metadata.json`` with the field-preserving merge (author / series /
    translator / source_url / download_date survive a rewrite).
    """
    comic_id_raw = request.query_params.get('comic_id')
    comic_id = int(comic_id_raw) if comic_id_raw else None
    if not comic_id:
        return JSONResponse(status_code=400, content={'error': 'Missing comic_id'})
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT id, title, cover_path, created_at, source, source_id, tags FROM comics WHERE id = :comic_id'),
                {'comic_id': comic_id},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'not_found'})
        pages = (
            await session.execute(
                text('SELECT page_number, file_path FROM comic_pages WHERE comic_id = :comic_id ORDER BY page_number'),
                {'comic_id': comic_id},
            )
        ).fetchall()

        tags_list = [t.strip() for t in (row[6] or '').split(',') if t.strip()] if row[6] else []

        metadata = {
            'version': 1,
            'title': row[1],
            'source': row[4] or '',
            'source_id': row[5] or '',
            'tags': tags_list,
            'cover': os.path.basename(row[2]) if row[2] else '',
            'pages': [os.path.basename(p[1]) for p in pages]
        }

        if row[4] == 'nhentai' and row[5]:
            metadata['source_url'] = f'https://nhentai.net/g/{row[5]}/'

        if tags_list:
            placeholders = ','.join(f':t{i}' for i in range(len(tags_list)))
            bind = {f't{i}': t for i, t in enumerate(tags_list)}
            cat_rows = (
                await session.execute(
                    text(f'SELECT tag_name, category FROM tag_category_members WHERE tag_name IN ({placeholders})'),  # nosec B608  # placeholders are :t0..:tN from enumerate(); every tag is bound
                    bind,
                )
            ).fetchall()
            tbc = {}
            for cr in cat_rows:
                tbc.setdefault(cr[1], []).append(cr[0])
            metadata['tags_by_category'] = tbc

    # READ-ONLY: no file is written on a GET (see the docstring above).
    return {'ok': True, 'metadata': metadata}


# ── Metadata import ──

@router.post('/api/comics/metadata-import', response_model=MetadataImportResult)
async def api_comics_metadata_import(request: Request, admin_user: dict = Depends(require_admin)):
    comic_id_raw = request.query_params.get('comic_id')
    comic_id = int(comic_id_raw) if comic_id_raw else None
    if not comic_id:
        return JSONResponse(status_code=400, content={'error': 'Missing comic_id'})
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT id FROM comics WHERE id = :comic_id'),
                {'comic_id': comic_id},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'not_found'})
        page = (
            await session.execute(
                text('SELECT file_path FROM comic_pages WHERE comic_id = :comic_id ORDER BY page_number LIMIT 1'),
                {'comic_id': comic_id},
            )
        ).fetchone()
        if not page:
            return JSONResponse(status_code=404, content={'error': 'no_pages'})

        media_dir = _settings().get('media_dir', '/')
        downloads_dir = _settings().get('downloads_dir', 'Downloads')
        page_path_str = page[0] if page and page[0] else ''
        # Resolve folder: try media_dir + path, downloads_dir, absolute path, cryptomator base
        possible_folders = []
        if media_dir and page_path_str:
            possible_folders.append(os.path.dirname(os.path.join(media_dir, page_path_str)))
        if media_dir and downloads_dir:
            combined_dir = os.path.join(media_dir, downloads_dir) if not os.path.isabs(downloads_dir) else downloads_dir
            possible_folders.append(os.path.dirname(os.path.join(combined_dir, page_path_str)))
        if page_path_str and os.path.isabs(page_path_str):
            possible_folders.append(os.path.dirname(page_path_str))
        cryptomator_base = os.path.join(
            os.path.expanduser('~'), '.local', 'share', 'Cryptomator', 'mnt', 'Encrypted files', 'Downloads'
        )
        possible_folders.append(os.path.dirname(os.path.join(cryptomator_base, page_path_str)))

        meta_path = None
        folder_path = ''
        for folder in possible_folders:
            if folder:
                candidate = os.path.join(folder, 'metadata.json')
                if os.path.exists(candidate):
                    meta_path = candidate
                    folder_path = folder
                    break

        # If not found by direct resolution, search broader for metadata that matches
        if (meta_path is None or not meta_path or not os.path.exists(meta_path)) and page_path_str:
            page_basename = os.path.basename(page_path_str)
            search_bases = []
            if media_dir and media_dir != '/' and media_dir != '':
                search_bases.append(media_dir)
            search_bases.append(cryptomator_base)
            # Also try relative to the DB file path
            rel_dir = os.path.dirname(page_path_str)
            if rel_dir and rel_dir != '.' and rel_dir != '':
                search_bases.append(rel_dir)
            for base in search_bases:
                if not base or not os.path.isdir(base):
                    continue
                for root, _dirs, files in os.walk(base):
                    for f in files:
                        if f == 'metadata.json':
                            meta_path_candidate = os.path.join(root, f)
                            try:
                                with open(meta_path_candidate, encoding='utf-8') as mf:
                                    meta_content = json.load(mf)
                                    meta_pages = meta_content.get('pages', [])
                                    # Match: if any page basename equals our file basename
                                    if page_basename and any(os.path.basename(str(p)) == page_basename for p in meta_pages):
                                        meta_path = meta_path_candidate
                                        folder_path = root
                                        break
                                    # Also match if the file_path appears directly in pages
                                    if page_path_str and any(str(p) == page_path_str for p in meta_pages):
                                        meta_path = meta_path_candidate
                                        folder_path = root
                                        break
                            except Exception:
                                continue
                    if meta_path and meta_path != '' and os.path.exists(meta_path):
                        break
                if meta_path and meta_path != '' and os.path.exists(meta_path):
                    break

        if meta_path is None or not meta_path or not os.path.exists(meta_path):
            # Final fallback: derive from the first page path directly
            folder_path = os.path.dirname(page_path_str) if page_path_str else '.'
            meta_path = os.path.join(folder_path, 'metadata.json')
            # Prepend cryptomator base if path is relative
            if not meta_path.startswith('/') and page_path_str and not page_path_str.startswith('/'):
                meta_path = os.path.join(cryptomator_base, page_path_str)
                meta_path = os.path.join(os.path.dirname(meta_path), 'metadata.json')

        if meta_path is None or not meta_path or not os.path.exists(meta_path):
            return JSONResponse(status_code=404, content={'error': 'metadata.json not found for comic #' + str(comic_id) + ' (page_path: ' + str(page_path_str) + ')'})

        with open(meta_path, encoding='utf-8') as f:
            meta = json.load(f)

        title = meta.get('title', '').strip() or row[1]
        source = meta.get('source', '')
        source_id = meta.get('source_id', '')
        new_tags = ','.join(meta.get('tags', []))
        await session.execute(
            text('UPDATE comics SET title=:title, source=:source, source_id=:source_id, tags=:tags WHERE id=:comic_id'),
            {'title': title, 'source': source, 'source_id': source_id, 'tags': new_tags, 'comic_id': comic_id},
        )

        tbc = meta.get('tags_by_category', {}) or {}
        for cat_name, tag_list in tbc.items():
            for tag in tag_list:
                await session.execute(
                    text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                    {'name': cat_name, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')},
                )
                await session.execute(
                    text("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                        VALUES (:tag, :cat, :src, :ts, '') ON CONFLICT(tag_name) DO UPDATE SET
                            category = excluded.category, last_updated = excluded.last_updated,
                            site_id = excluded.site_id"""),
                    {'tag': tag, 'cat': cat_name, 'src': 'auto', 'ts': int(time.time())},
                )

        await session.commit()
    return {'ok': True, 'message': 'Metadata imported', 'title': title}
