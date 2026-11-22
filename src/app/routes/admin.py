"""Admin routes: admin_panel, users CRUD, scan, dashboard.

Экспорт: admin_router
"""

import datetime as _dt
import json
import os

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import text

from ..auth import _invalidate_users_cache, require_admin, require_auth
from ..config import DEFAULT_ROLE_PRESETS, _DB_PATH, load_settings, save_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from ..schemas import (AdminUsersResponse, DashboardResponse, OkResult, RolePresetsResponse,
                       ScanLaunchResponse)
from ..session_server import invalidate_user_sessions

admin_router = APIRouter()


from ..state import settings as _settings, spawn_task

log = get_logger(__name__)

# ── Права пользователей (D4) ───────────────────────────────────────────
# users.permissions — JSON-строка {perm: bool}; пресеты ролей ниже.
# has_permission() — backend-зеркало фронтовой hasPerm (D1: гейт download).

KNOWN_PERMS: tuple[str, ...] = ('view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin')

ROLE_PRESETS: dict[str, list[str]] = DEFAULT_ROLE_PRESETS

ASSIGNABLE_ROLES: tuple[str, ...] = ('admin', 'moderator', 'user')


def normalize_permissions(raw) -> str | None:
    """Нормализует permissions (dict | list | JSON-строка) → JSON-строка {perm: bool}.

    Сохраняет только известные права (KNOWN_PERMS), не меняя порядок ключей —
    JSON-строка из API проходит round-trip без потерь. None → некорректный ввод.
    """
    if isinstance(raw, str):
        try:
            data = json.loads(raw)
        except (ValueError, TypeError):
            return None
    elif isinstance(raw, list):
        data = {p: True for p in raw}
    else:
        data = raw
    out: dict[str, bool] = {}
    if isinstance(data, dict):
        for key, val in data.items():
            if key in KNOWN_PERMS:
                out[key] = bool(val)
    elif isinstance(data, list):
        for p in data:
            if p in KNOWN_PERMS:
                out[p] = True
    else:
        return None
    return json.dumps(out)


def _effective_role_presets() -> dict[str, list[str]]:
    settings = load_settings()
    stored = settings.get('role_presets')
    merged = {**DEFAULT_ROLE_PRESETS, **(stored or {})}
    merged['god'] = list(KNOWN_PERMS)
    return merged


def preset_permissions(role: str) -> str:
    """JSON-строка пресета прав для роли (неизвестные роли → пресет user)."""
    presets = _effective_role_presets()
    perms = presets.get(role, presets.get('user', list(KNOWN_PERMS)))
    return json.dumps({p: True for p in perms})


def has_permission(role: str | None, permissions: str | None, perm: str) -> bool:
    """Backend-зеркало hasPerm: god → все права; явные permissions приоритетнее пресета.

    ЯВНЫЙ непустой набор прав АВТОРИТЕТЕН: право, которого в нём нет, = False.
    Раньше промах по словарю ПАДАЛ В ПРЕСЕТ роли, из-за чего снять галку «search»
    с user-роли было невозможно — гейт выдавал 'search' из пресета user
    ( workaround был зафиксирован в tests/test_permissions.py).
    Пустой/некорректный набор по-прежнему откатывается к пресету, чтобы
    `permissions = NULL` (legacy-аккаунты) и `{}` не превращались в lockout.
    """
    if role == 'god':
        return True
    if permissions:
        parsed = normalize_permissions(permissions)
        if parsed is not None:
            data = json.loads(parsed)
            if perm in data:
                return bool(data[perm])
            if data:
                return False
    presets = _effective_role_presets()
    return perm in presets.get(role or 'user', presets.get('user', list(KNOWN_PERMS)))


def require_permission(perm: str):
    """Depends-фабрика: require_auth + проверка права perm (D1).

    Использование: Depends(require_permission('download')) — гейт скачивания
    для search-эндпоинтов. Читает permissions из БД (users.permissions),
    прогоняет через has_permission; god → всегда разрешено.
    """
    async def _check(request: Request) -> dict[str, str | bool]:
        user = await require_auth(request)
        if not user.get('authenticated'):
            raise HTTPException(status_code=401, detail={'error': 'auth_required'})
        if user.get('role') == 'god':
            return user
        permissions = None
        uid = request.session.get('user_id')
        if uid is not None:
            try:
                async with get_async_session() as session:
                    row = (
                        await session.execute(
                            text('SELECT permissions FROM users WHERE id = :id'),
                            {'id': uid},
                        )
                    ).fetchone()
                    permissions = row[0] if row else None
            except Exception:
                permissions = None
        if not has_permission(user.get('role'), permissions, perm):
            log.debug(
                '[Auth] require_permission: FORBIDDEN',
                perm=perm,
                user=user.get('username'),
                role=user.get('role'),
            )
            raise HTTPException(status_code=403, detail={
                'error': 'forbidden', 'message': f'{perm} permission required',
            })
        return user
    return _check


