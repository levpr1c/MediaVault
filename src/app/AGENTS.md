# AGENTS.md — src/app (FastAPI-бэкенд)

## OVERVIEW
Пакет FastAPI-приложения MediaVault: `create_app()`-фабрика, 14 роутеров, ORM-модели, auth, БД, i18n, плагины. Входная точка — `src/run.py` → `app:create_app`.

## STRUCTURE
```
src/app/
├── __init__.py        # create_app(settings=None) — 352 LOC, вся сборка
├── auth.py            # Depends-функции + sync-хелперы + api_error_handler
├── database.py        # sync get_db() (deprecated) + async engine/session
├── models.py          # 11 ORM-моделей (SQLAlchemy 2.x, Mapped)
├── config.py          # пути, расширения, _DEFAULT_SETTINGS, load/save
├── helpers.py         # ANSI-логирование (log_debug/info/error), path_safety
├── i18n.py            # LOCALE (640 ключей EN/RU), _t(), get_lang(), inject_i18n()
├── state.py           # mutable state: settings, scan_progress, api_cache, spawn_task()
├── plugins.py         # мостик: init_plugins(app), плагины из {DB_DIR}/plugins
├── routes/            # 14 роутеров, см. routes/AGENTS.md
├── services/          # бизнес-логика, см. services/AGENTS.md
└── tasks/             # scan, content_search, metrics_snapshot, см. tasks/AGENTS.md
```

## KEY MODULES
- `__init__.py` — lifespan: `_ensure_db_dir()` → `services/backup.create_db_backup` (нефатально, `asyncio.to_thread`) → `alembic upgrade head` (to_thread) → `spawn_task('metrics-snapshot')`. Все 14 роутеров импортируются ВНУТРИ фабрики (антициклические импорты). `docs_url/redoc_url/openapi_url = None`. Также auth_redirect_middleware, `register_metrics_middleware`, SessionMiddleware, /thumbs (containment-first 404), `render_template` с `inject_i18n`.
- `routes/` — 14 роутеров, incl. `metrics.py` (Prometheus: `GET /metrics` dual-auth + `register_metrics_middleware`). Каждый файл экспортирует `<имя>_router`.
- `models.py` — 11 моделей: File, FileTag, TagCategory, TagCategoryMember, AutoScan, ScanResult, ThumbnailCache, Comic, ComicPage, User, TagAlias. Схема = Alembic (baseline `61d7cb7f61ee` + `9129b98e22d4`).
- `database.py` — sync `get_db()` (sqlite3, WAL + busy_timeout 30000; DEPRECATED, re-export для плагинов) + `async_engine`/`async_session_factory`/`get_async_session()` (WAL-прагмы через event listener). Здесь же категоризация тегов (`_ensure_categories`, `_categorize_r34_tag`).
- `auth.py` — async `require_auth`→`require_admin` (Depends) + sync `_auth_required`/`_admin_required` (для sync-роутов misc/tagfetch) + `api_error_handler` + `_has_users()` open-access gate с `_has_users_cached`/`_invalidate_users_cache()`.
- `config.py` — `_DB_PATH`/`_DB_DIR`/`SETTINGS_FILE`, `_IMAGE/_VIDEO/_AUDIO/_MEDIA_EXTS`, `_DEFAULT_SETTINGS`, `load_settings`/`save_settings`, `_safe_media_path()` (SSRF-контур).
- `state.py` — глобальный mutable state (НЕ в app.state): settings, scan_progress/thumb_regen/rehash, api_cache/md5_cache, download_tasks, credential_store. `spawn_task(name, coro)` — fire-and-forget с защитой от GC («Task was destroyed»).
- `plugins.py` — мостик к механизму `src/plugins/`: `init_plugins(app)` грузит из `{DB_DIR}/plugins`, чтит `settings['plugins_enabled']`; геттеры `get_plugin_site_folders`/`get_plugin_for_site`/`get_plugin_download_folder`.

## CONVENTIONS
- Роутер: `router = APIRouter()` (без tags-параметра!) → экспорт `<имя>_router`; include только внутри create_app.
- Хендлеры смешанные: большинство async, единичные sync (misc, tagfetch: 3 и 5 sync из 24/25) — sync-путь через `_admin_required`/`_auth_required`, НЕ через Depends.
- Ошибки API: глобальные `http_exception_handler`/`general_exception_handler` в `create_app` (JSON-ответы). ⚠ `@api_error_handler` (auth.py:136) — мёртвый код: не регистрируется и не вызывается.
- Логирование только `log_*` из helpers.py, не print()/logging.
- SQLite: без DROP TABLE — `DELETE FROM` + `VACUUM`. Alembic URL из `config._DB_PATH`, `render_as_batch=True`.
- Настройки: читать `state.settings` (кэш) или `load_settings()`; сохранять `save_settings()` — не плодить ключи из `_DEFAULT_SETTINGS` вручную.

## ANTI-PATTERNS
- Большие роутеры: `routes/content_search.py` 1727 LOC, `routes/tagfetch.py` 1653 LOC — кандидаты на дробление; фоновые `_*_bg` корутины tagfetch должны жить в `tasks/`.
- `tasks/content_search.py` 1052 LOC — монолит.
- Медиа-хелперы (dhash/dimensions/aspect-ratio/ffprobe-audio) продублированы в `services/thumbnail.py`, `tasks/scan.py`, `tasks/content_search.py`, `routes/media.py` — править синхронно (см. services/AGENTS.md).
