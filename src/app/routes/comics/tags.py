"""Comics tag routes: page tag/untag, comic tags, page reorder.

Экспорт: router
"""

import os
import time
import traceback
from typing import cast

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ...auth import require_admin
from ...config import _get_file_type, _get_image_dimensions
from ...database import _categorize_r34_tag, get_async_session
from ...helpers import log_error
from ...services.media_helpers import _ensure_scan_results_table, _mark_tags_found
from .common import _safe_media_path, _settings

router = APIRouter()


# ── Добавление тега к странице комикса с указанием source (r34/dan/nhentai). ──

@router.post('/api/comics/pages/tag')
async def api_comics_pages_tag(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    path = data.get('path', '')
    tag = data.get('tag', '').strip()
    source = data.get('source', '') or ''
    if not path or not tag:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    if source and source not in ('r34', 'dan', 'nhentai', 'manual'):
        return JSONResponse(status_code=400, content={'error': 'invalid source'})

    source_map = {'r34': 'rule34', 'dan': 'danbooru', 'nhentai': 'nhentai', 'manual': 'manual'}
    cat_source = source_map.get(source, 'manual') if source else ''
    media_dir = _settings().get('media_dir', '/')
    if os.path.isabs(path):
        rel = os.path.relpath(path, media_dir)
    else:
        rel = path
    if rel.startswith('..'):
        return JSONResponse(status_code=400, content={'error': 'invalid_path'})

    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT tags FROM files WHERE path = :rel'),
                    {'rel': rel},
                )
            ).fetchone()
            if row:
                existing_tags = row[0]
                tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
                tag_set.add(tag)
                result = await session.execute(
                    text('UPDATE files SET tags = :tags WHERE path = :rel'),
                    {'tags': ','.join(sorted(tag_set)), 'rel': rel},
                )
                if cast(CursorResult, result).rowcount == 0:
                    return JSONResponse(status_code=404, content={'error': 'file not found'})
            else:
                filepath = _safe_media_path(rel, allow_restricted=True)
                if not filepath or not os.path.exists(filepath):
                    return JSONResponse(status_code=404, content={'error': 'file not found'})
                ext = os.path.splitext(filepath)[1].lower()
                ftype = _get_file_type(ext)
                stat = os.stat(filepath)
                width, height = 0, 0
                if ftype == 'image':
                    width, height = _get_image_dimensions(filepath)
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at)'),
                    {'path': rel, 'name': os.path.basename(rel), 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': tag, 'width': width, 'height': height,
                     'created_at': int(time.time())},
                )

            if source:
                cat = 'general'
                if source == 'r34':
                    cat = await _categorize_r34_tag(tag)
                await session.execute(
                    text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                    {'name': cat, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')},
                )
                await session.execute(
                    text("""
                        INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                        VALUES (:tag, :cat, :cat_source, :ts, '')
                        ON CONFLICT(tag_name) DO UPDATE SET
                            category = excluded.category,
                            source = excluded.source,
                            last_updated = excluded.last_updated,
                            site_id = excluded.site_id
                    """),
                    {'tag': tag, 'cat': cat, 'cat_source': cat_source, 'ts': int(time.time())},
                )

            await _ensure_scan_results_table()
            await _mark_tags_found(rel)

            await session.commit()
        return {'ok': True, 'tag': tag}
    except Exception as e:
        log_error('comics/tags.py api_comics_pages_tag: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Удаление тега у страницы комикса (пишет в files.tags). ──

@router.post('/api/comics/pages/untag')
async def api_comics_pages_untag(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    path = data.get('path', '')
    tag = data.get('tag', '').strip()
    if not path or not tag:
        return JSONResponse(status_code=400, content={'error': 'bad params'})

    media_dir = _settings().get('media_dir', '/')
    if os.path.isabs(path):
        rel = os.path.relpath(path, media_dir)
    else:
        rel = path
    if rel.startswith('..'):
        return JSONResponse(status_code=400, content={'error': 'invalid_path'})

    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT tags FROM files WHERE path = :rel'),
                    {'rel': rel},
                )
            ).fetchone()
            if not row:
                return JSONResponse(status_code=404, content={'error': 'file not found'})
            existing_tags = row[0]
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            tag_set.discard(tag)
            result = await session.execute(
                text('UPDATE files SET tags = :tags WHERE path = :rel'),
                {'tags': ','.join(sorted(tag_set)), 'rel': rel},
            )
            if cast(CursorResult, result).rowcount == 0:
                return JSONResponse(status_code=404, content={'error': 'file not found'})
            await session.commit()
        return {'ok': True, 'tag': tag}
    except Exception as e:
        log_error('comics/tags.py api_comics_pages_untag: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Установка тегов комикса (comics.tags). ──

@router.post('/api/comics/{comic_id}/tags')
async def api_comics_set_tags(comic_id: int, request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    tags = data.get('tags', '')
    if not isinstance(tags, str):
        return JSONResponse(status_code=400, content={'error': 'tags must be a string'})
    try:
        async with get_async_session() as session:
            result = await session.execute(
                text('UPDATE comics SET tags = :tags WHERE id = :comic_id'),
                {'tags': tags, 'comic_id': comic_id},
            )
            if cast(CursorResult, result).rowcount == 0:
                return JSONResponse(status_code=404, content={'error': 'not_found'})
            await session.commit()
        return {'ok': True, 'tags': tags}
    except Exception as e:
        log_error('comics/tags.py api_comics_set_tags: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Перестановка страниц комикса (page_number = index). ──

@router.post('/api/comics/{comic_id}/pages/reorder')
async def api_comics_pages_reorder(comic_id: int, request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    page_ids = data.get('page_ids')
    if not isinstance(page_ids, list) or not all(isinstance(i, int) for i in page_ids):
        return JSONResponse(status_code=400, content={'error': 'page_ids must be a list of ints'})
    if len(page_ids) != len(set(page_ids)):
        return JSONResponse(status_code=400, content={'error': 'page_ids must be unique'})
    try:
        async with get_async_session() as session:
            comic = (
                await session.execute(
                    text('SELECT id FROM comics WHERE id = :comic_id'),
                    {'comic_id': comic_id},
                )
            ).fetchone()
            if not comic:
                return JSONResponse(status_code=404, content={'error': 'not_found'})
            rows = (
                await session.execute(
                    text('SELECT id FROM comic_pages WHERE comic_id = :comic_id'),
                    {'comic_id': comic_id},
                )
            ).fetchall()
            db_ids = {r[0] for r in rows}
            if set(page_ids) != db_ids:
                return JSONResponse(status_code=400, content={'error': 'page_ids must match the comic page set'})
            for idx, pid in enumerate(page_ids, start=1):
                await session.execute(
                    text('UPDATE comic_pages SET page_number = :page_number WHERE id = :pid'),
                    {'page_number': idx, 'pid': pid},
                )
            await session.commit()
        return {'ok': True}
    except Exception as e:
        log_error('comics/tags.py api_comics_pages_reorder: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})
