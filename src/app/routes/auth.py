"""Auth routes: login, logout, set_password, change_username, auth_status, TOTP 2FA.

Экспорт: auth_router
"""

import asyncio
import io
import json
import time

import pyotp
import qrcode
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from qrcode.constants import ERROR_CORRECT_M
from qrcode.image.svg import SvgPathImage
from sqlalchemy import text
from werkzeug.security import check_password_hash, generate_password_hash

from .. import session_server as _session_server
from .. import state as _state
from ..auth import (USERS_ABSENT, USERS_UNKNOWN, _installer_proven, _users_state,
                    _users_state_sync, require_auth)
from ..database import get_async_session
from ..logging_setup import get_logger
from ..schemas import (AuthStatusResponse, LoginResponse, OkResult, RecoveryCodesResponse,
                       TwoFASetupResponse, TwoFAStatusResponse)
from ..services.totp_replay import CLAIM_TOTP_STEP_SQL, matched_step
from ..session_server import (SESSION_COOKIE, clear_attempt_count, invalidate_user_sessions,
                              read_attempt_count, record_attempt)
from ..state import LOGIN_FAIL_TTL, login_failures, spawn_task

log = get_logger(__name__)

auth_router = APIRouter()

# ── TOTP 2FA (Phase D) ──
RECOVERY_CODE_COUNT = 10
RECOVERY_CODE_LEN = 16
VERIFY_MAX_ATTEMPTS = 10  # NIST 800-63B
LOGIN_MAX_FAILURES = 5
#: Бюджет на IP, независимый от имени: `_throttle_key` знает и username, и IP,
#: поэтому перебор РАЗНЫХ имён с одного адреса получал свежие 5 попыток на
#: каждое имя. Это давало неограниченную работу scrypt (DoS) и не ограничивало
#: credential stuffing по чужим аккаунтам.
#:
#: 30 промахов / 900 с — шесть бюджетов одного аккаунта. Почему столько:
#: за NAT/IPv6-префиксом живёт несколько законных пользователей, и каждый
#: имеет право на свои 5 опечаток, а 30 хэшей за 15 минут — это ~0.03 хэша в
#: секунду, то есть DoS-плечо закрыто с большим запасом. Успешный вход этот
#: счётчик НЕ сбрасывает: иначе владелец одного валидного аккаунта обнулял бы
#: бюджет перед каждым перебором, а это ровно тот обход, который закрывается.
LOGIN_IP_MAX_FAILURES = 30
TOTP_MAX_FAILURES = 20
TOTP_FAIL_TTL = 900  # 15 минут, same as LOGIN_FAIL_TTL
#: kind durable-счётчика второго фактора в `sessions` (см. session_server).
TOTP_ATTEMPT_KIND = '2fa'
totp_failures: dict[str, tuple[int, float]] = {}
#: Промахи на IP по всем именам — см. LOGIN_IP_MAX_FAILURES.
ip_login_failures: dict[str, tuple[int, float]] = {}
_DUMMY_HASH = generate_password_hash('mediavault-dummy-timing-equalizer')


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else 'unknown'


def _throttle_key(username: str, ip: str) -> str:
    return f'{username}|{ip}'


def _prune_login_failures(now: float) -> None:
    expired = [k for k, (_, ts) in login_failures.items() if now - ts > LOGIN_FAIL_TTL]
    for k in expired:
        login_failures.pop(k, None)


def _record_login_failure(username: str, ip: str) -> int:
    now = time.time()
    _prune_login_failures(now)
    key = _throttle_key(username, ip)
    count, _ = login_failures.get(key, (0, now))
    count += 1
    login_failures[key] = (count, now)
    return count


def _reset_login_failures(username: str, ip: str) -> None:
    login_failures.pop(_throttle_key(username, ip), None)


def _prune_ip_login_failures(now: float) -> None:
    expired = [k for k, (_, ts) in ip_login_failures.items() if now - ts > LOGIN_FAIL_TTL]
    for k in expired:
        ip_login_failures.pop(k, None)


