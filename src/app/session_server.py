"""Серверные сессии: непрозрачный токен в cookie, состояние в таблице `sessions`.

Экспорт: ServerSession, ServerSessionMiddleware,
         SESSION_COOKIE, SESSION_TTL_SECONDS, row_id_for,
         invalidate_user_sessions

Зачем. До этой правки состояние сессии целиком ехало в подписанной cookie
(`starlette.middleware.sessions.SessionMiddleware`): клиент видел
`{"authenticated": true, "role": "god"}` и мог прочитать любое поле (HMAC давал
целостность, но не конфиденциальность), а отозвать сессию можно было только
сменой ключа подписи — то есть разлогинив всех сразу. Теперь в cookie лежит
только случайный токен (`secrets.token_urlsafe(32)`, 43 символа), а сам словарь
хранится в строке `sessions`; отзыв — `DELETE` одной строки.

Совместимость. Роуты не менялись ни на строку: `ServerSession` — это `dict`,
поэтому `request.session.get(...)`, `request.session['x'] = y`, `.pop(...)` и
`.clear()` работают ровно как прежде, а `render_template()` по-прежнему отдаёт
его в шаблоны как `session`. Middleware кладёт объект в `scope['session']` —
ровно тот ключ, который читает `HTTPConnection.session`.

Сохранение. Мутации помечают объект «грязным»; на ответе middleware либо
вставляет/обновляет строку, либо (если словарь опустел) удаляет её и гасит
cookie. `last_seen`/`expires_at` скользят за последней активностью, но запись
`last_seen` троттлится: обновлять её на каждой отдаче миниатюры — это лишний
`UPDATE`+`commit` в SQLite на каждый запрос картинки, а точность «последней
активности» до минуты для этой установки ничего не решает.

Отказ БД. Любая ошибка чтения/записи логируется, сессия становится пустой
(аноним), запись больше не повторяется в этом запросе. Приложение обязано
стартовать и отвечать даже с недоступной БД — это тот же контракт, что у
`auth._has_users` (деградация до «пользователей нет»).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import text
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import HTTPConnection
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .database import get_async_session
from .logging_setup import get_logger

log = get_logger(__name__)

#: Имя cookie не менялось — иначе разом отвалились бы и живые клиенты, и тесты.
SESSION_COOKIE = 'session'

#: Совпадает с прежним `max_age=86400` у SessionMiddleware (сутки).
SESSION_TTL_SECONDS = 86400

#: Троттлинг записи `last_seen`: чаще раза в минуту не пишем.
_LAST_SEEN_TOUCH_SECONDS = 60

_INSERT_SQL = """
INSERT INTO sessions (id, user_id, data, created_at, last_seen, expires_at, ip_hash, ua_hash)
VALUES (:id, :user_id, :data, :now, :now, :expires_at, :ip_hash, :ua_hash)
"""

_UPDATE_SQL = """
UPDATE sessions
   SET user_id = :user_id,
       data = :data,
       last_seen = :now,
       expires_at = :expires_at
 WHERE id = :id
"""

_TOUCH_SQL = """
UPDATE sessions
   SET last_seen = :now,
       expires_at = :expires_at
 WHERE id = :id
