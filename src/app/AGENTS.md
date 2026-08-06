# src/app/ — FastAPI Backend

**33 файла** | **Стек:** FastAPI + SQLAlchemy 2.x async + aiosqlite + Alembic

## Структура

```
src/app/
├── __init__.py       # create_app() — app factory (265 строк)
├── config.py         # Пути, расширения, _DEFAULT_SETTINGS, load/save
├── database.py       # SQLite sync (get_db) + async engine (schema — Alembic)
├── models.py         # SQLAlchemy ORM: 12 моделей (File, Comic, User, TagCategory, TagAlias...)
├── auth.py           # require_auth, require_admin, _admin_required, api_error_handler
├── helpers.py        # Логирование (ANSI), path_safety, is_restricted_path
├── i18n.py           # LOCALE dict (~670 ключей EN/RU), _t(), inject_i18n()
├── plugins.py        # init_plugins() — bridge к PluginManager из src/plugins/
├── state.py          # mutable state: settings, scan_progress, api_cache, md5_cache
├── routes/           # 13 APIRouter модулей → см. routes/AGENTS.md
├── services/         # Бизнес-логика (6 модулей)
│   ├── booru_client.py          # HTTP-клиент к Rule34/Danbooru/EHentai API
│   ├── content_classifier.py    # Классификация контента (rating, class)
│   ├── tag_extractor.py         # Извлечение тегов из ответов API
│   ├── tag_resolver.py          # Разрешение алиасов тегов
│   ├── thumbnail.py             # Миниатюры (AVIF через Pillow/FFmpeg), dhash
│   └── workers.py               # Фоновые задачи
└── tasks/            # Long-running задачи
    ├── scan.py                   # Сканирование папки (623 строки)
    └── content_search.py         # Content search downloads (990 строк)
```

## App Factory — `create_app()`

```
src/run.py → Granian → create_app()
  1. FastAPI(title='MediaVault', docs=None, redoc=None, openapi=None)
  2. auth_redirect_middleware (проверяет сессию для не-API роутов)
  3. load_settings() → app.state.settings
  4. SessionMiddleware (secret_key, max_age=86400)
  5. Mount /static → StaticFiles
  6. Mount /thumbs/{filename} → FileResponse
  7. init_plugins(app) → PluginManager → discover + load
  8. Include 13 routers (pages, auth, admin, admin_vue, misc, media, tags,
     tagfetch, content_search, db_mgmt, dedup, comics, realtime)
```

## Auth — `src/app/auth.py`

- **Async Depends:** `require_auth` → `require_admin` — для новых роутов
- **Sync helpers:** `_admin_required` / `_auth_required` → None или JSONResponse
- **Условие:** нет пользователей в БД → доступ открыт без логина
- **Кэш:** `_has_users_cached`, сброс через `_invalidate_users_cache()`

## БД — `src/app/database.py`

- **Sync:** `get_db()` → sqlite3.Connection (WAL + busy_timeout=30000)
- **Async:** `async_engine` + `async_session_factory` + `get_async_session()`
- **Schema:** Alembic миграции — `alembic upgrade head` в lifespan `create_app()`
- **ORM:** `models.py` — 12 моделей (File, FileTag, TagCategory, TagCategoryMember, AutoScan, ScanResult, ThumbnailCache, Comic, ComicPage, User, TagAlias)

## Конвенции (этот модуль)

- **Router паттерн:** `router = APIRouter(tags=['name'])` → экспорт как `xxx_router`
- **Импорты роутов** — внутри `create_app()`, против circular imports
- **Логирование:** `log_debug()` / `log_info()` / `log_error()` — НЕ `print()` / `logging`
- **Ошибки:** `@api_error_handler` для API роутов
- **БД:** НЕ `DROP TABLE`, только `DELETE FROM` + `VACUUM`
- **Sync vs async:** часть роутов sync (tagfetch, misc), часть async — не путать

## Антипаттерны (этот модуль)

- **Большие роуты:** `content_search.py` (1677), `tagfetch.py` (1662) — кандидаты на split
- **`tasks/content_search.py`** — 990 строк, монолит

## Добавление нового роута

1. Создай `routes/my_feature.py` → `router = APIRouter(tags=['my-feature'])`
2. `@router.get('/api/my-feature')` + `@api_error_handler`
3. В `create_app()`: `from .routes.my_feature import my_feature_router; app.include_router(my_feature_router)`