def _record_ip_login_failure(ip: str) -> int:
    now = time.time()
    _prune_ip_login_failures(now)
    count, _ = ip_login_failures.get(ip, (0, now))
    count += 1
    ip_login_failures[ip] = (count, now)
    return count


def _prune_totp_failures(now: float) -> None:
    expired = [k for k, (_, ts) in totp_failures.items() if now - ts > TOTP_FAIL_TTL]
    for k in expired:
        totp_failures.pop(k, None)


def _record_totp_failure(ip: str) -> int:
    now = time.time()
    _prune_totp_failures(now)
    count, _ = totp_failures.get(ip, (0, now))
    count += 1
    totp_failures[ip] = (count, now)
    return count


def _reset_totp_failures(ip: str) -> None:
    totp_failures.pop(ip, None)


def _generate_recovery_codes() -> list[str]:
    import secrets

    return [secrets.token_urlsafe(12).upper()[:RECOVERY_CODE_LEN] for _ in range(RECOVERY_CODE_COUNT)]


def _hash_recovery_codes(codes: list[str]) -> str:
    return json.dumps([generate_password_hash(c) for c in codes])


def _check_recovery_code(stored_json: str | None, code: str) -> bool:
    if not stored_json:
        return False
    try:
        hashes = json.loads(stored_json)
    except (json.JSONDecodeError, TypeError):
        return False
    return any(check_password_hash(h, code) for h in hashes)


def _remove_recovery_code(stored_json: str | None, code: str) -> str | None:
    """Удаляет использованный recovery-код из JSON-списка хэшей, возвращает новый JSON."""
    if not stored_json:
        return None
    try:
        hashes = json.loads(stored_json)
    except (json.JSONDecodeError, TypeError):
        return None
    remaining = [h for h in hashes if not check_password_hash(h, code)]
    if len(remaining) == len(hashes):
        return stored_json
    return json.dumps(remaining) if remaining else None


def _qr_svg(otpauth_url: str) -> str:
    qr = qrcode.QRCode(error_correction=ERROR_CORRECT_M)
    qr.add_data(otpauth_url)
    qr.make(fit=True)
    img = qr.make_image(image_factory=SvgPathImage)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue().decode('utf-8')


async def _complete_login(request: Request, user_id: int, username: str, role: str) -> None:
    request.session['authenticated'] = True
    request.session['user_id'] = user_id
    request.session['username'] = username
    request.session['role'] = role
    from ..services import metrics

    metrics.logins_total.labels(
        device=metrics.classify_user_agent(request.headers.get('User-Agent', '')),
        role=role,
    ).inc()

    # Vault: unlock on full auth (post-password and post-2FA both land here).
    # Best-effort background attempt — login never waits for the mount.
    _state.active_users.add(user_id)
    vm = _state.vault_manager
    if vm is not None:
        async def _auto_unlock():
            try:
                await vm.unlock()
            except Exception as e:
                log.debug('vault auto-unlock skipped', error=e)
        try:
            spawn_task('vault-auto-unlock', _auto_unlock())
        except RuntimeError:
            pass


@auth_router.get('/api/auth_status', response_model=AuthStatusResponse,
                      response_model_exclude_unset=True)
async def api_auth_status(request: Request):
    """Кто я? (без 401 — этот эндпоинт должен отвечать и анониму)

    В окне нулевых пользователей «аутентифицирован» означает НЕ «я админ»,
    а «я доказал, что ставлю этот сервер» (токен установки или прямое
    локальное соединение). Всем остальным — `authenticated: false`, и API
    для них закрыт 503 `setup_required`.
    """
    state = _users_state_sync()
    if state == USERS_UNKNOWN:
        return JSONResponse(status_code=503, content={'error': 'auth_unavailable'})
    if state == USERS_ABSENT:
        return {'authenticated': _installer_proven(request), 'password_set': False}
    authenticated = bool(request.session.get('authenticated'))
    role: str | None = None
    permissions: dict[str, object] | None = None
    if authenticated:
        user_id = request.session.get('user_id')
        if user_id is not None:
            try:
                async with get_async_session() as session:
                    row = (
                        await session.execute(
                            text('SELECT role, permissions FROM users WHERE id = :uid'),
                            {'uid': user_id},
                        )
                    ).fetchone()
                    if row:
                        role = row[0]
                        perms_raw = row[1]
                        if perms_raw:
                            try:
                                permissions = json.loads(perms_raw)
                            except (json.JSONDecodeError, TypeError):
                                permissions = None
            except Exception:
                pass
    return {
        'authenticated': authenticated,
        'password_set': True,
        'username': request.session.get('username') if authenticated else None,
        'role': role,
        'permissions': permissions,
    }


