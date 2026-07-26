# src/app/ — FastAPI Backend

**31 файл** | **Стек:** FastAPI + SQLAlchemy 2.x async + aiosqlite + Alembic

## Структура

```
src/app/
├── __init__.py       # create_app() — app factory (260 строк)
├── config.py         # Пути, расширения, _DEFAULT_SETTINGS, load/save
├── database.py       # SQLite sync (get_db) + async engine, _ensure_db_schema
├── models.py         # SQLAlchemy ORM: 12 моделей (File, Comic, User, TagCategory, TagAlias...)
├── auth.py           # require_auth, require_admin, _admin_required, api_error_handler
├── helpers.py        # Логирование (ANSI), path_safety, is_restricted_path
├── i18n.py           # LOCALE dict (~670 ключей EN/RU), _t(), inject_i18n()
├── plugins.py        # init_plugins() — bridge к PluginManager из src/plugins/
├── routes/           # 12 APIRouter модулей (~95+ эндпоинтов)
│   ├── pages.py      # Страницы (GET): /, /login, /mediavault/*, /content-mgmt/*, /admin
│   ├── auth.py       # /api/login, /api/logout, /api/auth_status, /api/set_password
│   ├── admin.py      # /api/admin/users (CRUD), /api/admin/dashboard, /api/admin/plugins
│   ├── media.py      # /api/gallery, /api/browse, /api/thumbnail, /api/fileinfo, /api/similar
│   ├── tags.py       # /api/tags, /api/tags/bulk, /api/tags/autocomplete, /api/tags/resolve
│   ├── tagfetch.py   # /api/auto_status, /api/categories, /api/auto_scan (13 роутов)
│   ├── content_search.py  # /api/content-mgmt/search, download*, nhentai-gallery (13 роутов)
│   ├── comics.py     # /api/comics/list, add, delete, update, pages/tag, metadata-export
│   ├── db_mgmt.py    # /api/export_db, import_db, clear_*, regenerate_thumbnails* (14 роутов)
│   ├── dedup.py      # /api/deduplicate, rehash, find-duplicates, remove-duplicates
│   ├── misc.py       # /api/settings, /api/nhentai/search, /api/theme
│   └── realtime.py   # /api/scan-progress (SSE + WebSocket)
├── services/         # Бизнес-логика (вынесена из роутов)
│   ├── booru_client.py          # HTTP-клиент к Rule34/Danbooru/EHentai API
│   ├── content_classifier.py    # Классификация контента (rating, class)
│   ├── tag_extractor.py         # Извлечение тегов из ответов API
│   ├── tag_resolver.py          # Разрешение алиасов тегов
│   ├── thumbnail.py             # Генерация миниатюр (AVIF через Pillow/FFmpeg)
│   └── workers.py               # Фоновые задачи (thumbnail gen, scans)
└── tasks/            # Фоновые задачи (long-running)
    ├── scan.py                   # Сканирование папки (623 строки)
    └── content_search.py         # Content search downloads (921 строка)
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
  8. Include 12 routers (pages, admin, auth, media, misc, tags,
     tagfetch, content_search, comics, db_mgmt, dedup, realtime)
```

## Auth — `src/app/auth.py`

- **Async Depends:** `require_auth(request)` → `require_admin(request)` — для новых FastAPI роутов
- **Sync helpers:** `_admin_required(request)` / `_auth_required(request)` — возвращают None (OK) или JSONResponse (ошибка)
- **Условие:** если пользователей нет в БД — доступ открыт без логина
- **Кэш:** `_has_users_cached` — кэширует проверку, `_invalidate_users_cache()` сбрасывает

## БД — `src/app/database.py`

- **Sync:** `get_db()` → `sqlite3.Connection` (WAL + busy_timeout=30000)
- **Async:** `async_engine` + `async_session_factory` + `get_async_session()` → AsyncSession
- **Schema:** `_ensure_db_schema()` — CREATE TABLE IF NOT EXISTS + ALTER TABLE миграции
- **ORM модели:** `src/app/models.py` — 12 моделей (File, FileTag, TagCategory, TagCategoryMember, AutoScan, ScanResult, ThumbnailCache, Comic, ComicPage, User, TagAlias)

## Конвенции (этот модуль)

- **Router паттерн:** `router = APIRouter(tags=['name'])` → `@router.get/post(...)` → экспорт как `xxx_router`
- **Зависимости:** lazy import из `legacy/web_app.py` через `_web()` / `_wa()` — НЕ глобальные импорты
- **Логирование:** `log_debug()` / `log_info()` / `log_error()` — НЕ `print()` или `logging.info()`
- **Ошибки:** `@api_error_handler` для API роутов, exception handlers в `create_app()`
- **БД:** `get_db()` → `conn` → `conn.close()`. НЕ `DROP TABLE`, только `DELETE FROM` + `VACUUM`

## Антипаттерны (этот модуль)

- **Flask-зависимости в `misc.py`** — импортирует `web_app` для legacy роутов
- **Sync routes** — часть роутов sync (tagfetch, misc), часть async. Не путать.
- **`_ensure_db_schema()`** — ALTER TABLE миграции через try/suppress, не через Alembic
- **Тесты на Flask** — `conftest.py` создаёт Flask app, не FastAPI

## Добавление нового роута

1. Создай файл `routes/my_feature.py`
2. `router = APIRouter(tags=['my-feature'])`
3. Добавь роуты: `@router.get('/api/my-feature')`
4. В `create_app()`: `from .routes.my_feature import my_feature_router; app.include_router(my_feature_router)`