def require_any_permission(*perms: str):
    """Depends-фабрика: require_auth + проверка ЛЮБОГО из переданных прав.

    Использование: Depends(require_any_permission('tag', 'comics-edit'))
    — доступ есть если есть хотя бы одно из прав. God → всегда разрешено.
    """
    async def _check(request: Request) -> dict[str, str | bool]:
        user = await require_auth(request)
        if not user.get('authenticated'):
            raise HTTPException(status_code=401, detail={'error': 'auth_required'})
        if user.get('role') == 'god':
            return user
        permissions = None
        uid = request.session.get('user_id')
        if uid is not None:
            try:
                async with get_async_session() as session:
                    row = (
                        await session.execute(
                            text('SELECT permissions FROM users WHERE id = :id'),
                            {'id': uid},
                        )
                    ).fetchone()
                    permissions = row[0] if row else None
            except Exception:
                permissions = None
        role = user.get('role')
        if not any(has_permission(role, permissions, p) for p in perms):
            log.debug(
                '[Auth] require_any_permission: FORBIDDEN',
                join=','.join(perms),
                user=user.get('username'),
                role=role,
            )
            raise HTTPException(status_code=403, detail={
                'error': 'forbidden', 'message': f'any of {", ".join(perms)} permissions required',
            })
        return user
    return _check


def _effective_server_download_roles() -> list[str]:
    stored = load_settings().get('download_server_roles')
    if isinstance(stored, list):
        return [r for r in stored if isinstance(r, str)]
    from ..config import DEFAULT_SERVER_DOWNLOAD_ROLES
    return list(DEFAULT_SERVER_DOWNLOAD_ROLES)


def can_server_download(role: str | None, permissions: str | None) -> bool:
    """W5-7: роль в download_server_roles И право download; god всегда True."""
    if role == 'god':
        return True
    if (role or 'user') not in _effective_server_download_roles():
        return False
    return has_permission(role, permissions, 'download')


def require_server_download():
    """Depends: require_auth + can_server_download (W5-7, гейт server-fetch)."""
    async def _check(request: Request) -> dict[str, str | bool]:
        user = await require_auth(request)
        if not user.get('authenticated'):
            raise HTTPException(status_code=401, detail={'error': 'auth_required'})
        if user.get('role') == 'god':
            return user
        permissions = None
        uid = request.session.get('user_id')
        if uid is not None:
            try:
                async with get_async_session() as session:
                    row = (
                        await session.execute(
                            text('SELECT permissions FROM users WHERE id = :id'),
                            {'id': uid},
                        )
                    ).fetchone()
                    permissions = row[0] if row else None
            except Exception:
                permissions = None
        if not can_server_download(user.get('role'), permissions):
            log.debug(
                '[Auth] require_server_download: FORBIDDEN',
                user=user.get('username'),
                role=user.get('role'),
            )
            raise HTTPException(status_code=403, detail={
                'error': 'forbidden', 'message': 'server download permission required',
            })
        return user
    return _check


# ── Role presets API ───────────────────────────────────────────────────────


async def _json_object(request: Request) -> tuple[dict | None, JSONResponse | None]:
    """Разобрать JSON-тело запроса в dict.

    `await request.json()` бросает на битом JSON, а `.get()` падает на любом
    не-dict (список/строка/число) — оба случая уезжали в 500 через
    ServerErrorMiddleware. Здесь они становятся 400, как и остальные ошибки API
    (`{'error': snake}`, конвенция `__init__.py:382`).

    Возвращает `(data, None)` либо `(None, err_response)` — вызывающий делает
    `if err: return err`.
    """
    try:
        data = await request.json()
    except Exception:
        return None, JSONResponse(status_code=400, content={'error': 'invalid_json'})
    if data is None:
        return None, JSONResponse(status_code=400, content={'error': 'no data'})
    if not isinstance(data, dict):
        return None, JSONResponse(status_code=400, content={'error': 'invalid_data'})
    return data, None


@admin_router.get('/api/admin/role-presets', response_model=RolePresetsResponse)
async def api_admin_role_presets_get(request: Request, user: dict = Depends(require_admin)):
    """Return effective role presets (merged settings + defaults, god forced)."""
    return {'presets': _effective_role_presets()}