@auth_router.post('/api/login', response_model=LoginResponse,
                      response_model_exclude_unset=True)
async def api_login(request: Request):
    # Cross-site POST отсекается МИДЛВАР'ОМ (csrf.py, SAME_ORIGIN_PATHS) —
    # до разбора тела, то есть до чтения учётных данных. Здесь мы уже точно
    # знаем, что запрос свой.
    state = await _users_state()
    if state == USERS_UNKNOWN:
        return JSONResponse(status_code=503, content={'error': 'auth_unavailable'})
    if state == USERS_ABSENT:
        return JSONResponse(status_code=400, content={'error': 'no_users'})
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    username = data.get('username', '').strip().lower()
    password = data.get('password', '')
    ip = _client_ip(request)
    # D4: троттлинг — ≥5 неудач на username+IP → 429 + задержка 1с; отдельно
    # ≥30 неудач на один IP по ЛЮБЫМ именам → 429 (иначе перебор разных имён
    # с одного адреса шёл с свежим бюджетом на каждое имя).
    now = time.time()
    _prune_login_failures(now)
    _prune_ip_login_failures(now)
    count, _ = login_failures.get(_throttle_key(username, ip), (0, now))
    ip_count, _ = ip_login_failures.get(ip, (0, now))
    if count >= LOGIN_MAX_FAILURES or ip_count >= LOGIN_IP_MAX_FAILURES:
        await asyncio.sleep(1)
        return JSONResponse(status_code=429, content={'error': 'too_many_attempts'})
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text(
                        'SELECT id, username, password_hash, role, totp_secret, totp_enabled '
                        'FROM users WHERE username = :username'
                    ),
                    {'username': username},
                )
            ).fetchone()
        if row and check_password_hash(row[2], password):
            _reset_login_failures(username, ip)
            if row[5]:  # totp_enabled
                request.session['pending_2fa_user_id'] = row[0]
                return {'ok': True, 'twofa': True}
            await _complete_login(request, row[0], row[1], row[3])
            return {'ok': True}
        elif not row:
            check_password_hash(_DUMMY_HASH, password)
    except Exception:
        pass
    _record_login_failure(username, ip)
    _record_ip_login_failure(ip)
    return JSONResponse(status_code=401, content={'error': 'wrong_credentials'})


@auth_router.post('/api/logout', response_model=OkResult)
async def api_logout(request: Request):
    """Выход. Успех означает: строка сессии УДАЛЕНА, токен мёртв.

    Раньше маршрут чистил словарь и возвращал `{'ok': True}`, а строку
    удалял middleware уже ПОСЛЕ ответа: при отказе БД cookie оставалась
    живой, а клиент получал «вышли» и ни о чём не подозревал. Теперь
    удаление авторитетно и happens здесь; при отказе — 500 `logout_failed`,
    cookie гасится в любом случае, но «токен мёртв» мы больше не обещаем.
    """
    user_id = request.session.get('user_id')
    row_id = getattr(request.session, 'row_id', None)
    request.session.clear()
    if row_id:
        try:
            await _session_server.delete_session_row(row_id)
        except Exception as exc:
            log.error(
                'logout: session row was NOT deleted — the token is still alive',
                exc=exc,
                user_id=user_id,
            )
            resp = JSONResponse(status_code=500, content={'error': 'logout_failed'})
            # Cookie гасится в любом случае: клиент не должен остаться с
            # cookie, за которой стоит живая сессия.
            resp.delete_cookie(SESSION_COOKIE, path='/')
            return resp
    if user_id is not None:
        _state.active_users.discard(user_id)
        if not _state.active_users:
            vm = _state.vault_manager
            if vm is not None:
                async def _auto_lock():
                    try:
                        await vm.lock()
                    except Exception:
                        pass
                try:
                    spawn_task('vault-auto-lock', _auto_lock())
                except RuntimeError:
                    pass
    return {'ok': True}


