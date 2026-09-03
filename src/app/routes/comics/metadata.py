"""Comics metadata export/import routes.

Экспорт: router
"""

import json
import os
import time
import traceback

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ...auth import require_admin
from ...database import get_async_session
from ...helpers import log_error
from .common import _settings

router = APIRouter()


# ── Metadata export ──

@router.get('/api/comics/metadata-export')
async def api_comics_metadata_export(request: Request, admin_user: dict = Depends(require_admin)):
    comic_id_raw = request.query_params.get('comic_id')
    comic_id = int(comic_id_raw) if comic_id_raw else None
    if not comic_id:
        return JSONResponse(status_code=400, content={'error': 'Missing comic_id'})
    try:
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
                        text(f'SELECT tag_name, category FROM tag_category_members WHERE tag_name IN ({placeholders})'),
                        bind,
                    )
                ).fetchall()
                tbc = {}
                for cr in cat_rows:
                    tbc.setdefault(cr[1], []).append(cr[0])
                metadata['tags_by_category'] = tbc

        media_dir = _settings().get('media_dir', '/')
        if pages:
            folder = os.path.dirname(os.path.join(media_dir, pages[0][1]))
            meta_path = os.path.join(folder, 'metadata.json')
            with open(meta_path, 'w', encoding='utf-8') as f:
                json.dump(metadata, f, ensure_ascii=False, indent=2)
            return {'ok': True, 'path': meta_path}
        return {'ok': True, 'metadata': metadata}
    except Exception as e:
        log_error('comics/metadata.py api_comics_metadata_export: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Metadata import ──

@router.post('/api/comics/metadata-import')
async def api_comics_metadata_import(request: Request, admin_user: dict = Depends(require_admin)):
    comic_id_raw = request.query_params.get('comic_id')
    comic_id = int(comic_id_raw) if comic_id_raw else None
    if not comic_id:
        return JSONResponse(status_code=400, content={'error': 'Missing comic_id'})
    try:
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
            folder = os.path.dirname(os.path.join(media_dir, page[0]))
            meta_path = os.path.join(folder, 'metadata.json')

            if not os.path.exists(meta_path):
                return JSONResponse(status_code=404, content={'error': 'metadata.json not found in ' + folder})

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
    except Exception as e:
        log_error('comics/metadata.py api_comics_metadata_import: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})