@admin_router.post('/api/admin/role-presets', response_model=RolePresetsResponse)
async def api_admin_role_presets_set(request: Request, user: dict = Depends(require_admin)):
    """Save role presets with validation.

    - god role is immutable (always all KNOWN_PERMS)
    - admin role always contains 'admin' perm
    - unknown permissions filtered out
    - empty permission list allowed
    - unknown roles (not in ASSIGNABLE_ROLES + god) discarded
    """
    data = await request.json()
    if data is None or not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_data'})
    incoming = data.get('presets')
    if incoming is None or not isinstance(incoming, dict):
        return JSONResponse(status_code=400, content={'error': 'missing_presets'})

    valid_roles = set(ASSIGNABLE_ROLES) | {'god'}
    cleaned: dict[str, list[str]] = {}
    for role, perms in incoming.items():
        if role not in valid_roles:
            continue
        if not isinstance(perms, list):
            continue
        if role == 'god':
            # god is immutable — always all KNOWN_PERMS
            cleaned['god'] = list(KNOWN_PERMS)
            continue
        filtered = [p for p in perms if p in KNOWN_PERMS]
        # admin role always contains 'admin' perm
        if role == 'admin' and 'admin' not in filtered:
            filtered.append('admin')
        cleaned[role] = filtered

    settings = load_settings()
    settings['role_presets'] = cleaned
    save_settings(settings)
    return {'presets': _effective_role_presets()}


# ── Routes ────────────────────────────────────────────────────────────────


@admin_router.get('/content-mgmnt')
async def content_page_legacy(request: Request):
    if request.session.get('role') != 'admin':
        return RedirectResponse('/', status_code=303)
    return RedirectResponse('/content-mgmt/tags-manage', status_code=303)


@admin_router.get('/api/admin/access', response_model=AdminUsersResponse)
async def api_admin_users(request: Request, user: dict = Depends(require_admin)):
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT id, username, role, permissions, created_at FROM users ORDER BY id'))).fetchall()
    users = [{
        'id': r[0],
        'username': r[1],
        'role': r[2],
        'permissions': r[3],
        'created_at': _dt.datetime.fromtimestamp(r[4]).strftime('%Y-%m-%d %H:%M') if r[4] and r[4] > 0 else '',
    } for r in rows]
    return {'users': users}


@admin_router.post('/api/admin/access', response_model=OkResult)
async def api_admin_add_user(request: Request, user: dict = Depends(require_admin)):
    data, err = await _json_object(request)
    if err:
        return err
    username = data.get('username', '')
    password = data.get('password', '')
    role = data.get('role', 'user')
    if not isinstance(username, str):
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    if not isinstance(password, str):
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    username = username.strip()
    if role == 'god':
        # GOD выдается только миграцией (первый акк) — через API не присваивается
        return JSONResponse(status_code=400, content={'error': 'god_role_not_assignable'})
    if role not in ASSIGNABLE_ROLES:
        return JSONResponse(status_code=400, content={'error': 'invalid_role'})
    if not username or len(password) < 8:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    if 'permissions' in data:
        permissions = normalize_permissions(data['permissions'])
        if permissions is None:
            return JSONResponse(status_code=400, content={'error': 'invalid_permissions'})
    else:
        permissions = preset_permissions(role)
    try:
        from werkzeug.security import generate_password_hash
        async with get_async_session() as session:
            # Предварительная проверка: клиент получает snake_case-код вместо
            # текста sqlite3 с SQL и параметрами INSERT.
            exists = (await session.execute(
                text('SELECT 1 FROM users WHERE username = :username'),
                {'username': username},
            )).fetchone()
            if exists is not None:
                return JSONResponse(status_code=400, content={'error': 'user_exists'})
            await session.execute(
                text('INSERT INTO users (username, password_hash, role, permissions) '
                     'VALUES (:username, :password_hash, :role, :permissions)'),
                {'username': username, 'password_hash': generate_password_hash(password),
                 'role': role, 'permissions': permissions})
            await session.commit()
        _invalidate_users_cache()
        return {'ok': True}
    except Exception as e:
        log.error('[Admin] create user failed', username=username, error=e)
        return JSONResponse(status_code=400, content={'error': 'user_create_failed'})


