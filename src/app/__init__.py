"""FastAPI app factory: create_app().

Экспорт: create_app
"""

import asyncio
import json
import os
import traceback
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from starlette.templating import Jinja2Templates

from .config import (
    _basedir,
    _ensure_db_dir,
    ensure_session_secret,
    load_settings,
    save_settings,
)
from .helpers import LOG, _set_log_level  # noqa: F401  — re-export
from .logging_setup import get_logger
from .i18n import LOCALE, _t, get_lang, inject_i18n  # noqa: F401  — re-export
from .static_cache import (
    STATIC_MOUNT_EXTENSIONS,
    CacheControlledStatic,
    prelogin_assets,
    static_allowed_unauthenticated,
)

# ── CSP ───────────────────────────────────────────────────────────────────
# The policy text is owned by `app/csp.py` (it carries the hashes for the
# constant inline <script> blocks) and has landed; the fallback below is inert
# and exists only so a checkout that is missing that module still boots
# instead of dying at import. Do not grow it — edit app/csp.py.
# TODO(pass 1): drop the fallback once app/csp.py is in every checkout.
try:
    from .csp import CSP_POLICY
except ImportError:  # pragma: no cover - replaced by app/csp.py
    CSP_POLICY = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline'; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' https: data: blob:; "
        "media-src 'self' https: blob:; "
        "font-src 'self' data:; "
        "connect-src 'self' https:; "
        "worker-src 'self' blob:; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'none'"
    )


log = get_logger(__name__)

__all__ = [
    'create_app',
    'render_template',
]

# Jinja2Templates instance (shared across all routes)
_templates_dir = os.path.join(_basedir, 'templates')
_templates = Jinja2Templates(directory=_templates_dir)


# ── Custom render_template helper ──────────────────────────


def render_template(request: Request, template_name: str, **context) -> HTMLResponse:
    """Render a Jinja2 template with i18n + media vars injected.

    Replaces Flask's render_template + context_processor pipeline.
    """
    # Inject i18n
    i18n_ctx = inject_i18n(request)
    context.setdefault('_', i18n_ctx['_'])
    context.setdefault('lang', i18n_ctx['lang'])

    # Inject media vars (media_dir_exists, media_dir_empty)
    try:
        s = context.get('s') or getattr(request.app.state, 'settings', {})
    except Exception:
        s = {}
    md = s.get('media_dir', '') if isinstance(s, dict) else ''
    media_dir_exists = bool(md) and os.path.isdir(md)
    media_dir_empty = media_dir_exists and _is_dir_empty(md)
    context.setdefault('media_dir_exists', media_dir_exists)
    context.setdefault('media_dir_empty', media_dir_empty)

    # Inject session for template access (session.role, session.username, etc.)
    context.setdefault('session', request.session)

    # LOCALE_JSON is commonly needed
    context.setdefault('LOCALE_JSON', json.dumps(LOCALE, ensure_ascii=False))

    # Inject request object for template access
    context.setdefault('request', request)

    template = _templates.TemplateResponse(
        name=template_name,
        request=request,
        context=context,
    )
    return template


# ── Helpers ────────────────────────────────────────────────


def _is_dir_empty(path: str) -> bool:
    """Quick check if directory has no files at all (max depth=2)."""
    try:
        for entry in os.scandir(path):
            if entry.is_file(follow_symlinks=False) and not entry.name.startswith('.'):
                return False
            if entry.is_dir(follow_symlinks=False) and not entry.name.startswith('.'):
                for sub in os.scandir(entry.path):
                    if sub.is_file(follow_symlinks=False) and not sub.name.startswith('.'):
                        return False
        return True
    except Exception:
        return True


def _load_default_settings() -> dict:
    """Загружает настройки из файла, или возвращает defaults."""
    return load_settings()