@auth_router.post('/api/set_password', response_model=OkResult)
async def api_set_password(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    password = data.get('password', '')
    # Пол — 8, как у /setup (routes/misc.py) и админского сброса (routes/admin.py):
    # самопользовательский путь был единственным, где проходило «1234».
    if len(password) < 8:
        return JSONResponse(status_code=400, content={'error': 'password_too_short'})
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT password_hash FROM users WHERE id = :id'),
                {'id': request.session['user_id']},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if not check_password_hash(row[0], data.get('current_password', '')):
            return JSONResponse(status_code=403, content={'error': 'wrong_password'})
        await session.execute(
            text('UPDATE users SET password_hash = :password_hash WHERE id = :id'),
            {
                'password_hash': generate_password_hash(password),
                'id': request.session['user_id'],
            },
        )
        await session.commit()
    # Смена пароля обязана погасить ЧУЖИЕ сессии: украденная cookie иначе живёт
    # до конца TTL (сутки) и переживает ровно ту меру, которую принимают при
    # утечке.
    await invalidate_user_sessions(
        request.session['user_id'], keep_row_id=request.session.row_id
    )
    # …и ОБОЗНАЧИТЬ СВОЮ. Раньше текущая строка переживала смену пароля с ТЕМ
    # ЖЕ токеном: скопированная cookie продолжала работать до конца TTL —
    # ровно тот случай, ради которого пароль и меняют. Теперь своя сессия
    # получает НОВЫЙ токен (новая cookie в ответе), а старая строка удаляется
    # middleware'ом при сохранении ответа, то есть ДО того, как клиент
    # увидит 200. Старая cookie после этого мертва.
    request.session.rotate()
    return {'ok': True}


@auth_router.post('/api/account/change_username', response_model=OkResult)
async def api_account_change_username(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    username = data.get('username', '').strip()
    password = data.get('password', '')
    if not username:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT password_hash FROM users WHERE id = :id'),
                {'id': request.session['user_id']},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if not check_password_hash(row[0], password):
            return JSONResponse(status_code=403, content={'error': 'wrong_password'})
        # F-16: UNIQUE-проверка ДО UPDATE — дубликат имени → 409 (account confusion).
        # Сравнение в Python (.lower()) совпадает с семантикой api_login, который
        # приводит username к нижнему регистру; SQLite LOWER() не покрывает Unicode.
        taken = (
            await session.execute(
                text('SELECT username FROM users WHERE id != :id'),
                {'id': request.session['user_id']},
            )
        ).fetchall()
        if any(row[0].lower() == username.lower() for row in taken):
            return JSONResponse(status_code=409, content={'error': 'username_taken'})
        await session.execute(
            text('UPDATE users SET username = :username WHERE id = :id'),
            {'username': username, 'id': request.session['user_id']},
        )
        await session.commit()
    # Имя не участвует в гейте: require_auth/require_admin читают `authenticated`
    # и `role` из снимка сессии, а `username` только отдаётся наружу. Поэтому
    # переименование чужие сессии не отзывает (это не смена авторитета) — своя
    # строка обновляется здесь же.
    request.session['username'] = username
    return {'ok': True}


# ── TOTP 2FA endpoints (Phase D, D2) ──


@auth_router.get('/api/auth/2fa/status', response_model=TwoFAStatusResponse)
async def api_2fa_status(request: Request, user: dict = Depends(require_auth)):
    user_id = request.session['user_id']
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT totp_enabled FROM users WHERE id = :id'),
                {'id': user_id},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        return {'enabled': bool(row[0])}


@auth_router.post('/api/auth/2fa/setup', response_model=TwoFASetupResponse)
async def api_2fa_setup(request: Request, user: dict = Depends(require_auth)):
    """Create (or re-read) the pending TOTP secret — a WRITER, hence POST.

    It used to be a GET, and it writes: the first call generates a secret and
    ``UPDATE users SET totp_secret = ...``. A cross-site top-level navigation
    (``<a>``/``<img>``) rides the session cookie on GET, so any page could
    rotate a user's 2FA secret and lock them out of their own codes. Method
    changed only: path, auth dependency and response body are unchanged.
    """
    user_id = request.session['user_id']
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT totp_secret, totp_enabled FROM users WHERE id = :id'),
                {'id': user_id},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        secret = row[0]
        if row[1]:
            return JSONResponse(status_code=400, content={'error': 'already_enabled'})
        if not secret:
            secret = pyotp.random_base32()
            await session.execute(
                text('UPDATE users SET totp_secret = :secret WHERE id = :id'),
                {'secret': secret, 'id': user_id},
            )
            await session.commit()
    username = request.session.get('username', '')
    otpauth_url = pyotp.totp.TOTP(secret).provisioning_uri(name=username, issuer_name='MediaVault')
    return {
        'secret': secret,
        'otpauth_url': otpauth_url,
        'qr_svg': _qr_svg(otpauth_url),
    }


@auth_router.post('/api/auth/2fa/enable', response_model=RecoveryCodesResponse)
async def api_2fa_enable(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    code = data.get('code', '')
    user_id = request.session['user_id']
    now = time.time()
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT totp_secret, totp_enabled FROM users WHERE id = :id'),
                {'id': user_id},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if row[1]:
            return JSONResponse(status_code=400, content={'error': 'already_enabled'})
        secret = row[0]
        if not secret:
            return JSONResponse(status_code=400, content={'error': 'setup_required'})
        # Replay guard тот же, что у входа: код обязан принадлежать шагу,
        # который этот пользователь ещё не тратил. Раньше здесь стоял
        # `pyotp.verify()` (без учёта шага) и `totp_last_step = NULL`, то есть
        # код, которым только что ПОДТВЕРДИЛИ регистрацию, принимался на
        # входе — второй фактор не был вторым фактором.
        step = matched_step(pyotp.TOTP(secret), code, now=now)
        claimed = False
        if step is not None:
            result = await session.execute(
                text(CLAIM_TOTP_STEP_SQL), {'step': step, 'id': user_id}
            )
            claimed = result.rowcount == 1
        if not claimed:
            log.warning(
                'totp_code_rejected',
                user_id=user_id,
                reason='replay' if step is not None else 'no_step_match',
                step=step,
                context='2fa_enable',
            )
            return JSONResponse(status_code=401, content={'error': 'invalid_code'})
        codes = _generate_recovery_codes()
        # `totp_last_step` НЕ обнуляется: занятый шаг должен пережить
        # регистрацию, иначе код регистрации снова станет годным для входа.
        await session.execute(
            text(
                'UPDATE users SET totp_enabled = 1, recovery_codes = :codes '
                'WHERE id = :id'
            ),
            {'codes': _hash_recovery_codes(codes), 'id': user_id},
        )
        await session.commit()
    # Новая регистрация 2FA начинает с чистого бюджета: иначе остаток от
    # прежнего секрета (или от чужого подбора) блокировал бы свежие коды.
    await clear_attempt_count(TOTP_ATTEMPT_KIND, user_id)
    # Включение второго фактора — смена режима аккаунта: ЧУЖИЕ сессии гаснут
    # (украденная cookie не должна пережить включение 2FA). Текущая сессия
    # ОСТАЁТСЯ живой: она только что доказала и пароль, и код.
    await invalidate_user_sessions(user_id, keep_row_id=request.session.row_id)
    return {'ok': True, 'recovery_codes': codes}


@auth_router.post('/api/auth/2fa/verify', response_model=OkResult)
async def api_2fa_verify(request: Request):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    code = data.get('code', '')
    user_id = request.session.get('pending_2fa_user_id')
    if user_id is None:
        return JSONResponse(status_code=401, content={'error': 'no_pending_login'})
    ip = _client_ip(request)
    now = time.time()
    _prune_totp_failures(now)
    totp_count, _ = totp_failures.get(ip, (0, now))
    if totp_count >= TOTP_MAX_FAILURES:
        await asyncio.sleep(1)
        return JSONResponse(status_code=429, content={'error': 'too_many_attempts'})
    # Бюджет попыток — durable и на АККАУНТ (служебная строка в `sessions`,
    # kind=TOTP_ATTEMPT_KIND), а не на pending-сессию. Раньше счётчик лежал в
    # `data` незавершённой сессии, поэтому перезапуск челленджа (новый логин
    # паролем) выдавал свежие 10 попыток: знающий пароль перебирал код
    # бесконечно. Сбрасывает бюджет только явный clear_attempt_count ниже —
    # то есть успешный второй фактор, — и истечение окна.
    attempts = await read_attempt_count(TOTP_ATTEMPT_KIND, user_id)
    if attempts >= VERIFY_MAX_ATTEMPTS:
        request.session.pop('pending_2fa_user_id', None)
        return JSONResponse(status_code=429, content={'error': 'too_many_attempts'})
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT id, username, role, totp_secret, totp_enabled FROM users WHERE id = :id'),
                {'id': user_id},
            )
        ).fetchone()
        if not row or not row[4]:
            request.session.pop('pending_2fa_user_id', None)
            return JSONResponse(status_code=401, content={'error': 'invalid_state'})
        # Replay guard: `valid_window=1` keeps pyotp's tolerance, but the code
        # must belong to a step this user has never spent. `matched_step`
        # reports WHICH step matched so it can be persisted; `now` above is
        # threaded in so verification and bookkeeping share one instant.
        step = matched_step(pyotp.TOTP(row[3]), code, now=now)
        claimed = False
        if step is not None:
            result = await session.execute(
                text(CLAIM_TOTP_STEP_SQL), {'step': step, 'id': user_id}
            )
            claimed = result.rowcount == 1
            if claimed:
                await session.commit()
        if not claimed:
            # Generic 401 either way — "already used" and "wrong" are
            # indistinguishable to the client; only the log tells them apart.
            # The code itself never reaches the log.
            log.warning(
                'totp_code_rejected',
                user_id=user_id,
                reason='replay' if step is not None else 'no_step_match',
                step=step,
                ip=ip,
            )
    if not claimed:
        # Запись бюджета — ПОСЛЕ выхода из блока выше: отклонённый replay
        # оставляет в нём незакоммиченный UPDATE users, и второй writer на
        # другой строке ждал бы его блокировку до busy_timeout.
        await record_attempt(TOTP_ATTEMPT_KIND, user_id, window_seconds=TOTP_FAIL_TTL)
        _record_totp_failure(ip)
        return JSONResponse(status_code=401, content={'error': 'invalid_code'})
    _reset_totp_failures(ip)
    # Успешный второй фактор — единственный явный сброс бюджета аккаунта.
    await clear_attempt_count(TOTP_ATTEMPT_KIND, user_id)
    request.session.pop('pending_2fa_user_id', None)
    await _complete_login(request, row[0], row[1], row[2])
    return {'ok': True}


@auth_router.post('/api/auth/2fa/recovery', response_model=OkResult)
async def api_2fa_recovery(request: Request):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    recovery_code = data.get('recovery_code', '').strip().upper()
    user_id = request.session.get('pending_2fa_user_id')
    if user_id is None:
        return JSONResponse(status_code=401, content={'error': 'no_pending_login'})
    attempts = await read_attempt_count(TOTP_ATTEMPT_KIND, user_id)
    if attempts >= VERIFY_MAX_ATTEMPTS:
        request.session.pop('pending_2fa_user_id', None)
        return JSONResponse(status_code=429, content={'error': 'too_many_attempts'})
    invalid = False
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT id, username, role, recovery_codes FROM users WHERE id = :id'),
                {'id': user_id},
            )
        ).fetchone()
        if not row:
            request.session.pop('pending_2fa_user_id', None)
            return JSONResponse(status_code=401, content={'error': 'invalid_state'})
        if not _check_recovery_code(row[3], recovery_code):
            invalid = True
        else:
            new_codes = _remove_recovery_code(row[3], recovery_code)
            await session.execute(
                text('UPDATE users SET recovery_codes = :codes WHERE id = :id'),
                {'codes': new_codes, 'id': user_id},
            )
            await session.commit()
    if invalid:
        await record_attempt(TOTP_ATTEMPT_KIND, user_id, window_seconds=TOTP_FAIL_TTL)
        return JSONResponse(status_code=401, content={'error': 'invalid_code'})
    # Recovery-код — тот же второй фактор: успех сбрасывает общий бюджет.
    await clear_attempt_count(TOTP_ATTEMPT_KIND, user_id)
    request.session.pop('pending_2fa_user_id', None)
    await _complete_login(request, row[0], row[1], row[2])
    return {'ok': True}