@admin_router.delete('/api/admin/access/{user_id}', response_model=OkResult)
async def api_admin_delete_user(user_id: int, request: Request, user: dict = Depends(require_admin)):
    try:
        async with get_async_session() as session:
            row = (await session.execute(
                text('SELECT role FROM users WHERE id = :uid'), {'uid': user_id})).fetchone()
            if row is None:
                return JSONResponse(status_code=404, content={'error': 'user_not_found'})
            if row[0] in ('god', 'admin'):
                # god — владелец (D7); admin нельзя удалять (легаси-поведение)
                return JSONResponse(status_code=400, content={'error': 'cannot_delete_protected_role'})
            await session.execute(text('DELETE FROM users WHERE id = :uid'), {'uid': user_id})
            await session.commit()
        _invalidate_users_cache()
        # Аккаунта больше нет, а строки `sessions` живут ещё сутки: без этой
        # уборки удалённый пользователь продолжал бы работать до истечения TTL.
        await invalidate_user_sessions(user_id)
        return {'ok': True}
    except Exception as e:
        log.error('[Admin] delete user failed', target_user_id=user_id, error=e)
        return JSONResponse(status_code=400, content={'error': 'user_delete_failed'})


@admin_router.post('/api/admin/access/{user_id}/role', response_model=OkResult)
async def api_admin_set_role(user_id: int, request: Request, user: dict = Depends(require_admin)):
    data, err = await _json_object(request)
    if err:
        return err
    if 'role' not in data:
        # Раньше role дефолтился в 'user' — запрос без поля молча демотировал цель.
        return JSONResponse(status_code=400, content={'error': 'invalid_role'})
    role = data['role']
    if role == 'god':
        return JSONResponse(status_code=400, content={'error': 'god_role_not_assignable'})
    if role not in ASSIGNABLE_ROLES:
        return JSONResponse(status_code=400, content={'error': 'invalid_role'})
    if user.get('role') != 'god' and role != 'admin' and request.session.get('user_id') == user_id:
        # Админ не снимает admin-право с себя: после истечения сессии аккаунт
        # становится неуправляемым. Смена своих прав при сохранении роли — можно.
        return JSONResponse(status_code=400, content={'error': 'cannot_change_own_role'})
    async with get_async_session() as session:
        current = (await session.execute(
            text('SELECT role FROM users WHERE id = :uid'), {'uid': user_id})).fetchone()
        if current is None:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if current[0] == 'god':
            # Роль god нельзя снять (D7)
            return JSONResponse(status_code=400, content={'error': 'cannot_change_god_role'})
        if 'permissions' in data:
            permissions = normalize_permissions(data['permissions'])
            if permissions is None:
                return JSONResponse(status_code=400, content={'error': 'invalid_permissions'})
        else:
            # permissions не передан → пресет по роли (D4)
            permissions = preset_permissions(role)
        await session.execute(
            text('UPDATE users SET role = :role, permissions = :permissions WHERE id = :uid'),
            {'role': role, 'permissions': permissions, 'uid': user_id})
        await session.commit()
    _invalidate_users_cache()
    # Роль в сессии — снимок на момент логина (`require_admin` читает её из
    # сессии, а не из БД), поэтому понижение роли без стирания строк оставило
    # бы прежние admin-права до конца TTL. Само-демоция тем самым разлогинивает
    # самого актора — это намеренно: иначе он сохранил бы власть до истечения сессии.
    await invalidate_user_sessions(user_id)
    return {'ok': True}


@admin_router.post('/api/admin/access/{user_id}/password', response_model=OkResult)
async def api_admin_set_password(user_id: int, request: Request, user: dict = Depends(require_admin)):
    data, err = await _json_object(request)
    if err:
        return err
    password = data.get('password', '')
    if not isinstance(password, str):
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    if len(password) < 8:
        return JSONResponse(status_code=400, content={'error': 'password_too_short'})
    from werkzeug.security import generate_password_hash
    async with get_async_session() as session:
        row = (await session.execute(
            text('SELECT role FROM users WHERE id = :uid'), {'uid': user_id})).fetchone()
        if row is None:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if row[0] == 'god':
            return JSONResponse(status_code=400, content={'error': 'cannot_modify_god_account'})
        await session.execute(text('UPDATE users SET password_hash = :phash WHERE id = :uid'),
                              {'phash': generate_password_hash(password), 'uid': user_id})
        await session.commit()
    _invalidate_users_cache()
    # Сброс пароля — событие безопасности: строки цели стираются, чтобы админ,
    # знавший старый пароль, не мог продолжить работу по уже открытой сессии.
    await invalidate_user_sessions(user_id)
    return {'ok': True}


@admin_router.post('/api/admin/users/{user_id}/reset-2fa', response_model=OkResult)
async def api_admin_reset_2fa(user_id: int, request: Request, user: dict = Depends(require_admin)):
    """Эскап-хатч lockout (Phase D): сброс 2FA юзера, потерявшего авторизатор и recovery-коды."""
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT id, role FROM users WHERE id = :uid'), {'uid': user_id}
            )
        ).fetchone()
        if row is None:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if row[1] == 'god':
            return JSONResponse(status_code=400, content={'error': 'cannot_modify_god_account'})
        await session.execute(
            text(
                'UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL '
                'WHERE id = :uid'
            ),
            {'uid': user_id},
        )
        await session.commit()
    # Сброс 2FA — событие безопасности: сессии цели стираются, чтобы сброс
    # (эскап-хатч при потере авторизатора) не оставил живого доступа по старой
    # сессии. Новый вход, как и раньше, пройдёт без второго фактора.
    await invalidate_user_sessions(user_id)
    return {'ok': True}