"""


# ── Время и токены ─────────────────────────────────────────


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    """ISO-8601 UTC с секундной точностью — так строка сортируется лексикографически."""
    return dt.astimezone(timezone.utc).isoformat(timespec='seconds')


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def row_id_for(token: str) -> str:
    """`sessions.id` = SHA-256 (hex) от значения cookie — не сам токен."""
    return hashlib.sha256(str(token).encode('utf-8')).hexdigest()


def _fingerprint(pepper: str, value: str) -> str | None:
    """HMAC-SHA256 с ключом из session.key: без него IPv4 перебирается за секунды."""
    if not value:
        return None
    return hmac.new(pepper.encode('utf-8'), value.encode('utf-8'), hashlib.sha256).hexdigest()


def _fingerprints(scope: Scope, pepper: str) -> tuple[str | None, str | None]:
    client = scope.get('client') or None
    ip = str(client[0]) if client else ''
    ua = Headers(scope=scope).get('user-agent', '')
    return _fingerprint(pepper, ip), _fingerprint(pepper, ua)


def _dump(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, sort_keys=True)


# ── dict-совместимое состояние сессии ──────────────────────


class ServerSession(dict):
    """Словарь сессии + приватное состояние синхронизации с таблицей `sessions`.

    Публичная поверхность — обычный `dict`, поэтому код роутов не меняется.
    Всё, что относится к хранению (`row_id`, `token`, `dirty`), лежит в атрибутах
    и в JSON не попадает: `data` — это только ключи самого словаря.
    """

    def __init__(
        self,
        data: dict[str, Any] | None = None,
        *,
        token: str | None = None,
        row_id: str | None = None,
        loaded_user_id: int | None = None,
        loaded_authenticated: bool = False,
        last_seen: str | None = None,
    ) -> None:
        super().__init__(data or {})
        self.token = token
        self.row_id = row_id
        self.loaded_user_id = loaded_user_id
        self.loaded_authenticated = loaded_authenticated
        self.last_seen = last_seen
        self.dirty = False
        self.db_ok = True
        #: cookie со сроком в прошлом / строкой, которой уже нет — погасить на ответе
        self.expired_cookie = False
        self._rotate_requested = False

    # ── мутации помечают сессию грязной ──

    def __setitem__(self, key: str, value: Any) -> None:
        super().__setitem__(key, value)
        self.dirty = True

    def __delitem__(self, key: str) -> None:
        super().__delitem__(key)
        self.dirty = True

    def pop(self, key: str, *default: Any) -> Any:
        if key in self:
            self.dirty = True
        return super().pop(key, *default)

    def popitem(self) -> tuple[str, Any]:
        self.dirty = True
        return super().popitem()

    def setdefault(self, key: str, default: Any = None) -> Any:
        if key not in self:
            self.dirty = True
        return super().setdefault(key, default)

    def update(self, *args: Any, **kwargs: Any) -> None:
        if args or kwargs:
            self.dirty = True
        super().update(*args, **kwargs)

    def clear(self) -> None:
        # clear() — это logout: старый идентификатор больше не должен работать,
        # даже если следом в этом же запросе положено новое состояние.
        self.dirty = True
        self._rotate_requested = True
        super().clear()

    # ── управление идентификатором ──

    def rotate(self) -> None:
        """Потребовать новый идентификатор (защита от фиксации сессии)."""
        self._rotate_requested = True

    def rotation_requested(self) -> bool:
        """Нужен ли новый токен: явный запрос или переход в аутентифицированное состояние.

        Переход ловит и обычный логин (pending → authenticated), и завершение 2FA:
        у pending-сессии `user_id` в строке NULL, у аутентифицированной — id
        пользователя, поэтому смена `user_id` видна без единой правки в роутах.
        """
        if self._rotate_requested:
            return True
        if self.row_id is None:
            return False
        if not self.get('authenticated'):
            return False
        return (
            not self.loaded_authenticated
            or self.get('user_id') != self.loaded_user_id
        )

    def adopt(self, token: str, row_id: str) -> None:
        """Запомнить только что выпущенный идентификатор (row_id = хэш токена)."""
        self.token = token
        self.row_id = row_id
        self.mark_clean()

    def forget(self) -> None:
        """Строки в БД больше нет."""
        self.token = None
        self.row_id = None
        self.loaded_user_id = None
        self.loaded_authenticated = False
        self.dirty = False

    def mark_clean(self) -> None:
        """Зафиксировать текущее состояние как сохранённое."""
        self.loaded_user_id = self.get('user_id')
        self.loaded_authenticated = bool(self.get('authenticated'))
        self.dirty = False
        self._rotate_requested = False
        self._rotate_requested = False


# ── Работа с таблицей ──────────────────────────────────────


async def _load_row(row_id: str) -> Any:
    async with get_async_session() as session:
        return (
            await session.execute(
                text('SELECT data, user_id, last_seen, expires_at FROM sessions WHERE id = :id'),
                {'id': row_id},
            )
        ).fetchone()


async def _delete_row(row_id: str) -> None:
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM sessions WHERE id = :id'), {'id': row_id})
        await session.commit()


async def invalidate_user_sessions(user_id: int, *, keep_row_id: str | None = None) -> int:
    """Удалить серверные сессии пользователя; вернуть число удалённых строк.

    Авторитет (`role` и `user_id`) — это снимок в `data` строки `sessions`,
    сделанный при логине; `require_admin` читает его из сессии, а не из БД.
    Поэтому смена роли/пароля/2FA или удаление аккаунта обязана стирать строки
    цели: иначе старый снимок живёт до истечения TTL (сутки) и сохраняет
    прежние права. `user_id` здесь — настоящая колонка `sessions.user_id`
    (копия `data['user_id']`), поэтому pending-2FA строки (`user_id IS NULL`)
    не затрагиваются, и это правильно.

    `keep_row_id` — строка, которая должна выжить (id = SHA-256 от cookie).
    Нужен самопользовательской смене пароля: чужие сессии гаснут, а вкладка,
    из которой пароль только что сменили, остаётся залогиненной. Админские
    вызовы параметр не передают, то есть их семантика не изменилась —
    «стереть всё».
    """
    if keep_row_id is None:
        sql = 'DELETE FROM sessions WHERE user_id = :uid'
        params: dict[str, Any] = {'uid': user_id}
    else:
        sql = 'DELETE FROM sessions WHERE user_id = :uid AND id != :keep'
        params = {'uid': user_id, 'keep': keep_row_id}
    async with get_async_session() as session:
        result = await session.execute(text(sql), params)
        deleted = result.rowcount if result.rowcount and result.rowcount > 0 else 0
        await session.commit()
    log.info('user sessions invalidated', user_id=user_id, deleted=deleted, kept=bool(keep_row_id))
    return deleted


async def _insert_row(
    row_id: str,
    data: dict,
    scope: Scope,
    now: datetime,
    *,
    pepper: str,
    ttl_seconds: int,
) -> None:
    ip_hash, ua_hash = _fingerprints(scope, pepper)
    async with get_async_session() as session:
        # Уборка протухших строк — здесь, потому что выпуск новой сессии и так
        # пишет в таблицу; отдельного фонового таска для этого не нужно.
        await session.execute(
            text('DELETE FROM sessions WHERE expires_at < :now'), {'now': _iso(now)}
        )
        await session.execute(
            text(_INSERT_SQL),
            {
                'id': row_id,
                'user_id': data.get('user_id'),
                'data': _dump(data),
                'now': _iso(now),
                'expires_at': _iso(now + timedelta(seconds=ttl_seconds)),
                'ip_hash': ip_hash,
                'ua_hash': ua_hash,
            },
        )
        await session.commit()


async def _update_row(row_id: str, data: dict, now: datetime, ttl_seconds: int) -> None:
    async with get_async_session() as session:
        await session.execute(
            text(_UPDATE_SQL),
            {
                'id': row_id,
                'user_id': data.get('user_id'),
                'data': _dump(data),
                'now': _iso(now),
                'expires_at': _iso(now + timedelta(seconds=ttl_seconds)),
            },
        )
        await session.commit()


async def _touch_row(row_id: str, now: datetime, ttl_seconds: int) -> None:
    async with get_async_session() as session:
        await session.execute(
            text(_TOUCH_SQL),
            {
                'id': row_id,
                'now': _iso(now),
                'expires_at': _iso(now + timedelta(seconds=ttl_seconds)),
            },
        )
        await session.commit()


# ── ASGI middleware ────────────────────────────────────────


class ServerSessionMiddleware:
    """Подменить клиентскую cookie серверной строкой, сохранив API `request.session`.

    Регистрируется там же, где раньше стоял `SessionMiddleware` (последним
    `add_middleware` в `create_app`), то есть самым внешним: `auth_redirect`
    и все роуты видят уже загруженный словарь.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        secret_key: str,
        session_cookie: str = SESSION_COOKIE,
        max_age: int = SESSION_TTL_SECONDS,
        path: str = '/',
        same_site: str = 'lax',
        https_only: bool = False,
    ) -> None:
        self.app = app
        self.secret_key = str(secret_key)
        self.session_cookie = session_cookie
        self.max_age = int(max_age)
        self.path = path
        self.same_site = same_site
        self.https_only = bool(https_only)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] not in ('http', 'websocket'):
            await self.app(scope, receive, send)
            return

        session = await self._load(scope)
        scope['session'] = session

        async def send_wrapper(message: Message) -> None:
            if message['type'] == 'http.response.start':
                cookie = await self._persist(session, scope)
                if cookie is not None:
                    MutableHeaders(scope=message).append('set-cookie', cookie)
            elif message['type'] == 'websocket.close':
                await self._persist(session, scope)
            await send(message)

        await self.app(scope, receive, send_wrapper)

    # ── загрузка ──

    async def _load(self, scope: Scope) -> ServerSession:
        token = HTTPConnection(scope).cookies.get(self.session_cookie)
        if not token:
            return ServerSession()

        row_id = row_id_for(token)
        try:
            row = await _load_row(row_id)
        except Exception as exc:
            log.error('server session load failed (treated as anonymous)', exc=exc)
            session = ServerSession()
            session.db_ok = False
            return session

        if row is None:
            # Токен неизвестен (старая подписанная cookie, отозванная сессия).
            # Пустая сессия: погасим cookie, если роут что-нибудь запишет.
            return ServerSession()

        expires_at = _parse_iso(row[3])
        if expires_at is None or expires_at <= _utcnow():
            try:
                await _delete_row(row_id)
            except Exception as exc:
                log.warning('server session expired-row cleanup failed', exc=exc)
            session = ServerSession()
            session.expired_cookie = True
            return session

        try:
            data = json.loads(row[0] or '{}')
        except (TypeError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}

        return ServerSession(
            data,
            token=token,
            row_id=row_id,
            loaded_user_id=row[1],
            loaded_authenticated=bool(data.get('authenticated')),
            last_seen=row[2],
        )

    # ── сохранение ──

    async def _persist(self, session: ServerSession, scope: Scope) -> str | None:
        """Синхронизировать словарь с БД; вернуть значение `Set-Cookie` или None."""
        if not session.db_ok:
            return None

        now = _utcnow()
        try:
            if not session:
                if session.row_id:
                    await _delete_row(session.row_id)
                    session.forget()
                    return self._cookie_delete()
                if session.expired_cookie:
                    session.expired_cookie = False
                    return self._cookie_delete()
                return None

            if session.row_id is None or session.rotation_requested():
                if session.row_id:
                    await _delete_row(session.row_id)
                token = secrets.token_urlsafe(32)
                row_id = row_id_for(token)
                await _insert_row(
                    row_id,
                    dict(session),
                    scope,
                    now,
                    pepper=self.secret_key,
                    ttl_seconds=self.max_age,
                )
                session.adopt(token, row_id)
                return self._cookie_set(token)

            if session.dirty:
                await _update_row(session.row_id, dict(session), now, self.max_age)
                session.mark_clean()
                session.last_seen = _iso(now)
                return None

            last = _parse_iso(session.last_seen)
            if last is None or (now - last).total_seconds() >= _LAST_SEEN_TOUCH_SECONDS:
                await _touch_row(session.row_id, now, self.max_age)
                session.last_seen = _iso(now)
            return None
        except Exception as exc:
            session.db_ok = False
            log.error('server session persist failed (session not saved)', exc=exc)
            return None

    # ── cookie ──

    def _cookie_set(self, token: str) -> str:
        parts = [
            f'{self.session_cookie}={token}',
            f'Path={self.path}',
            f'Max-Age={self.max_age}',
            'HttpOnly',
            f'SameSite={self.same_site.capitalize()}',
        ]
        if self.https_only:
            parts.append('Secure')
        return '; '.join(parts)

    def _cookie_delete(self) -> str:
        parts = [
            f'{self.session_cookie}=',
            f'Path={self.path}',
            'Max-Age=0',
            'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
            'HttpOnly',
            f'SameSite={self.same_site.capitalize()}',
        ]
        if self.https_only:
            parts.append('Secure')
        return '; '.join(parts)
