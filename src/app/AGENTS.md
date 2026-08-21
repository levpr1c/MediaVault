# AGENTS.md — src/app (FastAPI-бэкенд)

## OVERVIEW
Пакет FastAPI-приложения: `create_app()`-фабрика, 15 роутеров, ORM-модели, auth, БД, i18n, плагины. Вход — src/run.py → `app:create_app` (Granian).

## STRUCTURE
```
src/app/
├── __init__.py   # create_app(settings=None) ~363 LOC + lifespan
├── auth.py       # Depends require_auth/require_admin + sync _auth_required/_admin_required
├── database.py   # sync get_db() DEPRECATED + async engine/session + _DBGate + теговая категоризация
├── models.py     # 11 ORM-моделей (SQLAlchemy 2.x Mapped)
├── config.py     # пути, ext-сеты, _DEFAULT_SETTINGS, _safe_media_path()
├── helpers.py    # ANSI-логирование log_debug/info/warning/error (+цвета)
├── i18n.py       # LOCALE 340 ключей × EN/RU (симметрично), _t(), inject_i18n()
├── state.py      # mutable singletons + spawn_task()
├── plugins.py    # мостик init_plugins(app)
├── routes/       # 15 роутеров → AGENTS.md там
├── services/     # бизнес-логика → AGENTS.md там
└── tasks/        # фоновые задачи → AGENTS.md там
```

## KEY MODULES
- **__init__.py:** порядок сборки: FastAPI (docs/redoc/openapi = None) → auth_redirect_middleware (allowlist /api/, /static/, /favicon.ico, /metrics, /thumbs/; open-access gate: нет юзеров → 303 на /setup) → metrics middleware → app.state.config/settings (+ secret_key ПИШЕТСЯ в settings.json) → SessionMiddleware → exception handlers (JSON для /api/, {code}.html для страниц) → mounts (/static StaticFiles; /thumbs — РОУТ с containment+auth, не mount!) → init_plugins → 15 include_router ВНУТРИ фабрики. Lifespan: _ensure_db_dir → backup (нефатально) → alembic upgrade head в to_thread (**падение миграции НЕВАЖНО**) → spawn_task('metrics-snapshot').
- **models.py:** File, FileTag, TagCategory, TagCategoryMember, AutoScan, ScanResult, ThumbnailCache, Comic, ComicPage, User, TagAlias. Схема = Alembic ONLY (3 ревизии).
- **database.py:** async primary (`get_async_session()`, WAL через event listener); sync `get_db()` — deprecated re-export для плагинов. `_DBGate` — кастомный readers-writer замок (DB-import ждёт читателей). Здесь же бизнес-логика категоризации (_ensure_categories, _categorize_r34_tag) и обслуживания записей (_relocate_or_clean). Raw text() SQL рядом с ORM.
- **auth.py:** require_auth при отсутствии юзеров возвращает синтетический admin-dict (open-access); sync `_admin_required(request)` возвращает None=OK или JSONResponse — проверять в теле хендлера.
- **config.py:** grab-bag — помимо конфига несёт PIL-размеры, MD5-утилиты; `_safe_media_path()` + `_RESTRICTED_FOLDERS=['nhentai','comics']`.
- **state.py:** НЕ app.state: settings, scan_*/thumb_regen/rehash/find_originals прогресс, api_cache/md5_cache, download_tasks, spawn_task (fire-and-forget c strong refs от GC).
- **plugins.py:** грузит из `{DB_DIR}/plugins`, `enabled_map.get(name, True)` — плагины ВКЛЮЧЕНЫ по умолчанию.

## CONVENTIONS
- Роутер: `router = APIRouter()` (без tags) → экспорт `<имя>_router`; include только внутри create_app.
- Ошибки API: только глобальные handler'ы create_app. `@api_error_handler` (auth.py:136) — МЁРТВЫЙ код, не использовать.
- Логирование только log_* из helpers; известные нарушители: plugins.py, src/plugins/*, credential_store.py.
- SQLite без DROP TABLE — DELETE FROM + VACUUM. Alembic из cwd=src/, render_as_batch=True.
- Настройки: читать state.settings / load_settings(), писать save_settings(); новые ключи добавлять в _DEFAULT_SETTINGS.

## ANTI-PATTERNS
- Монолитные роутеры tagfetch/content_search (по 1728) — логика → services/, фон → tasks/.
- tasks/content_search.py 1052 LOC — монолит.
- Медиа-хелперы продублированы в 4 местах (services/thumbnail.py, tasks/scan.py, tasks/content_search.py, routes/media.py) — править синхронно.
- Engine создаётся на импорте модуля (side effect) — поэтому conftest патчит пути ДО импорта app.
