"""Comics routes: CRUD comics + metadata export/import.

Экспорт: comics_router
"""

import json
import os
import time

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from typing import cast

from ..auth import require_admin
from ..config import (
    _get_file_type,
    _get_image_dimensions,
    _safe_media_path as _config_safe_media_path,
    load_settings,
)
from ..database import _categorize_r34_tag, get_async_session
from .media import _ensure_scan_results_table, _mark_tags_found

comics_router = APIRouter()


# ── Обёртки для совместимости сигнатур ──

def _settings():
    return load_settings()


def _safe_media_path(requested_path, allow_restricted=False):
    return _config_safe_media_path(requested_path, load_settings(), allow_restricted=allow_restricted)


# ── Поиск комиксов по названию. ──

@comics_router.get('/api/comics/search')
async def api_comics_search(request: Request):
    q = (request.query_params.get('q', '') or '').strip().lower()
    if not q:
        return []
    try:
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text('''
                        SELECT c.id, c.title, c.cover_path, c.created_at,
                          (SELECT file_path FROM comic_pages WHERE comic_id = c.id ORDER BY page_number LIMIT 1) as first_page
                        FROM comics c
                        WHERE LOWER(c.title) LIKE :q
                        ORDER BY c.created_at DESC
                    '''),
                    {'q': '%' + q + '%'},
                )
            ).fetchall()
        return [{
            'id': r[0], 'title': r[1],
            'cover': r[2] if r[2] else r[4],
            'created_at': r[3]
        } for r in rows]
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Список всех комиксов. ──

@comics_router.get('/api/comics/list')
async def api_comics_list(request: Request):
    try:
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text('''
                        SELECT c.id, c.title, c.cover_path, c.created_at, c.source,
                          (SELECT file_path FROM comic_pages WHERE comic_id = c.id ORDER BY page_number LIMIT 1) as first_page,
                          (SELECT COUNT(*) FROM comic_pages WHERE comic_id = c.id) as page_count
                        FROM comics c ORDER BY c.created_at DESC
                    ''')
                )
            ).fetchall()
        return [{
            'id': r[0], 'title': r[1],
            'cover': r[2] if r[2] else r[5],
            'created_at': r[3],
            'source': r[4] or '',
            'page_count': r[6]
        } for r in rows]
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Создание нового комикса из списка файлов. ──

@comics_router.post('/api/comics/add')
async def api_comics_add(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    title = data.get('title', '').strip()
    paths = data.get('paths', [])
    if not title:
        return JSONResponse(status_code=400, content={'error': 'title required'})
    if not paths:
        return JSONResponse(status_code=400, content={'error': 'at least one file required'})
    try:
        async with get_async_session() as session:
            _settings().get('media_dir', '')
            cover = data.get('cover_path') or (paths[0] if paths else None)
            source = data.get('source', '')
            source_id = data.get('source_id', '')
            c = await session.execute(
                text('INSERT INTO comics (title, cover_path, source, source_id) '
                     'VALUES (:title, :cover_path, :source, :source_id)'),
                {'title': title, 'cover_path': cover, 'source': source, 'source_id': source_id},
            )
            comic_id = cast(CursorResult, c).lastrowid
            for i, p in enumerate(paths):
                await session.execute(
                    text('INSERT INTO comic_pages (comic_id, page_number, file_path) '
                         'VALUES (:comic_id, :page_number, :file_path)'),
                    {'comic_id': comic_id, 'page_number': i+1, 'file_path': p},
                )
            await session.commit()
        return {'id': comic_id, 'title': title}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Удаление комикса и всех его страниц. ──

@comics_router.post('/api/comics/delete')
async def api_comics_delete(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    comic_id = data.get('id')
    if not comic_id:
        return JSONResponse(status_code=400, content={'error': 'id required'})
    try:
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM comic_pages WHERE comic_id = :comic_id'), {'comic_id': comic_id})
            await session.execute(text('DELETE FROM comics WHERE id = :comic_id'), {'comic_id': comic_id})
            await session.commit()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Данные комикса со страницами. ──

@comics_router.post('/api/comics/get')
async def api_comics_get(request: Request):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    comic_id = data.get('id')
    if not comic_id:
        return JSONResponse(status_code=400, content={'error': 'id required'})
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT id, title, cover_path FROM comics WHERE id = :comic_id'),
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
        return {
            'id': row[0],
            'title': row[1],
            'cover': row[2],
            'pages': [{'page_number': p[0], 'path': p[1]} for p in pages]
        }
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Обновление комикса (название, страницы, обложка). ──

@comics_router.post('/api/comics/update')
async def api_comics_update(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    comic_id = data.get('id')
    title = data.get('title', '').strip()
    if not comic_id or not title:
        return JSONResponse(status_code=400, content={'error': 'id and title required'})
    paths = data.get('paths', [])
    if not paths:
        return JSONResponse(status_code=400, content={'error': 'at least one file required'})
    try:
        async with get_async_session() as session:
            cover = data.get('cover_path') or paths[0]
            await session.execute(
                text('UPDATE comics SET title = :title, cover_path = :cover_path WHERE id = :comic_id'),
                {'title': title, 'cover_path': cover, 'comic_id': comic_id},
            )
            await session.execute(text('DELETE FROM comic_pages WHERE comic_id = :comic_id'), {'comic_id': comic_id})
            for i, p in enumerate(paths):
                await session.execute(
                    text('INSERT INTO comic_pages (comic_id, page_number, file_path) '
                         'VALUES (:comic_id, :page_number, :file_path)'),
                    {'comic_id': comic_id, 'page_number': i+1, 'file_path': p},
                )
            await session.commit()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Добавление тега к странице комикса с указанием source (r34/dan/nhentai). ──

@comics_router.post('/api/comics/pages/tag')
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
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Удаление тега у страницы комикса (пишет в files.tags). ──

@comics_router.post('/api/comics/pages/untag')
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
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Установка тегов комикса (comics.tags). ──

@comics_router.post('/api/comics/{comic_id}/tags')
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
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Перестановка страниц комикса (page_number = index). ──

@comics_router.post('/api/comics/{comic_id}/pages/reorder')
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
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Metadata export ──

@comics_router.get('/api/comics/metadata-export')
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
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Metadata import ──

@comics_router.post('/api/comics/metadata-import')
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
        return JSONResponse(status_code=500, content={'error': str(e)})
