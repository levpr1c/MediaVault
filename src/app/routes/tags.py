"""Tags routes: autocomplete, add/remove, bulk, resolve.

Экспорт: tags_router
"""

import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..auth import require_admin
from ..services.tag_resolver import TagAliasResolver

tags_router = APIRouter()


def _web_app():
    """Lazy import web_app to avoid circular imports at module load time."""
    import web_app
    return web_app


# ── Routes ──────────────────────────────────────────────────────────────


@tags_router.get('/api/tags/autocomplete')
def api_tags_autocomplete(request: Request, admin_user: dict = Depends(require_admin)):
    """Autocomplete: search tags in local DB."""
    q = (request.query_params.get('q', '') or '').strip()
    if not q or len(q) < 2:
        return []
    wa = _web_app()
    db = wa._db_conn()
    try:
        rows = db.execute(
            'SELECT DISTINCT tags FROM files WHERE tags IS NOT NULL AND tags != ""'
        ).fetchall()
        all_tags = set()
        for (tags_str,) in rows:
            for t in tags_str.split(','):
                t = t.strip()
                if t and q.lower() in t.lower():
                    all_tags.add(t)
        sorted_tags = sorted(all_tags)[:20]
        return sorted_tags
    finally:
        db.close()


# Добавление/удаление тегов у файла.
@tags_router.post('/api/tags')
async def api_tags(request: Request, admin_user: dict = Depends(require_admin)):
    wa = _web_app()
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    path = data.get('path', '')
    tags = data.get('tags', [])
    action = data.get('action', 'add')
    if not path or not tags:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    rel = os.path.relpath(path, wa.settings.get('media_dir', '/'))
    if rel.startswith('..'):
        return JSONResponse(status_code=400, content={'error': 'invalid_path'})
    db = wa._db_conn()
    row = db.execute('SELECT id, tags FROM files WHERE path = ?', [rel]).fetchone()
    if not row:
        db.close()
        return JSONResponse(status_code=404, content={'error': 'file_not_found'})
    fid, existing_tags = row
    tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
    if action == 'add':
        tag_set.update(tags)
    else:
        tag_set.difference_update(tags)
    db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
    db.commit()
    db.close()
    return {'ok': True, 'tags': ','.join(sorted(tag_set))}


# Массовое добавление/удаление тега для всех файлов.
@tags_router.post('/api/tags/bulk')
async def api_tags_bulk(request: Request, admin_user: dict = Depends(require_admin)):
    wa = _web_app()
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    tag = data.get('tag', '').strip()
    action = data.get('action', 'add')
    if not tag:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    db = wa._db_conn()
    try:
        rows = db.execute('SELECT id, tags FROM files').fetchall()
        for fid, existing_tags in rows:
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            if action == 'add':
                tag_set.add(tag)
            else:
                tag_set.discard(tag)
            db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
        db.commit()
    finally:
        db.close()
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


@tags_router.post('/api/tags/resolve')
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
