"""Trash routes: list / restore / purge.

Экспорт: trash_router

Ошибки — как везде в приложении: `{'error': snake}` и голый JSONResponse,
без per-route обработчиков (глобальные живут в `app/__init__.py`).
"""

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from ..auth import require_admin
from ..logging_setup import get_logger
from ..services.trash import DEFAULT_RETENTION_DAYS, get_entry, list_entries, purge_expired, restore

log = get_logger(__name__)

trash_router = APIRouter()

_MAX_RETENTION_DAYS = 3650


def _entry_payload(entry) -> dict:
    return {
        'id': entry.id,
        'path': entry.path,
        'original_path': entry.original_path,
        'size': entry.size,
        'sha256': entry.sha256,
        'deleted_at': entry.deleted_at,
        'restored_at': entry.restored_at,
        'reason': entry.reason,
    }


@trash_router.get('/api/trash', response_model=dict)
async def api_list_trash(admin_user: dict = Depends(require_admin)):
    entries = await list_entries()
    return {
        'ok': True,
        'entries': [_entry_payload(e) for e in entries],
        'total': len(entries),
    }


@trash_router.post('/api/trash/purge', response_model=dict)
async def api_purge_trash(
    days: int = DEFAULT_RETENTION_DAYS,
    admin_user: dict = Depends(require_admin),
):
    retention = max(0, min(days, _MAX_RETENTION_DAYS))
    removed = await purge_expired(retention)
    log.info('trash: purge removed entr(y/ies)', retention=retention, removed=removed)
    return {'ok': True, 'removed': removed}


@trash_router.post('/api/trash/{trash_id}/restore', response_model=dict)
async def api_restore_trash(trash_id: int, admin_user: dict = Depends(require_admin)):
    entry = await restore(trash_id)
    if entry is not None:
        return {'ok': True, 'id': entry.id, 'path': entry.original_path}

    # restore() тотален и на любой отказ возвращает None, поэтому «нет такой
    # записи» отличается от «есть, но восстановить нельзя» отдельным чтением.
    if await get_entry(trash_id) is None:
        log.warning('trash: restore requested for unknown', id=trash_id)
        return JSONResponse(status_code=404, content={'error': 'trash_entry_not_found'})
    return JSONResponse(status_code=409, content={'error': 'restore_refused'})
