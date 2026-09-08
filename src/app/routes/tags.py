"""Tags routes: autocomplete, add/remove, bulk, resolve.

Экспорт: tags_router
"""

import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..auth import require_admin
from ..database import get_async_session
from ..services.cache import invalidate_tag_read_caches
from ..services.tag_resolver import TagAliasResolver
from ..schemas import OkResult, TagsMutateResult, TagsResolveResult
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


# Массовое добавление/удаление тега для всех файлов.
@tags_router.post('/api/tags/bulk', response_model=OkResult)
async def api_tags_bulk(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    tag = data.get('tag', '').strip()
    action = data.get('action', 'add')
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    async with get_async_session() as session:
        rows = (await session.execute(text('SELECT path, tags FROM files'))).fetchall()
        for file_path, existing_tags in rows:
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            if action == 'add':
                tag_set.add(tag)
            else:
                tag_set.discard(tag)
            await session.execute(
                text('UPDATE files SET tags = :tags WHERE path = :path'),
                {'tags': ','.join(sorted(tag_set)), 'path': file_path},
            )
        await session.commit()
    invalidate_tag_read_caches(reason=f'tags_bulk:{action}')
    return {'ok': True}


# ── Tag alias resolution ──────────────────────────────────────────────

_resolver_cache: TagAliasResolver | None = None


def _get_resolver() -> TagAliasResolver:
    """Singleton resolver: загружает aliases из локального config."""
    global _resolver_cache
    if _resolver_cache is None:
        _resolver_cache = TagAliasResolver()
        _resolver_cache.load_from_config()
    return _resolver_cache


@tags_router.post('/api/tags/resolve', response_model=TagsResolveResult)
async def api_tags_resolve(request: Request, admin_user: dict = Depends(require_admin)):
    """Resolve tag alias → canonical + все связанные aliases.

    POST body: {"tag": "large_ass"}
    Response:  {"canonical": "huge_ass", "aliases": ["huge_ass", "large_ass"]}
    """
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    tag = (data.get('tag') or '').strip().lower()
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})

    resolver = _get_resolver()
    canonical = resolver.resolve(tag)
    aliases = resolver.expand(tag)

    return {'canonical': canonical, 'aliases': aliases}