# ── App Factory ────────────────────────────────────────────


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Стартовый hook: `alembic upgrade head` перед первым запросом.

    Гарантирует актуальную схему БД на каждом старте приложения
    (один раз, не на каждый запрос).

    Почему asyncio.to_thread: lifespan исполняется внутри уже запущенного
    event loop, а src/alembic/env.py (run_migrations_online) вызывает
    asyncio.run() — внутри loop это бросило бы RuntimeError. В worker-потоке
    asyncio.run() легален, поэтому env.py остаётся без изменений.
    """
    # Директория БД должна существовать; сам файл + таблицы создаёт baseline
    _ensure_db_dir()

    # Автоматический бэкап БД: одна копия в день, храним последние 7.
    # Сбой бэкапа не должен ронять старт приложения.
    from .services.backup import create_db_backup

    try:
        await asyncio.to_thread(create_db_backup)
    except Exception as e:
        log.error('create_db_backup failed at startup', error=e)

    from alembic import command
    from alembic.config import Config

    # alembic.ini лежит в src/ (рядом с create_app() в src/app/)
    cfg = Config(str(Path(__file__).parent.parent / 'alembic.ini'))

    # file_config читается лениво и кешируется — принудительно загружаем ini,
    # чтобы после обнуления config_file_name остались доступны опции (script_location).
    cfg.get_main_option('script_location')
    # env.py вызывает fileConfig(disable_existing_loggers=True), который ставит
    # disabled=True ВСЕМ существующим логгерам приложения и вешает свой handler
    # на root — логирование умерло бы на всё время процесса. Обнуляем
    # config_file_name: env.py проверяет `is not None` и пропускает fileConfig().
    cfg.config_file_name = None

    try:
        await asyncio.to_thread(command.upgrade, cfg, 'head')
        migrated = True
    except Exception as e:
        migrated = False
        migration_error = (e, traceback.format_exc())

    if migrated:
        # log.info виден с --debug, как и остальные info-логи приложения
        log.info('DB schema ready (alembic upgrade head)')
    else:
        # Ошибка миграции не должна ронять старт приложения
        e, tb = migration_error
        log.error('Database migration failed', error=e)
        log.error('Database migration failed: traceback', traceback=tb)

    # Best-effort seeding of base tag categories ('meta' group). The Alembic
    # baseline seeds nothing and the runtime seeders (_ensure_categories /
    # _ensure_r34_categories) early-return until the first tagfetch ran, so a
    # fresh DB showed no 'meta' group on the Categories page. Failure must
    # never block startup (same contract as backup/migration above).
    from .database import _ensure_common_meta, get_async_session

    try:
        async with get_async_session() as session:
            await _ensure_common_meta(session)
            await session.commit()
    except Exception as e:
        log.error('startup tag-category seeding failed', error=e)

    # Снапшот-таск метрик: пишет metrics_history по интервалу с retention.
    # Lazy import + guard внутри цикла — сбой снапшота не влияет на старт.
    from . import state as _app_state
    from .tasks.metrics_snapshot import metrics_snapshot_loop

    _app_state.spawn_task('metrics-snapshot', metrics_snapshot_loop())

    # Уборка корзины (retention 30 дней). Планировщика в приложении нет —
    # единственная периодическая работа это metrics_snapshot_loop — поэтому
    # purge_expired запускается ОДИН раз за старт, оппортунистически.
    # Функция тотальна: свои отказы логирует и возвращает 0.
    from .services.trash import purge_expired

    _app_state.spawn_task('trash-purge', purge_expired())

    # ── Пайплайн библиотеки (владелец, 2026-11-14) ──────────────────────────
    # Одна точка вместо двух `maybe_autostart`: матрица «что можно автоматом»
    # живёт в `tasks/pipeline.startup`, и она же отвечает на вопрос «первый ли
    # это запуск». Первый запуск — скан + импорт комиксов; поздний — ДОзапуск
    # незаконченной SFW/art-real классификации; tagfetch и модельные теги НЕ
    # запускаются тут никогда (только кнопкой). Модель не грузится в lifespan:
    # `spawn_task` отдаёт корутину в цикл, сервер начинает отвечать сразу.
    # Отказ (битая БД, нет extra, нет media_dir) не должен мешать старту.
    try:
        from .tasks import pipeline as _pipeline

        _pipeline_decision = await _pipeline.startup()
        log.info(
            'pipeline: startup',
            first_launch=_pipeline_decision.get('first_launch'),
            auto=_pipeline_decision.get('auto'),
            scheduled=','.join(_pipeline_decision.get('scheduled') or []) or '-',
            skipped=','.join(_pipeline_decision.get('skipped') or []) or '-',
        )
    except Exception as e:
        log.warning('pipeline: startup check failed', error=e)

    yield  # ── shutdown below ──

    if _app_state.vault_manager is not None:
        try:
            await _app_state.vault_manager.teardown()
        except Exception as e:
            log.error('vault teardown failed', error=e)

    from .database import async_engine

    bg = list(_app_state._bg_tasks)
    for t in bg:
        t.cancel()
    if bg:
        log.info('shutting down background task(s)', count=len(bg))
        try:
            await asyncio.wait_for(
                asyncio.gather(*bg, return_exceptions=True),
                timeout=5,
            )
        except asyncio.TimeoutError:
            log.error('shutdown timed out after 5 s — task(s) still running', count=len(bg))

    await async_engine.dispose()
    log.info('async engine disposed')


def create_app(settings: dict | None = None) -> FastAPI:
    """Создаёт и конфигурирует FastAPI-приложение MediaVault.

    Args:
        settings: dict с настройками (опционально, для тестов).

    Returns:
        Настроенное FastAPI-приложение.
    """
    app = FastAPI(
        title='MediaVault',
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    # ── Auth redirect middleware ──
    @app.middleware("http")
    async def auth_redirect_middleware(request: Request, call_next):
        path = request.url.path
        from .auth import _has_users

        if path.startswith('/static/'):
            # Static mounts are Starlette sub-apps: no FastAPI dependency ever
            # runs for them, so this is the only place the gate can live. The
            # session is already populated (ServerSessionMiddleware is outer).
            # With users present, only the boot allow-list is anonymous and
            # everything else answers 404 — 403 would confirm the file exists.
            if (await _has_users()
                    and not request.session.get('authenticated')
                    and not static_allowed_unauthenticated(path)):
                from starlette.responses import Response
                return Response(status_code=404)
            return await call_next(request)

        if (path.startswith('/api/')
            or path == '/favicon.ico'
            or path == '/metrics'
            or path.startswith('/thumbs/')):
            return await call_next(request)

        from .auth import _has_users
        if not await _has_users():
            # Первый запуск (D5): пользователей нет → доступен ТОЛЬКО /setup.
            # /login тоже уводим на setup — логиниться нечем (api/login вернёт no_users).
            # /setup должен проходить насквозь, иначе зациклится сам на себя.
            if path == '/setup' or path.startswith('/setup/'):
                return await call_next(request)
            from fastapi.responses import RedirectResponse
            return RedirectResponse('/setup', status_code=303)

        if path == '/login':
            return await call_next(request)

        if not request.session.get('authenticated'):
            from fastapi.responses import RedirectResponse
            return RedirectResponse('/login', status_code=303)

        return await call_next(request)

    # ── Security headers middleware (F-11) ──
    # Pure ASGI so the headers land on EVERY response (HTML pages, /api/ JSON,
    # static files, redirects, 404s, exception handlers, streaming/Range media
    # and SSE) regardless of route/handler.
    #
    # The CSP itself is `app/csp.py`'s CSP_POLICY, imported above. It must
    # allow `img-src`/`media-src https:`: shared/cdnProxy.ts forwards any host
    # that is not on the local allow-list, so the gallery and lightbox load
    # remote images and video. Tightening that breaks the app, not an attack.
    #
    # Permissions-Policy — camera/microphone/geolocation are used nowhere
    # (no getUserMedia / mediaDevices / navigator.geolocation in static/,
    # templates/ or src/), so denying them costs nothing.
    # Cross-Origin-Opener-Policy — no window.opener consumer and no
    # postMessage in the tree; every popup is either same-origin
    # (/api/export_db) or an external page that never scripts back.
    _SECURITY_HEADERS = {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': CSP_POLICY,
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Cross-Origin-Opener-Policy': 'same-origin',
    }

    class _SecurityHeadersMiddleware:
        def __init__(self, app):
            self.app = app

        async def __call__(self, scope, receive, send):
            if scope['type'] != 'http':
                return await self.app(scope, receive, send)

            async def send_wrapper(message):
                if message['type'] == 'http.response.start':
                    headers = message.get('headers', [])
                    existing = {k.lower() for k, _ in headers}
                    extra = [
                        (k.encode('latin-1'), v.encode('latin-1'))
                        for k, v in _SECURITY_HEADERS.items()
                        if k.lower() not in existing
                    ]
                    message['headers'] = [*headers, *extra]
                await send(message)

            await self.app(scope, receive, send_wrapper)

    # H3: registered LAST (see the session middleware block below) so it is
    # the OUTERMOST user middleware — `add_middleware` does `insert(0, ...)`.
    # Registered here instead, it sat inside CsrfMiddleware and ServerSession,
    # so a CSRF 403 and any error raised by an outer middleware shipped with
    # no security headers at all.

    # ── HTTP метрики (Prometheus): middleware считает requests/duration/errors ──
    from .routes.metrics import register_metrics_middleware
    register_metrics_middleware(app)

    # ── Request context + одна строка http.request (P1) ──
    from .middleware_request import RequestContextMiddleware
    app.add_middleware(RequestContextMiddleware)

    # ── Settings ──
    if settings:
        app.state.settings = settings
    else:
        app.state.settings = _load_default_settings()

    # ── Session key ──
    # Persisted across restarts in its OWN 0600 file
    # (~/.config/MediaVault/session.key), never in settings.json: settings are
    # served to the /settings page and backed up with the config, and this secret
    # must not travel with them. With server-side sessions it no longer signs a
    # cookie (the cookie is an opaque token); it peppers the ip_hash/ua_hash
    # columns so a DB dump cannot be brute-forced back to client addresses.
    # ensure_session_secret() also migrates a legacy `secret_key` out of settings.json.
    session_secret = ensure_session_secret()

    s = app.state.settings or {}

    from . import state as _app_state
    _app_state.settings = app.state.settings

    # ── structlog без хендлеров ──
    # Хендлеры ставит run.py (dictConfig), но конфигурацию процессоров обязан
    # включить и воркер: без неё get_logger отдаёт structlog-принтер в stdout,
    # который обходит redact_secrets. Идемпотентно, хендлеров не трогает.
    from .logging_setup import configure_structlog
    configure_structlog()

    # ── Log level (worker-visible) ──
    # Granian workers import `app:create_app` and never execute run.py
    # `__main__`, so a level set only there (incl. `--debug`) never reaches
    # them and the `mediavault` logger stays at NOTSET → effective WARNING.
    # Resolve it here from settings so every process logs identically.
    # Precedence: explicit settings `log_level` wins in workers; CLI
    # `--debug` affects the main process only unless settings say `debug`.
    _set_log_level(s.get('log_level', 'info'))

    # ── Credential store (Secret Service) ──
    # Реальная инициализация keyring при старте (Phase E): если пользователь
    # выбрал KeyringStore в админке, поднимаем хранилище и мигрируем старые
    # плоские ключи. Неудачный init НЕ сбрасывает credential_backend — при
    # следующем старте (с разблокированным wallet) миграция повторится.
    import credential_store  # pattern misc.py:24
    if s.get('credential_backend') == 'KeyringStore':
        ks = credential_store.init_credential_store()
        if ks:
            _before = json.dumps(s, sort_keys=True, default=str)
            s = credential_store.migrate_old_keys(ks, s)
            _app_state.settings = s
            app.state.settings = s              # reassign BOTH
            if json.dumps(s, sort_keys=True, default=str) != _before:
                save_settings(s)
            _app_state.credential_store = ks
    from .services.vault_manager import VaultManager
    import os as _os
    _ks = _app_state.credential_store
    _app_state.vault_manager = VaultManager(
        lambda: _app_state.settings,
        lambda: (_ks.get('vault_password') if _ks is not None else None)
        or _os.environ.get('VAULT_PASSWORD') or None,
    )

    # ── Session middleware ──
    # F-9: Secure cookie default True on public deployments (explicit setting wins).
    # Cookie carries ONLY an opaque token; the dict the routes read lives in the
    # `sessions` table (see src/app/session_server.py). Same cookie name, same
    # flags, same max_age as the old signed-cookie SessionMiddleware, so no route
    # and no template changes.
    _https_only = s.get('session_https_only')
    if _https_only is None:
        _https_only = s.get('deployment') == 'public'

    # ── CSRF (signed double-submit) ──
    # Registered BEFORE ServerSessionMiddleware, and registration order is
    # inverted (`add_middleware` does `insert(0, ...)`: the last registered is
    # the outermost), so this middleware sits INSIDE the session one and sees
    # `scope['session']` already populated. It never touches the session row —
    # the token is a signed non-HttpOnly `csrf` cookie mirrored into
    # `X-CSRF-Token`; see src/app/csrf.py for the design note.
    from .csrf import CsrfMiddleware

    app.add_middleware(
        CsrfMiddleware,
        secret_key=session_secret,
        https_only=bool(_https_only),
    )

    from .session_server import SESSION_TTL_SECONDS, ServerSessionMiddleware

    app.add_middleware(
        ServerSessionMiddleware,
        secret_key=session_secret,
        session_cookie='session',
        max_age=SESSION_TTL_SECONDS,
        same_site='lax',
        https_only=bool(_https_only),
    )

    # H3: security headers go on LAST so this is the outermost wrapper
    # (`add_middleware` is `insert(0, ...)`). Anything a middleware below it
    # rejects — notably the CSRF 403 — still carries the header set.
    # The one response class this cannot reach is a bare 500: ServerErrorMiddleware
    # sits outside every user middleware, so `general_exception_handler` stamps
    # the headers itself.
    app.add_middleware(_SecurityHeadersMiddleware)

    # ── Exception handlers ──
    from starlette.exceptions import HTTPException as StarletteHTTPException

    @app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(request: Request, exc: StarletteHTTPException):
        if request.url.path.startswith('/api/'):
            return JSONResponse(
                status_code=exc.status_code,
                content={'error': exc.detail if isinstance(exc.detail, str) else str(exc.detail)},
            )
        # For page routes, try to render error template
        template_name = f'{exc.status_code}.html'
        try:
            return render_template(request, template_name), exc.status_code
        except Exception:
            return HTMLResponse(
                content=f'<h1>{exc.status_code}</h1><p>{exc.detail}</p>',
                status_code=exc.status_code,
            )

    @app.exception_handler(Exception)
    async def general_exception_handler(request: Request, exc: Exception):

        # F-19: never leak str(exc) to /api/ clients — log the traceback instead.
        log.error(
            'Unhandled exception in',
            path=request.url.path,
            exc=exc,
            format_exc=traceback.format_exc(),
        )
        if request.url.path.startswith('/api/'):
            response = JSONResponse(
                status_code=500,
                content={'error': 'internal_error'},
            )
        else:
            response = HTMLResponse(
                content='<h1>500</h1><p>Internal Server Error</p>',
                status_code=500,
            )
        # H3: ServerErrorMiddleware is outside every user middleware, so this
        # handler is the ONLY chance to stamp headers on a bare 500.
        for name, value in _SECURITY_HEADERS.items():
            response.headers.setdefault(name, value)
        return response

    # ── Static files ──
    # Prime the anonymous dist/ allow-list once here so a checkout that has never
    # run `bun run build` reports its narrow fallback once at startup instead of
    # re-reading — and re-warning — on every request. This is a PRIMER, not the
    # cache's lifetime: `prelogin_assets()` re-stats the manifest (mtime_ns +
    # size, at most once per TTL) and re-reads it when a rebuild moved it, so
    # `bun run build` no longer needs a restart. Do not "optimise" that back into
    # a once-per-process read — the symptom is a BLANK /login (every portal chunk
    # 404s, no server error).
    prelogin_assets()
    # Allow-list mount (audit fix): serve ONLY subdirs with runtime references
    # (templates → /static/{dist,favicon}). NOT served: /static/vue
    # (TS/Vue source — build once into dist/) and /static/lib (vendored
    # three.module.js — dead, no runtime consumers).
    # `static/legacy` went in pass 2; `static/css` + `static/fonts` on 2026-11-15
    # with `templates/base.html`, their only reader.
    # CacheControlledStatic: content-hashed chunk -> immutable, everything
    # else -> no-cache, so a deploy is visible on the next load.
    static_dir = os.path.join(_basedir, 'static')
    for sub in ('dist', 'favicon'):
        sub_dir = os.path.join(static_dir, sub)
        if os.path.isdir(sub_dir):
            app.mount(
                f'/static/{sub}',
                CacheControlledStatic(
                    directory=sub_dir,
                    allowed_extensions=STATIC_MOUNT_EXTENSIONS.get(sub),
                ),
                name=f'static_{sub}',
            )

    # ── Thumbs mount ──
    media_dir = app.state.settings.get('media_dir', '')
    if media_dir and os.path.isdir(media_dir):
        thumbs_dir = os.path.join(media_dir, 'thumbs')
        if os.path.isdir(thumbs_dir):
            @app.get('/thumbs/{filename:path}')
            async def serve_thumb(filename: str, request: Request):
                from starlette.exceptions import HTTPException as StarletteHTTPException
                from starlette.responses import FileResponse
                # Containment FIRST: traversal must be indistinguishable from 404
                resolved = os.path.realpath(os.path.join(thumbs_dir, filename))
                if not resolved.startswith(os.path.realpath(thumbs_dir) + os.sep):
                    raise StarletteHTTPException(404)
                # Auth SECOND: only after containment passes. The users state is
                # TRI-state: a database failure is `unknown`, and unknown must
                # never look like "no users" (the boolean `_has_users()` did, and
                # that opened these bytes anonymously). `absent` is the one
                # intentional anonymous case; `present` still needs a session.
                from .auth import USERS_PRESENT, USERS_UNKNOWN, _users_state
                state = await _users_state()
                if state == USERS_UNKNOWN:
                    from fastapi.responses import JSONResponse
                    return JSONResponse(status_code=503, content={'error': 'auth_unavailable'})
                if state == USERS_PRESENT and not request.session.get('authenticated'):
                    raise StarletteHTTPException(401)
                # Both checks passed — serve or 404
                if os.path.exists(resolved):
                    return FileResponse(resolved)
                raise StarletteHTTPException(404)

    # ── Include routers (inside factory to avoid circular imports) ──
    from .routes.admin import admin_router
    from .routes.admin_vue import admin_vue_router
    from .routes.auth import auth_router
    from .routes.comics import comics_router
    from .routes.content_search import content_search_router
    from .routes.db_mgmt import db_mgmt_router
    from .routes.dedup import dedup_router
    from .routes.media import media_router
    from .routes.metrics import metrics_router
    from .routes.misc import misc_router
    from .routes.new_download import new_download_router
    from .routes.new_feeds import new_feeds_router
    from .routes.new_search import new_search_router
    from .routes.pages import pages_router
    from .routes.realtime import realtime_router
    from .routes.samples import samples_router
    from .routes.tagfetch import tagfetch_router
    from .routes.tagfetch_comics import tagfetch_comics_router
    from .routes.tags import tags_router
    from .routes.trash import trash_router
    from .routes.upload import upload_router

    app.include_router(auth_router)
    app.include_router(admin_router)
    app.include_router(misc_router)
    app.include_router(media_router)
    app.include_router(pages_router)
    app.include_router(tags_router)
    app.include_router(tagfetch_router)
    app.include_router(tagfetch_comics_router)
    app.include_router(content_search_router)
    app.include_router(new_search_router)
    app.include_router(new_feeds_router)
    app.include_router(new_download_router)
    app.include_router(db_mgmt_router)
    app.include_router(dedup_router)
    app.include_router(samples_router)
    app.include_router(comics_router)
    app.include_router(admin_vue_router)
    app.include_router(metrics_router)
    app.include_router(realtime_router, prefix='/api')
    app.include_router(trash_router)
    app.include_router(upload_router)
    from .routes.vault import vault_router
    app.include_router(vault_router)

    return app