@admin_router.post('/api/rescan/full', response_model=ScanLaunchResponse,
                        response_model_exclude_unset=True)
async def api_rescan_full(request: Request, user: dict = Depends(require_admin)):

    from ..tasks import scan as scan_module
    log.debug('rescan_full: full rescan requested')
    media_dir = _settings.get('media_dir', '')
    if not media_dir:
        log.debug('rescan_full: no media_dir set')
        return JSONResponse(status_code=400, content={'ok': False, 'error': 'no media_dir'})
    if scan_module._scan_in_progress:
        log.debug('rescan_full: scan already in progress')
        return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
    spawn_task('scan-full', scan_module.full_scan())
    from ..services import metrics
    metrics.scans_total.labels(kind='full').inc()
    return {'ok': True, 'async': True}


@admin_router.post('/api/scan_folder', response_model=ScanLaunchResponse,
                        response_model_exclude_unset=True)
async def api_scan_folder(request: Request, user: dict = Depends(require_admin)):

    from ..tasks import scan as scan_module
    log.debug('scan_folder: manual scan requested')
    media_dir = _settings.get('media_dir', '')
    if not media_dir:
        log.debug('scan_folder: no media_dir set')
        return JSONResponse(status_code=400, content={'ok': False, 'error': 'no media_dir'})
    log.debug('scan_folder', media_dir=media_dir)
    if scan_module._scan_in_progress:
        log.debug('scan_folder: scan already in progress')
        return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
    spawn_task('scan-quick', scan_module.quick_scan(True))
    from ..services import metrics
    metrics.scans_total.labels(kind='quick').inc()
    return {'ok': True, 'async': True}


@admin_router.get('/api/admin/scan-progress', response_model=dict)
async def api_admin_scan_progress(request: Request, user: dict = Depends(require_admin)):
    from ..tasks import scan as scan_module
    async with scan_module._scan_progress_lock:
        return {k: scan_module._scan_progress[k] for k in scan_module._scan_progress}


# ── SFW/NSFW классификация (модель WD-теггера + fallback по тегам) ─────────
#
# Три эндпоинта, один реестр (`tasks/sfw_classify.py`): POST запускает прогон
# (или присоединяется к идущему), GET отдаёт прогресс + доступность модели,
# POST /cancel просит остановиться. Рейтинг едет в `files.content_rating` —
# единственную колонку, которую эта фича пишет.

async def _sfw_body(request: Request) -> tuple[dict, JSONResponse | None]:
    """Тело POST опционально: пустое = дефолты (`auto`, без limit, без force)."""
    raw = await request.body()
    if not raw:
        return {}, None
    try:
        data = json.loads(raw)
    except ValueError:
        return {}, JSONResponse(status_code=400, content={'error': 'invalid_json'})
    if data is None:
        return {}, None
    if not isinstance(data, dict):
        return {}, JSONResponse(status_code=400, content={'error': 'invalid_data'})
    return data, None


@admin_router.post('/api/admin/sfw-classify', response_model=dict)
async def api_sfw_classify_start(request: Request, user: dict = Depends(require_admin)):
    """Прогнать классификацию. Тело: ``{limit?: int, mode?: auto|model|tags, force?: bool}``.

    `mode=model` на установке без extra — 400 `tagger_not_installed` с подсказкой,
    а не тихий запуск в тег-режиме: кнопка должна объяснить, как включить модель.
    `auto` (дефолт) честно уходит в тег-fallback и возвращает `source: 'tags'`.
    """
    from ..services import sfw_classify as _sfw
    from ..tasks import sfw_classify as job

    data, err = await _sfw_body(request)
    if err:
        return err
    try:
        limit = int(data.get('limit') or 0)
    except (TypeError, ValueError):
        return JSONResponse(status_code=400, content={'error': 'invalid_limit'})
    limit = max(0, min(limit, 100_000))
    mode = str(data.get('mode') or 'auto').strip().lower()
    if mode not in ('auto', 'model', 'tags'):
        return JSONResponse(status_code=400, content={'error': 'invalid_mode'})
    force = bool(data.get('force'))
    if mode == 'model' and not _sfw.tagger_status()['available']:
        return JSONResponse(status_code=400, content={
            'error': 'tagger_not_installed', 'hint': _sfw.INSTALL_HINT,
        })
    result = await job.start(limit=limit, mode=mode, force=force, trigger='manual')
    if result.get('already_running'):
        return JSONResponse(status_code=409, content=result)
    if not result.get('ok'):
        return JSONResponse(status_code=400, content=result)
    return result


