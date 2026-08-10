# AGENTS.md: src/app/routes/

**Роль:** авторитетная инвентаризация API-слоя: 14 роутер-модулей, 8034 строки, 136 декораторов
`@*_router.*`. Родитель: src/app/AGENTS.md. Корневой AGENTS.md ссылается сюда.

## OVERVIEW
Один модуль = один `APIRouter()` (`{name}_router`). Все роутеры импортируются и регистрируются
внутри `create_app()` (src/app/__init__.py:324+), защита от circular import. Исключение:
`realtime_router` монтируется с `prefix='/api'` (create_app:350). Ошибки ловят глобальные
`@app.exception_handler` в create_app: `http_exception_handler` (StarletteHTTPException) и
`general_exception_handler` (Exception). Per-route декораторов ошибок нет.

## ROUTER INVENTORY
Строки = `wc -l`; маршруты = декораторы `@*_router.*` (G/P/D = get/post/delete, api = api_route).
Проверено 2026-08-09.

| Файл | Строк | Маршрутов | Ключевые пути / примечания |
|------|------:|----------:|---------------------------|
| content_search.py | 1727 | 17 (10G/7P) | /api/content-mgmt/search, plugin-sources, download*, nhentai-gallery; 4 per-source галерей-фетчера (gallery, nhentai, joyreactor, plugin); поллинг фоновых задач task/{task_id} |
| tagfetch.py | 1653 | 15 (2G/13P) | /api/auto_*, /api/categories, /api/comics/auto-tagfetch*, /api/popular_tags; 4 корутины `_*_bg` (строки 135, 282, 427, 695, до конца файла) |
| media.py | 963 | 8 (6G/1P/1api) | /api/gallery, browse, thumbnail, fileinfo, similar, fetch_file; api_route /api/media (GET+HEAD); SSRF-защита, SafeFileResponse. **SECURITY BOUNDARY** ↔ tests/test_security_fixes.py |
| admin_vue.py | 737 | 5 (5G) | /api/admin-vue/* + GET /admin (templates/admin.html); SSE `_source_test_stream`; `_step_details_{nhentai,ehentai,joyreactor}` |
| comics.py | 442 | 9 (3G/6P) | /api/comics/list, search, add, delete, update, get, pages/tag, metadata-export/import |
| pages.py | 235 | 18 (18G) | HTML: /, /login, /mediavault/*, /content-mgmt/*, /comics*, /popular-tags, /favicon.ico; catchall CM — белый список SPA-роутов, остальное 404 (C6: /nhentai-search, /content-mgmt/search удалены) |
| misc.py | 435 | 15 (8G/7P) | /api/settings, /api/nhentai/search, /api/ehentai/gallery, /api/theme, /api/set_credential_backend, /api/find-originals* |
| db_mgmt.py | 412 | 14 (3G/11P) | /api/export_db, /api/import_db, /api/clear_*, /api/regenerate_thumbnails* (+/stream), /api/cancel_regen |
| admin.py | 331 | 15 (8G/6P/1D) | /api/admin/users (+role, password), /api/admin/dashboard, plugins, /api/scan_*, /api/rescan/full |
| dedup.py | 263 | 5 (1G/4P) | /api/deduplicate, /api/rehash (+progress), /api/find-duplicates, /api/remove-duplicates |
| realtime.py | 210 | 2 (SSE+WS) | /api/scan-progress (SSE) + /api/ws/scan (WebSocket); ЕДИНСТВЕННЫЙ роутер с prefix='/api' |
| metrics.py | 166 | 3 (3G) | Prometheus /metrics (auth: cookie ИЛИ Bearer); register_metrics_middleware; /api/admin/metrics/history |
| tags.py | 139 | 4 (1G/3P) | /api/tags, /api/tags/bulk, autocomplete, resolve |
| auth.py | 116 | 5 (1G/4P) | /api/login, logout, auth_status, set_password, account/change_username |

## CONVENTIONS
- `{name}_router = APIRouter()` без `tags`; экспорт модуля; `app.include_router()` в create_app (импорт внутри функции).
- Auth: async-роутеры через `Depends(require_auth)` / `Depends(require_admin)` в сигнатуре. Sync-хендлеры (tagfetch, misc) через `_admin_required(request)` в теле. realtime.py без auth (SSE/WS).
- DB: `async with get_async_session() as session:` + `await session.execute(text(...))`. Синхронный `get_db()` DEPRECATED: только в sync-хелперах без event loop (auth._has_users) и re-export для плагинов (create_app:31). Новый код: только async-session.
- Ошибки: глобальные exception handler'ы в create_app. Хелпер `api_error_handler` (auth.py:136) объявлен, но не регистрируется и не вызывается: мёртвый код — не использовать.

## ANTI-PATTERNS
- **Монолиты:** content_search.py (1727) и tagfetch.py (1653) держат бизнес-логику в роутере. Split: логика → services/, фоновое → tasks/.
- **Бэкграунд-корутины в роутере:** 4 `_*_bg` в tagfetch.py занимают файл с 135-й строки до конца (~1500 строк). Новые фоновые задачи → src/app/tasks/.
- **Sync+async в одном роутере:** tagfetch мешает sync `_admin_required(request)` с async-хендлерами.
- **Per-source if/elif:** `_step_details_{nhentai,ehentai,joyreactor}` (admin_vue.py) и 4 near-identical галерей-фетчера (content_search.py). Нужен strategy interface (по образцу backends/ для источников тегов).
