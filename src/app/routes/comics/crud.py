"""Comics CRUD routes: search, list, add, delete, get, update, split, merge.

Экспорт: router
"""

import traceback
from typing import cast

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ...auth import require_admin, require_auth
from ...database import get_async_session
from ...helpers import log_error, log_info
from ..admin import require_permission
from .common import _settings

router = APIRouter()


# ── Поиск комиксов по названию. ──

@router.get('/api/comics/search')
async def api_comics_search(request: Request, user: dict = Depends(require_auth)):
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
        log_error('comics/crud.py api_comics_search: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Список всех комиксов. ──

@router.get('/api/comics/list')
async def api_comics_list(request: Request, user: dict = Depends(require_auth)):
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
        log_error('comics/crud.py api_comics_list: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Создание нового комикса из списка файлов. ──

@router.post('/api/comics/add')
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
        log_error('comics/crud.py api_comics_add: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Удаление комикса и всех его страниц. ──

@router.post('/api/comics/delete')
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
        log_error('comics/crud.py api_comics_delete: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Данные комикса со страницами. ──

@router.post('/api/comics/get')
async def api_comics_get(request: Request, user: dict = Depends(require_auth)):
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
        log_error('comics/crud.py api_comics_get: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Обновление комикса (название, страницы, обложка). ──

@router.post('/api/comics/update')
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
            existing_rows = (
                await session.execute(
                    text('SELECT id, file_path FROM comic_pages WHERE comic_id = :comic_id'),
                    {'comic_id': comic_id},
                )
            ).fetchall()
            existing_map: dict[str, int] = {r[1]: r[0] for r in existing_rows}
            incoming_set = set(paths)

            removed = [p for p in existing_map if p not in incoming_set]
            for p in removed:
                await session.execute(
                    text('DELETE FROM comic_pages WHERE id = :pid'),
                    {'pid': existing_map[p]},
                )

            for i, p in enumerate(paths, start=1):
                if p in existing_map:
                    await session.execute(
                        text('UPDATE comic_pages SET page_number = :pn WHERE id = :pid'),
                        {'pn': i, 'pid': existing_map[p]},
                    )
                else:
                    await session.execute(
                        text('INSERT INTO comic_pages (comic_id, page_number, file_path) '
                             'VALUES (:comic_id, :page_number, :file_path)'),
                        {'comic_id': comic_id, 'page_number': i, 'file_path': p},
                    )
            await session.commit()
        return {'ok': True}
    except Exception as e:
        log_error('comics/crud.py api_comics_update: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Split comic BEFORE at_page: pages ≥ at_page move to a new '{title} (II)' comic. ──

@router.post('/api/comics/{comic_id}/split')
async def api_comics_split(comic_id: int, request: Request, user: dict = Depends(require_permission('comics-edit'))):
    """Split comic BEFORE at_page: pages ≥ at_page move to a new '{title} (II)' comic.

    Row ids survive on both sides; page numbers compacted 1..N per side;
    new comic cover = first moved page.
    """
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    at_page = data.get('at_page')
    if isinstance(at_page, bool) or not isinstance(at_page, int):
        return JSONResponse(status_code=400, content={'error': 'at_page must be an int'})
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT title FROM comics WHERE id = :comic_id'),
                    {'comic_id': comic_id},
                )
            ).fetchone()
            if not row:
                return JSONResponse(status_code=404, content={'error': 'not_found'})
            pages = (
                await session.execute(
                    text('SELECT id, file_path FROM comic_pages WHERE comic_id = :comic_id ORDER BY page_number'),
                    {'comic_id': comic_id},
                )
            ).fetchall()
            if not 2 <= at_page <= len(pages):
                return JSONResponse(status_code=400, content={'error': 'invalid_split_point'})
            head, tail = pages[:at_page - 1], pages[at_page - 1:]
            second_title = row[0] + ' (II)'
            ins = await session.execute(
                text('INSERT INTO comics (title, cover_path, source, source_id) '
                     'VALUES (:title, :cover, :source, :source_id)'),
                {'title': second_title, 'cover': tail[0][1], 'source': '', 'source_id': ''},
            )
            second_id = cast(CursorResult, ins).lastrowid
            for idx, (pid, _path) in enumerate(head, start=1):
                await session.execute(
                    text('UPDATE comic_pages SET page_number = :pn WHERE id = :pid'),
                    {'pn': idx, 'pid': pid},
                )
            for idx, (pid, _path) in enumerate(tail, start=1):
                await session.execute(
                    text('UPDATE comic_pages SET comic_id = :cid, page_number = :pn WHERE id = :pid'),
                    {'cid': second_id, 'pn': idx, 'pid': pid},
                )
            await session.commit()
        log_info('[Comics] split #%s at %s → new #%s (%d moved)', comic_id, at_page, second_id, len(tail))
        return {'ok': True, 'first_id': comic_id, 'second_id': second_id,
                'title': second_title, 'moved': len(tail)}
    except Exception as e:
        log_error('comics/crud.py api_comics_split: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


# ── Merge ids=[a, b]: b's pages appended after a's (renumbered), b deleted. ──

@router.post('/api/comics/merge')
async def api_comics_merge(request: Request, user: dict = Depends(require_permission('comics-edit'))):
    """Merge ids=[a, b]: b's pages appended after a's (renumbered), b deleted."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    ids = data.get('ids')
    if (not isinstance(ids, list) or len(ids) != 2
            or any(isinstance(i, bool) or not isinstance(i, int) for i in ids)):
        return JSONResponse(status_code=400, content={'error': 'ids must be [a, b] ints'})
    id_a, id_b = ids
    if id_a == id_b:
        return JSONResponse(status_code=400, content={'error': 'cannot merge a comic into itself'})
    try:
        async with get_async_session() as session:
            ra = (
                await session.execute(
                    text('SELECT title FROM comics WHERE id = :comic_id'),
                    {'comic_id': id_a},
                )
            ).fetchone()
            if not ra:
                return JSONResponse(status_code=404, content={'error': 'source_not_found'})
            rb = (
                await session.execute(
                    text('SELECT id FROM comics WHERE id = :comic_id'),
                    {'comic_id': id_b},
                )
            ).fetchone()
            if not rb:
                return JSONResponse(status_code=404, content={'error': 'target_not_found'})
            pages_b = (
                await session.execute(
                    text('SELECT id FROM comic_pages WHERE comic_id = :comic_id ORDER BY page_number'),
                    {'comic_id': id_b},
                )
            ).fetchall()
            offset = (
                await session.execute(
                    text('SELECT COALESCE(MAX(page_number), 0) FROM comic_pages WHERE comic_id = :comic_id'),
                    {'comic_id': id_a},
                )
            ).scalar_one()
            for idx, (pid,) in enumerate(pages_b, start=offset + 1):
                await session.execute(
                    text('UPDATE comic_pages SET comic_id = :cid, page_number = :pn WHERE id = :pid'),
                    {'cid': id_a, 'pn': idx, 'pid': pid},
                )
            await session.execute(text('DELETE FROM comics WHERE id = :comic_id'), {'comic_id': id_b})
            await session.commit()
        log_info('[Comics] merge #%s ← #%s (%d pages)', id_a, id_b, len(pages_b))
        return {'ok': True, 'id': id_a, 'title': ra[0], 'page_count': offset + len(pages_b)}
    except Exception as e:
        log_error('comics/crud.py api_comics_merge: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})