@admin_router.get('/api/admin/sfw-classify/status', response_model=dict)
async def api_sfw_classify_status(request: Request, user: dict = Depends(require_admin)):
    """Прогресс последнего прогона + проба модели (для текста кнопки).

    `distribution` — живое распределение `files.content_rating` по всей
    библиотеке, а НЕ счётчики прогона: `_progress` обнуляется на каждом старте и
    после рестарта процесса, поэтому панель, читающая только его, показывала
    «0 general · 0 sensitive · …» при 1506 explicit в базе. Поле read-only и
    считается одним `GROUP BY`; ошибка чтения не валит статус — панель тогда
    просто не рисует строку «в библиотеке».
    """
    from ..services import sfw_classify as _sfw
    from ..tasks import sfw_classify as job

    from ..state import settings as _live_settings

    status = job.get_status()
    status['tagger'] = _sfw.tagger_status()
    status['auto_classify'] = bool(_live_settings.get('sfw_auto_classify', True))
    status['cancel_commands'] = job.cancel_commands()
    status['last_decision'] = job.last_decision()
    try:
        status['distribution'] = await job.distribution()
    except Exception as e:
        # Статус важнее распределения: прогон продолжается, панель просто
        # не нарисует строку «в библиотеке».
        status['distribution'] = {}
        log.warning('sfw_classify: distribution read failed', error=e)
    return status


@admin_router.post('/api/admin/sfw-classify/cancel', response_model=dict)
async def api_sfw_classify_cancel(request: Request, user: dict = Depends(require_admin)):
    """Попросить прогон остановиться; уже записанные рейтинги остаются."""
    from ..tasks import sfw_classify as job

    requested = job.request_cancel()
    return {'ok': True, 'cancelled': requested, **job.get_status()}


# ── Art/real классификация (модель anime_real_cls) ─────────────────────────
#
# Три эндпоинта, один реестр (`tasks/content_kind_job.py`): POST запускает прогон
# (или присоединяется к идущему), GET отдаёт прогресс + доступность модели,
# POST /cancel просит остановиться. Результат едет в `files.content_kind` —
# ОТДЕЛЬНУЮ колонку, не в `content_class` (там другой словарь, см. миграцию
# `a83f5d1c9e70`).


@admin_router.post('/api/admin/content-kind', response_model=dict)
async def api_content_kind_start(request: Request, user: dict = Depends(require_admin)):
    """Прогнать классификацию «фотография / рисунок». Тело: ``{limit?: int, force?: bool}``.

    `force` перезаписывает уже размеченные строки; без него берутся только
    `content_kind IS NULL`. Модель докачивается на первом прогоне (16.8 МБ) —
    отказ extra возвращает 400 с подсказкой, как его включить.
    """
    from ..services import content_kind as _kind
    from ..tasks import content_kind_job as job

    data, err = await _sfw_body(request)
    if err:
        return err
    try:
        limit = int(data.get('limit') or 0)
    except (TypeError, ValueError):
        return JSONResponse(status_code=400, content={'error': 'invalid_limit'})
    limit = max(0, min(limit, 100_000))
    force = bool(data.get('force'))
    availability = _kind.status()
    if not availability['available']:
        return JSONResponse(status_code=400, content={
            'error': 'tagger_not_installed',
            'hint': _kind.INSTALL_HINT,
            'reason': availability['reason'],
        })
    result = await job.start(limit=limit, force=force, trigger='manual')
    if result.get('already_running'):
        return JSONResponse(status_code=409, content=result)
    if not result.get('ok'):
        return JSONResponse(status_code=400, content=result)
    return result


@admin_router.get('/api/admin/content-kind/status', response_model=dict)
async def api_content_kind_status(request: Request, user: dict = Depends(require_admin)):
    """Прогресс последнего прогона + проба модели + живое распределение колонки."""
    from ..services import content_kind as _kind
    from ..tasks import content_kind_job as job

    from ..state import settings as _live_settings

    status = job.get_status()
    status['model'] = _kind.status()
    status['auto_classify'] = bool(_live_settings.get(job.AUTO_SETTING, True))
    status['cancel_commands'] = job.cancel_commands()
    status['last_decision'] = job.last_decision()
    try:
        status['distribution'] = await job.distribution()
    except Exception as e:
        # Статус важнее распределения: панель просто не нарисует строку «в библиотеке».
        status['distribution'] = {}
        log.warning('content_kind: distribution read failed', error=e)
    return status


