"""CSRF-защита для всех мутирующих `/api/`-запросов — подписанный double-submit.

Экспорт: CSRF_COOKIE, CSRF_HEADER, CsrfMiddleware, issue_token, token_is_valid

## Почему double-submit, а не токен в строке `sessions`

Рассматривались два механизма:

(a) double-submit — случайный токен в НЕ-HttpOnly cookie `csrf`, клиент
    зеркалит его в заголовок `X-CSRF-Token`, сервер сравнивает cookie с
    заголовком;
(b) синхронизирующий токен, привязанный к серверной сессии: значение живёт в
    `sessions.data`, доставляется странице и сравнивается с заголовком.

Выбран (a). Причины:

* **Доставка.** Токен (b) надо провести в каждый из ШЕСТИ бандлов (плюс
  legacу на vanilla JS, плюс IIFE лайтбокса) — либо `GET /api/csrf` с
  асинхронным bootstrap перед первым POST, либо `data-`/`<meta>` в каждой
  странице. Любая из веток добавляет «второй запрос перед первой записью» и
  точку отказа на ровном месте. Cookie `csrf` доступна синхронно
  (`document.cookie`) в любом контексте, включая IIFE.
* **Схема и миграции.** (b) требует новой колонки/ключа в `sessions` и, значит,
  ревизии Alembic на HEAD — а три сьюта жёстко пинят текущий head. (a) не
  трогает схему вообще.
* **Совместимость с уже вошедшими.** (a) самовосстанавливается: cookie
  выпускается на любом ответе, где её нет, поэтому вкладка, открытая до
  выката, получает её на первой же перезагрузке (или на 403+retry, см. ниже).
* **Слабость классического double-submit** — любой XSS читает cookie — здесь
  не адресуется механизмом (b) постольку поскольку: XSS в этом приложении
  может просто позвать `/api/...` из того же документа. Вместо этого закрыта
  ДРУГАЯ слабость: токен ПОДПИСАН HMAC-SHA256 ключом `session.key`, поэтому
  подсунуть жертве свою пару «cookie+заголовок» через соседний поддомен или
  fixation-cookie нельзя — значение, которое не выпустил этот сервер, не
  пройдёт `token_is_valid()`.

Механизм ровно один: `csrf`-cookie + `X-CSRF-Token`. Никакого второго.

## Что проверяется

Правил два.

1. **Токен.** Метод в `POST/PUT/PATCH/DELETE` И путь начинается с `/api/`.
   Порядок проверок: подпись cookie → наличие заголовка → побайтовое равенство
   cookie и заголовка. Подпись первой, чтобы подделанная cookie не могла
   «совпасть» с присланным заголовком.
2. **Same-origin evidence.** Метод мутирующий И путь в `BOOTSTRAP_PATHS`
   (вне `/api/`) или в `SAME_ORIGIN_PATHS` (`/api/login`). Токена там быть
   не может (см. комментарий к константе), поэтому решение принимается по
   тому, что браузер сообщает о самом запросе: `Sec-Fetch-Site` / `Origin`.

`GET`/`HEAD` не трогаются никогда — на них висят `/api/media`, `/api/cdn`,
`/api/thumbnail`, SSE `/api/realtime/*`, которые обязаны работать без заголовка,
и страница `/setup`.

## Исключения

Список ровно тот, что ниже, и он закрыт: совпадение по ПОЛНОМУ пути, никаких
префиксов (иначе `/api/auth/2fa/` разом открыл бы ещё и `disable`).

* `/api/login` — сессии ещё нет; страницу, которая доставила бы токен,
  пользователь мог и не открывать (например, API-клиент). С 2026-11-29
  exemption неполный: токен по-прежнему неприменим, но решение принимается
  по same-origin evidence (`SAME_ORIGIN_PATHS`), иначе чужая страница могла
  бы отправить POST с логином и паролем жертвы (login CSRF).
* `/api/auth/2fa/verify` — второй фактор ТОЙ ЖЕ процедуры входа: сессия ещё
  `pending`, `authenticated` не выставлен.
* `/api/auth/2fa/recovery` — recovery-код как альтернатива второму фактору,
  тот же `pending`-стейт.

Остальное не требует исключений by construction:

* `/login` живёт ВНЕ `/api/`, а проверка токена смотрит только на `/api/` —
  страница логина не задета.
* `POST /setup` тоже вне `/api/`, но он мутирующий и создаёт первый god-аккаунт,
  поэтому у него ЕСТЬ собственное правило — `BOOTSTRAP_PATHS` ниже. Токен
  там неприменим, а `Origin`/`Sec-Fetch-Site` применимы: страница setup
  отдаётся до появления какой-либо сессии, и cookie-токен некому зеркалить.
* Статика (`/static/*`, `/thumbs/*`, `/favicon.ico`) — тоже вне `/api/`.
* `/api/logout`, `/api/theme`, `/api/effects` и прочие мутации под токеном,
  как и всё остальное: cookie выпускается на загрузке страницы, так что
  «выключить тему» без токена нельзя, а с ним — можно.

## Ответ при отказе

403 и ровно `{'error': 'csrf_failed'}`. Значение токена не попадает ни в
ответ, ни в лог — в лог уходят только метод, путь, причина и `user_id`.

## Просроченный/отсутствующий токен — не приговор

Cookie перевыпускается на ЛЮБОМ http-ответе, где её нет в запросе, в том числе
на самом 403. Поэтому клиент, открытый до выката, получает: 403 → cookie уже
стоит в браузере → один автоматический повтор (его делает
`templates/shared/csrf.html`) → 200. Ручной повтор пользователем тоже
работает. Это и есть решение «не ломать тех, кто залогинился раньше»:
не блокировать приложение, а перевыпустить токен и отклонить один запрос.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from urllib.parse import urlsplit

from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .logging_setup import get_logger

log = get_logger(__name__)

#: НЕ-HttpOnly НАМЕРЕННО: значение обязан прочитать JS, чтобы положить его в
#: заголовок. Секрета в нём нет — это анти-CSRF nonce, а не учётные данные.
CSRF_COOKIE = 'csrf'

#: Заголовок, который зеркалит cookie. Заголовок нельзя поставить cross-origin
#: формой/картинкой — на этом и держится вся защита.
CSRF_HEADER = 'x-csrf-token'

#: Семь дней: переживает перезапуск сервера и не требует синхронизации с TTL
#: сессии (сутки). Просроченный токен перевыпускается автоматически.
CSRF_MAX_AGE = 604800

#: Только эти методы мутируют состояние.
MUTATING_METHODS = frozenset({'POST', 'PUT', 'PATCH', 'DELETE'})

#: Проверка токена применяется только к API: HTML-страницы, статика и /setup не в счёт.
API_PREFIX = '/api/'

#: Мутирующие пути ВНЕ `/api/`, которые выдают власть с нуля. Они охраняются
#: НЕ токеном (страница отдаётся до существования какой-либо сессии, значит
#: cookie `csrf` ещё некому зеркалить в заголовок), а same-origin evidence:
#: `Sec-Fetch-Site` и `Origin` браузер ставит на любой запрос сам, и подделать
#: их со сторонней страницы нельзя. Без этого правила `POST /setup` принимал
#: бы тело от чужой формы и создавал первого god-аккаунта в пользу атакующего
#: (`request.json()` не смотрит на Content-Type, так что text/plain-форма
#: проходит). Список — точные пути, без префиксов.
BOOTSTRAP_PATHS: frozenset[str] = frozenset({'/setup'})

#: `Sec-Fetch-Site`, при которых инициатор — сам документ этого origin
#: (`none` — прямой ввод адреса/закладка) либо не браузер.
_SAME_ORIGIN_FETCH_SITES = frozenset({'same-origin', 'none'})

#: `Sec-Fetch-Site: cross-site` — прямое указание браузера, что инициатор
#: ЧУЖОЙ. Это решающее доказательство: никакой `Origin` его не перебивает.
_CROSS_SITE_FETCH_SITE = 'cross-site'

#: Полные пути-исключения и причина для каждой записи. Никаких префиксов.
EXEMPT_PATHS: dict[str, str] = {
    '/api/login': 'no session exists yet — nothing could have delivered a token',
    '/api/auth/2fa/verify': 'second factor of the same login flow (session is still pending)',
    '/api/auth/2fa/recovery': 'recovery-code alternative to the second factor (same pending state)',
}

#: Пути под `/api/`, для которых токена быть не может (сессии ещё нет), но
#: решение принимается по same-origin evidence — тем же приёмом, что и для
#: bootstrap-путей. Сейчас это один путь: вход.
#:
#: Почему вход нельзя оставить совсем открытым: `/api/login` — CSRF-exempt,
#: и значит ЧУЖАЯ страница может отправить POST с логином и паролем жертвы
#: (session substitution / login CSRF): жертва оказывается залогинена в
#: аккаунт, который выбрал атакующий. Токен здесь неприменим (страница
#: входа могла и не грузиться), но `Origin` / `Sec-Fetch-Site` браузер ставит
#: сам, а без них запрос не от браузера вовсе (curl, скрипт, тест-клиент).
SAME_ORIGIN_PATHS: frozenset[str] = frozenset({'/api/login'})

_MAX_TOKEN_LEN = 200


# ── Токен: <nonce>.<hmac> ──────────────────────────────────


def _sign(secret: str, nonce: str) -> str:
    """HMAC-SHA256 ключом `session.key` — тем же, что пиперит ip_hash в сессиях."""
    return hmac.new(secret.encode('utf-8'), nonce.encode('utf-8'), hashlib.sha256).hexdigest()


def issue_token(secret: str) -> str:
    """Выпустить новый токен: 32 случайных байта + подпись сервера."""
    nonce = secrets.token_urlsafe(32)
    return f'{nonce}.{_sign(secret, nonce)}'


def token_is_valid(secret: str, value: str | None) -> bool:
    """Подпись наша и формат цел? Сравнение — constant-time."""
    if not value or len(value) > _MAX_TOKEN_LEN:
        return False
    nonce, sep, signature = str(value).rpartition('.')
    if not sep or not nonce or not signature:
        return False
    # Сравниваем БАЙТЫ: `compare_digest` на str падает с TypeError на любом
    # не-ASCII символе, а cookie/заголовок приходят в latin-1 и контролируются
    # клиентом — 500 вместо 403 недопустим.
    return hmac.compare_digest(
        _sign(secret, nonce).encode('latin-1', 'replace'),
        signature.encode('latin-1', 'replace'),
    )


# ── Same-origin evidence для bootstrap-путей ───────────────


def _has_same_origin_evidence(scope: Scope) -> bool:
    """Инициатор запроса — не сторонняя страница?

    Три приёма по убыванию силы:

    * `Sec-Fetch-Site: same-origin | none` — браузер сам сообщает, что запрос
      пошёл из документа этого же origin (или набран в адресной строке);
      подделать это со страницы нельзя, заголовок ставит браузер.
    * `Sec-Fetch-Site: cross-site` — РЕШАЮЩЕЕ доказательство чужого
      инициатора. Раньше этот случай молча переходил к проверке `Origin`, и
      подделанный `Origin` мог её «перебить»; браузер же ставит `cross-site`
      именно тогда, когда документ чужой, и никакой `Origin` это не отменяет.
    * `Origin` есть и совпадает с origin запроса — тот же вывод без
      Sec-Fetch-Site (старые браузеры шлют только `Origin`).
    * Нет ни `Origin`, ни `Sec-Fetch-Site` — это не браузер: curl, setup-скрипт,
      тестовый клиент. Браузер на мутирующий запрос шлёт хотя бы одно из двух,
      поэтому «оба пусты» означает не-browser инициатора, а ему CSRF-угроза
      (чужой документ) не применима.
    """
    headers = Headers(scope=scope)
    fetch_site = headers.get('sec-fetch-site')
    origin = headers.get('origin')

    if fetch_site in _SAME_ORIGIN_FETCH_SITES:
        return True
    if fetch_site == _CROSS_SITE_FETCH_SITE:
        # Чужой документ — точка.
        return False
    if origin:
        # Сравниваем ХОСТ, а не всю строку origin: за TLS-терминирующим прокси
        # `scope['scheme']` — http, а браузер честно пришлёт `https://host`, и
        # сравнение scheme отвергло бы законную настройку. Подделать `Origin`
        # со сторонней страницы нельзя (его ставит браузер), а совпадение хоста
        # означает, что документ был отдан этим же сервером.
        parsed = urlsplit(origin.rstrip('/').lower())
        host = (headers.get('host') or '').lower()
        return bool(host) and parsed.netloc == host
    return fetch_site is None



# ── ASGI middleware ────────────────────────────────────────


class CsrfMiddleware:
    """Отклонить мутирующий `/api/`-запрос без валидной пары cookie+заголовок.

    Ставится ВНУТРИ `ServerSessionMiddleware` (регистрируется раньше него:
    `add_middleware` делает `insert(0, ...)`, поэтому последний
    зарегистрированный оказывается самым внешним), то есть `scope['session']`
    к моменту проверки уже загружен. Обратная сторона того же порядка — отказ
    случается РАНЬШЕ `RequestContextMiddleware` и middleware метрик, поэтому
    в общем логе нет строки `http.request`, а в Prometheus нет счётчика для
    этого 403: отказ виден отдельной строкой `csrf rejected request` ниже.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        secret_key: str,
        cookie: str = CSRF_COOKIE,
        header: str = CSRF_HEADER,
        max_age: int = CSRF_MAX_AGE,
        path: str = '/',
        same_site: str = 'lax',
        https_only: bool = False,
    ) -> None:
        self.app = app
        self.secret_key = str(secret_key)
        self.cookie = cookie
        self.header = header.lower()
        self.max_age = int(max_age)
        self.path = path
        self.same_site = same_site
        self.https_only = bool(https_only)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return

        request = HTTPConnection(scope)
        cookie_value = request.cookies.get(self.cookie)

        # Токен выпускается один раз на запрос и на всех путях: и когда запрос
        # пропущен, и когда он отклонён (тогда клиент повторит его — см.
        # docstring модуля).
        fresh_token = issue_token(self.secret_key) if not cookie_value else None

        async def send_wrapper(message: Message) -> None:
            if message['type'] == 'http.response.start' and fresh_token is not None:
                MutableHeaders(scope=message).append('set-cookie', self._cookie_set(fresh_token))
            await send(message)

        method = str(scope.get('method') or 'GET').upper()
        path = str(scope.get('path') or '')

        if method not in MUTATING_METHODS:
            await self.app(scope, receive, send_wrapper)
            return

        # Bootstrap-путь вне `/api/`: токена нет by construction, решает
        # same-origin evidence (см. `BOOTSTRAP_PATHS` и `_has_same_origin_evidence`).
        #
        # Тот же приём для `/api/login`: сессии ещё нет, токен доставить
        # некому, но оставить вход совсем открытым — значит разрешить
        # кросс-сайтовый POST с чужими учётными данными (login CSRF).
        if path in BOOTSTRAP_PATHS or path in SAME_ORIGIN_PATHS:
            if not _has_same_origin_evidence(scope):
                await self._reject(scope, send_wrapper, 'cross_origin')
                return
            await self.app(scope, receive, send_wrapper)
            return

        if not path.startswith(API_PREFIX) or path in EXEMPT_PATHS:
            await self.app(scope, receive, send_wrapper)
            return

        if not cookie_value:
            await self._reject(scope, send_wrapper, 'missing_cookie')
            return

        if not token_is_valid(self.secret_key, cookie_value):
            await self._reject(scope, send_wrapper, 'invalid_cookie')
            return

        provided = Headers(scope=scope).get(self.header)
        if not provided:
            await self._reject(scope, send_wrapper, 'missing_header')
            return

        # Сравниваем побайтово: подписанная cookie + тот же байт-в-байт
        # заголовок. Заголовок мог поставить только скрипт с этого origin.
        # (bytes, а не str: `compare_digest` на str падает на не-ASCII, а
        # значение заголовка контролирует клиент.)
        if not hmac.compare_digest(
            str(cookie_value).encode('latin-1', 'replace'),
            str(provided).encode('latin-1', 'replace'),
        ):
            await self._reject(scope, send_wrapper, 'mismatch')
            return

        await self.app(scope, receive, send_wrapper)

    async def _reject(self, scope: Scope, send: Send, reason: str) -> None:
        """403 `{'error': 'csrf_failed'}`. Значения токенов в лог НЕ идут."""
        session = scope.get('session') or {}
        log.warning(
            'csrf rejected request',
            method=scope.get('method'),
            path=scope.get('path'),
            reason=reason,
            user_id=session.get('user_id') if hasattr(session, 'get') else None,
        )
        response = JSONResponse(status_code=403, content={'error': 'csrf_failed'})
        await response(scope, _empty_receive, send)

    def _cookie_set(self, token: str) -> str:
        parts = [
            f'{self.cookie}={token}',
            f'Path={self.path}',
            f'Max-Age={self.max_age}',
            # Никакого HttpOnly — иначе JS не прочитает значение.
            f'SameSite={self.same_site.capitalize()}',
        ]
        if self.https_only:
            parts.append('Secure')
        return '; '.join(parts)


async def _empty_receive() -> Message:  # pragma: no cover - JSONResponse не читает тело
    return {'type': 'http.request', 'body': b'', 'more_body': False}
