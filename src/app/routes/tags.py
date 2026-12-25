"""Tags routes: autocomplete, add/remove.

Экспорт: tags_router
"""

import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..auth import require_admin, require_auth
from ..database import get_async_session
from ..schemas import TagsMutateResult
from ..services.cache import invalidate_tag_read_caches
from ..services.search_v2 import tag_frequencies
from ..state import settings

tags_router = APIRouter()


# ── Routes ──────────────────────────────────────────────────────────────


@tags_router.get('/api/tags/autocomplete', response_model=list[str])
async def api_tags_autocomplete(request: Request, admin_user: dict = Depends(require_admin)):
    """Autocomplete: search tags in local DB."""
    q = (request.query_params.get('q', '') or '').strip()
    if not q or len(q) < 2:
        return []
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text('SELECT DISTINCT tags FROM files WHERE tags IS NOT NULL AND tags != ""')
            )
        ).fetchall()
        all_tags = set()
        for row in rows:
            for t in row[0].split(','):
                t = t.strip()
                if t and q.lower() in t.lower():
                    all_tags.add(t)
        sorted_tags = sorted(all_tags)[:20]
        return sorted_tags


# Добавление/удаление тегов у файла.
@tags_router.get('/api/tags/frequencies', response_model=dict)
async def api_tags_frequencies(request: Request, user: dict = Depends(require_auth)):
    """Local tag document frequencies for TF-IDF accent-tag ranking."""
    return await tag_frequencies()


@tags_router.post('/api/tags', response_model=TagsMutateResult)
async def api_tags(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    path = data.get('path', '')
    tags = data.get('tags', [])
    action = data.get('action', 'add')
    if not path or not tags:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    media_dir = str(settings.get('media_dir', '/'))
    rel = os.path.relpath(path, media_dir)
    if rel.startswith('..'):
        return JSONResponse(status_code=400, content={'error': 'invalid_path'})
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT tags FROM files WHERE path = :path'), {'path': rel}
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'file_not_found'})
        existing_tags = row[0]
        tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
        if action == 'add':
            tag_set.update(tags)
        else:
            tag_set.difference_update(tags)
        await session.execute(
            text('UPDATE files SET tags = :tags WHERE path = :path'),
            {'tags': ','.join(sorted(tag_set)), 'path': rel},
        )
        await session.commit()
    invalidate_tag_read_caches(reason=f'tags:{action}')
    return {'ok': True, 'tags': ','.join(sorted(tag_set))}
