"""Cryptomator vault control API (Approach A, P-фаза vault).

Эндпоинты:
- GET  /api/vault/status — состояние (auth).
- POST /api/vault/unlock — разблокировать; {password} опционален
  (иначе keyring/env); переданный пароль сохраняется в keyring для
  прозрачного ре-анлока. (admin)
- POST /api/vault/lock — заблокировать: freeze → grace → SIGINT →
  fusermount fallback. (admin)
"""
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from .. import state as _state
from ..auth import require_admin, require_auth
from ..helpers import log_error
from ..schemas import VaultLockResult, VaultStatusResponse, VaultUnlockResult
from ..services.vault_manager import VaultLocked

vault_router = APIRouter()


def _manager():
    vm = _state.vault_manager
    if vm is None:
        return None
    return vm


@vault_router.get('/api/vault/status', response_model=VaultStatusResponse)
async def api_vault_status(request: Request, user: dict = Depends(require_auth)):
    vm = _manager()
    if vm is None:
        return JSONResponse(status_code=503, content={'error': 'vault unavailable'})
    return vm.status()


@vault_router.post('/api/vault/unlock', response_model=VaultUnlockResult)
async def api_vault_unlock(request: Request, user: dict = Depends(require_admin)):
    vm = _manager()
    if vm is None:
        return JSONResponse(status_code=503, content={'error': 'vault unavailable'})
    try:
        data = await request.json()
    except Exception:
        data = {}
    password = (data.get('password') or '').strip() or None
    try:
        await vm.unlock(password=password)
    except VaultLocked:
        return JSONResponse(status_code=423, content={'error': 'locked_no_password'})
    except RuntimeError as e:
        log_error('vault unlock failed: %s', e)
        return JSONResponse(status_code=500, content={'error': 'unlock_failed'})
    # Клюринг заполняется ПОСЛЕ успеха, а не до попытки. Иначе опечатка
    # permanently затирала верный пароль: `_password` спрашивает клюринг первым,
    # поэтому каждая последующая авто-разблокировка (в т.ч. по idle) шла с
    # неверным паролем — и вернуть верный через этот эндпоинт было нельзя.
    if password and _state.credential_store is not None:
        try:
            _state.credential_store.set('vault_password', password)
        except Exception as e:
            log_error('vault: keyring save failed: %s', e)
    return {'ok': True, 'state': vm.state}


@vault_router.post('/api/vault/lock', response_model=VaultLockResult)
async def api_vault_lock(request: Request, user: dict = Depends(require_admin)):
    vm = _manager()
    if vm is None:
        return JSONResponse(status_code=503, content={'error': 'vault unavailable'})
    await vm.lock()
    return {'ok': True, 'state': vm.state}