@auth_router.post('/api/auth/2fa/disable', response_model=OkResult)
async def api_2fa_disable(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    code = data.get('code', '')
    user_id = request.session['user_id']
    ip = _client_ip(request)
    # Бюджет попыток — на СЕССИЮ: эндпоинт уже требует аутентификации, поэтому
    # счётчик живёт не дольше права его предъявить. Прочный per-account
    # счётчик заведён только для ВХОДА (`TOTP_ATTEMPT_KIND`); здесь он
    # намеренно не заводится, чтобы не появляться вторым механизмом рядом.
    attempts = request.session.get('disable_2fa_attempts', 0)
    if attempts >= VERIFY_MAX_ATTEMPTS:
        return JSONResponse(status_code=429, content={'error': 'too_many_attempts'})
    now = time.time()
    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT totp_secret, totp_enabled, recovery_codes FROM users WHERE id = :id'),
                {'id': user_id},
            )
        ).fetchone()
        if not row:
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if not row[1]:
            return JSONResponse(status_code=400, content={'error': 'not_enabled'})
        # Replay guard тот же, что у входа: код обязан принадлежать шагу, которого
        # этот пользователь ещё не тратил. Раньше `verify()` без `matched_step`
        # принимал код, которым только что вошли, — то есть отключить 2FA мог
        # тот, кто подсмотрел уже использованный код. Recovery-код шага не
        # занимает, и оба пути покрывает ОДИН счётчик попыток выше, так что
        # recovery не становится дешёвым обходом.
        step = matched_step(pyotp.TOTP(row[0]), code, now=now) if row[0] else None
        claimed = False
        if step is not None:
            result = await session.execute(
                text(CLAIM_TOTP_STEP_SQL), {'step': step, 'id': user_id}
            )
            claimed = result.rowcount == 1
        valid_recovery = not claimed and _check_recovery_code(row[2], code.strip().upper())
        if not claimed and not valid_recovery:
            # Тот же неотличимый 401, что и у входа: «уже использован» и
            # «неверен» клиент различить не должен. Сам код в лог не попадает.
            log.warning(
                'totp_code_rejected',
                user_id=user_id,
                reason='replay' if step is not None else 'no_step_match',
                step=step,
                ip=ip,
                context='2fa_disable',
            )
            request.session['disable_2fa_attempts'] = attempts + 1
            return JSONResponse(status_code=401, content={'error': 'invalid_code'})
        await session.execute(
            text(
                'UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL, '
                'totp_last_step = NULL WHERE id = :id'
            ),
            {'id': user_id},
        )
        await session.commit()
    request.session.pop('disable_2fa_attempts', None)
    # Отключение 2FA — смена режима аккаунта: бюджет входа больше не про что.
    await clear_attempt_count(TOTP_ATTEMPT_KIND, user_id)
    return {'ok': True}