@admin_router.post('/api/admin/content-kind/cancel', response_model=dict)
async def api_content_kind_cancel(request: Request, user: dict = Depends(require_admin)):
    """Попросить прогон остановиться; уже записанные значения остаются."""
    from ..tasks import content_kind_job as job

    requested = job.request_cancel()
    return {'ok': True, 'cancelled': requested, **job.get_status()}


# ── Пайплайн библиотеки (стадии, авто/ручная матрица) ───────────────────────
#
# Два эндпоинта, один реестр (`tasks/pipeline.py`). GET отдаёт состояние КАЖДОЙ
# стадии (сделано/нет + причина), POST запускает одну. Авто-стадии (scan и
# comics на первом запуске, classify на позднем) стартуют из lifespan; здесь
# можно повторить руками что угодно. tagfetch и model_tags существуют ТОЛЬКО
# как кнопки — это решение владельца, а не недоделка.


@admin_router.get('/api/admin/pipeline/status', response_model=dict)
async def api_admin_pipeline_status(request: Request, user: dict = Depends(require_admin)):
    """Состояние пайплайна: стадии, «первый ли запуск», что идёт сейчас, задачи.

    Читает `pipeline_state` (что стадия отработала) и живые счётчики
    (файлы/комиксы/теги/классификация) — см. `tasks/pipeline.status` за формой.
    """
    from ..tasks import pipeline

    return await pipeline.status()


@admin_router.post('/api/admin/pipeline/run', response_model=dict)
async def api_admin_pipeline_run(request: Request, user: dict = Depends(require_admin)):
    """Запустить стадию. Тело: ``{stage: scan|comics|classify|tagfetch|model_tags}``.

    Отказы — `{'error': snake}`: `invalid_json` / `invalid_data` (тело),
    `unknown_stage`, `already_running` (409), `no_media_dir`, `scan_in_progress`
    (опять 409 — работа уже идёт), `nothing_to_tag`, `tagger_not_installed`.
    """
    from ..tasks import pipeline

    data, err = await _sfw_body(request)
    if err:
        return err
    stage = str(data.get('stage') or '').strip().lower()
    if not stage:
        return JSONResponse(status_code=400, content={'error': 'unknown_stage',
                                                      'stages': list(pipeline.STAGES)})
    result = await pipeline.run_stage(stage)
    if result.get('ok'):
        return result
    code = 409 if result.get('error') in ('already_running', 'scan_in_progress') else 400
    return JSONResponse(status_code=code, content=result)


# ── Backfill post dates (files.post_date / post_id у уже скачанных) ───────
#
# Три эндпоинта, один реестр (`tasks/backfill_post_dates.py`): POST запускает
# прогон (или присоединяется к идущему), GET отдаёт прогресс + размер очереди,
# POST /cancel просит остановиться. Пишутся только `files.post_date` /
# `files.post_id`, и только если там ещё пусто (COALESCE).


@admin_router.post('/api/admin/backfill-dates', response_model=dict)
async def api_backfill_dates_start(request: Request, user: dict = Depends(require_admin)):
    """Прогнать до-заполнение дат. Тело: ``{limit?: int}`` (по умолчанию 400)."""
    from ..tasks import backfill_post_dates as job

    data, err = await _sfw_body(request)
    if err:
        return err
    try:
        limit = int(data.get('limit') or job.DEFAULT_LIMIT)
    except (TypeError, ValueError):
        return JSONResponse(status_code=400, content={'error': 'invalid_limit'})
    limit = max(0, min(limit, job.MAX_LIMIT))
    result = await job.start(limit=limit, trigger='manual')
    if result.get('already_running'):
        return JSONResponse(status_code=409, content=result)
    if not result.get('ok'):
        return JSONResponse(status_code=400, content=result)
    return result


@admin_router.get('/api/admin/backfill-dates/status', response_model=dict)
async def api_backfill_dates_status(request: Request, user: dict = Depends(require_admin)):
    """Прогресс последнего прогона + живой размер очереди (для текста кнопки)."""
    from ..tasks import backfill_post_dates as job

    from ..state import settings as _live_settings

    status = job.get_status()
    status['auto_backfill'] = bool(_live_settings.get('backfill_dates_auto', False))
    status['cancel_commands'] = job.cancel_commands()
    status['last_decision'] = job.last_decision()
    try:
        status['pending'] = await job.count_pending()
    except Exception as e:
        # Статус важнее счётчика: прогон продолжается, панель просто не рисует
        # строку «в очереди».
        status['pending'] = 0
        log.warning('backfill_post_dates: pending read failed', error=e)
    return status


@admin_router.post('/api/admin/backfill-dates/cancel', response_model=dict)
async def api_backfill_dates_cancel(request: Request, user: dict = Depends(require_admin)):
    """Попросить прогон остановиться; уже записанные даты остаются."""
    from ..tasks import backfill_post_dates as job

    requested = job.request_cancel()
    return {'ok': True, 'cancelled': requested, **job.get_status()}


@admin_router.get('/api/admin/dashboard', response_model=DashboardResponse)
async def api_admin_dashboard(request: Request, user: dict = Depends(require_admin)):
    async with get_async_session() as session:
        total = (await session.execute(text('SELECT COUNT(*) FROM files'))).scalar_one()

        comics_total = (await session.execute(
            text('SELECT COUNT(*) FROM comics')
        )).scalar_one()

        db_size = os.path.getsize(_DB_PATH) if os.path.exists(_DB_PATH) else 0
        db_size_str = f'{db_size / 1024 / 1024:.1f} MB' if db_size > 0 else '0 MB'

        _AUTO_TAGS = {'photo', 'video', 'gif', 'animated', 'sound'}
        all_tags_rows = (await session.execute(
            text("SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ''")
        )).fetchall()
        tagged = 0
        auto_tagged = 0
        for row in all_tags_rows:
            file_tags = set(t.strip().lower() for t in row[0].split(',') if t.strip())
            if file_tags - _AUTO_TAGS:
                tagged += 1
            else:
                auto_tagged += 1
        untagged = total - len(all_tags_rows)

        rows = (await session.execute(text("SELECT type, COUNT(*) as cnt FROM files GROUP BY type"))).fetchall()
        img_cnt = video_cnt = other_cnt = 0
        for t, cnt in rows:
            t_lower = t.lower() if t else ''
            if t_lower == 'image':
                img_cnt += cnt
            elif t_lower == 'video':
                video_cnt += cnt
            else:
                other_cnt += cnt

        nhentai_cnt = (await session.execute(text("SELECT COUNT(*) FROM files WHERE path LIKE '%nHentai%'"))).scalar_one()
        danbooru_cnt = (await session.execute(text("SELECT COUNT(*) FROM files WHERE path LIKE '%Danbooru%'"))).scalar_one()
        rule34_cnt = (await session.execute(text("SELECT COUNT(*) FROM files WHERE path LIKE '%Rule34%'"))).scalar_one()
        known = nhentai_cnt + danbooru_cnt + rule34_cnt
        local_cnt = total - known

        by_date = (await session.execute(
            text('SELECT DATE(created_at, \'unixepoch\') as day, COUNT(*) as cnt FROM files WHERE created_at > 0 GROUP BY day ORDER BY day')
        )).fetchall()
        by_date_list = [{'date': r[0], 'count': r[1]} for r in by_date]

        # Recent Activity: реальная дата файла — files.mtime (ФС, заполняется при
        # сканировании), а НЕ created_at (момент индексации в БД = int(time.time())).
        # width/height идут в ответ для пропорциональных превью в гриде (aspect-ratio),
        # added_at = created_at (момент индексации) — подпись «Добавлено».
        recent = (await session.execute(
            text('SELECT path, name, type, mtime, width, height, created_at FROM files '
                 'WHERE name IS NOT NULL AND mtime > 0 ORDER BY mtime DESC LIMIT 36')
        )).fetchall()
        recent_list = [{
            'id': i + 1,
            'filename': r[1] or '',
            'path': r[0] or '',
            'filetype': (r[2] or '').lstrip('.'),
            'file_mtime': _dt.datetime.fromtimestamp(r[3]).strftime('%Y-%m-%d %H:%M') if r[3] and r[3] > 0 else '',
            'width': r[4] or 0,
            'height': r[5] or 0,
            'added_at': _dt.datetime.fromtimestamp(r[6]).strftime('%Y-%m-%d %H:%M') if r[6] and r[6] > 0 else '',
        } for i, r in enumerate(recent)]

        return {
            'files_total': total,
            'comics_total': comics_total,
            'db_size': db_size_str,
            'tagged': tagged,
            'auto_tagged': auto_tagged,
            'untagged': untagged,
            'files_by_type': {
                'image': img_cnt,
                'video': video_cnt,
                'other': other_cnt,
            },
            'sources': {
                'rule34': rule34_cnt,
                'danbooru': danbooru_cnt,
                'nhentai': nhentai_cnt,
                'local': local_cnt,
            },
            'by_date': by_date_list,
            'recent_activity': recent_list,
        }
