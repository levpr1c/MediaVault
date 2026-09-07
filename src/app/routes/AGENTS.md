# AGENTS.md: src/app/routes/

**Роль:** API-слой — 15 роутер-модулей, ~8850 строк, 149 декораторов `@*_router.*`.
Родитель: src/app/AGENTS.md.

## OVERVIEW
Один модуль = один `APIRouter()` (`{name}_router`). Все роутеры импортируются и регистрируются внутри `create_app()` — защита от circular import. Исключение: `realtime_router` монтируется с `prefix='/api'`. Ошибки ловят глобальные `@app.exception_handler` в create_app; per-route обработчиков ошибок нет.

## ROUTER INVENTORY (LOC = wc -l, маршруты = декораторы; проверено 2026-08-22)

| Файл | Строк | Маршрутов | Ключевые пути / примечания |
|------|------:|----------:|---------------------------|
| tagfetch.py | 1728 | 15 (2G/13P) | /api/auto_*, check_status, comics/auto-tagfetch*, popular_tags; **4 корутины `_*_bg`** со стр. 137 до конца файла |
| content_search.py | 1728 | 17 (10G/7P) | /api/content-mgmt/search, plugin-sources, download*, nhentai-gallery; 4 per-source галерей-фетчера; поллинг task/{task_id} |
| media.py | 968 | 8 | /api/gallery, browse, thumbnail, fileinfo, similar, fetch_file; api_route /api/media (GET+HEAD); SSRF-защита, SafeFileResponse. **SECURITY BOUNDARY ↔ tests/test_security_fixes.py (42 теста)** |
| admin_vue.py | 737 | 5 | GET /admin + /api/admin-vue/*; SSE `_source_test_stream`; `_step_details_{nhentai,ehentai,joyreactor}` |
| misc.py | 583 | 17 (sync-heavy) | /api/settings, nhentai/search, ehentai/gallery, theme, set_credential_backend (ЛАТИВНО включает keyring :327), find-originals* |
| admin.py | 567 | 17 | /api/admin/users (+role, password), dashboard, plugins, scan_*; /api/admin/backends/status — LIVE (возвращает реальный `ApiRawBackend.is_available`, см. src/backends/api_raw.py:19; 4 теста в test_audit_remediation_f15_f33.py) |
| comics.py | 555 | 12 | /api/comics/list, search, add, delete, update, pages/tag, metadata-export/import |
| db_mgmt.py | 538 | 14 | export/import_db, clear_*, regenerate_thumbnails(+stream), cancel_regen |
| pages.py | 295 | 21 | HTML: /, /login, /mediavault/*, /content-mgmt/*, /comics*, /popular-tags; catchall CM — белый список SPA-роутов, остальное 404 |
| dedup.py | 263 | 5 | deduplicate, rehash(+progress), find/remove-duplicates |
| realtime.py | 210 | 2 (SSE+WS) | /api/scan-progress (SSE) + /api/ws/scan; ЕДИНСТВЕННЫЙ с prefix='/api'; БЕЗ auth |
| tag_aliases.py | 204 | 4 | CRUD алиасов тегов (/api/tag-aliases) — NEW (B2), пара tests/test_tag_aliases.py |
| metrics.py | 170 | 3 | Prometheus /metrics (cookie ИЛИ Bearer token); register_metrics_middleware; history |
| auth.py | 157 | 5 | login, logout, auth_status, set_password, account/change_username |
| tags.py | 139 | 4 | /api/tags, bulk, autocomplete, resolve |

## CONVENTIONS
- `{name}_router = APIRouter()` без tags; `app.include_router()` внутри create_app.
- Auth: async — `Depends(require_auth/require_admin)` в сигнатуре; sync-хендлеры (misc, tagfetch) — `_admin_required(request)` в теле с проверкой возврата.
- DB: `async with get_async_session() as session:` + `text(...)` SQL. Sync `get_db()` — только legacy/плагины.
- realtime.py без auth (SSE/WS).

## ANTI-PATTERNS
- **Монолиты:** tagfetch.py и content_search.py (по 1728) держат бизнес-логику в роутере. Split: логика → services/, фоновое → tasks/.
- **Бэкграунд-корутины в роутере:** 4 `_*_bg` в tagfetch.py (~700 строк). Новые фоновые задачи → src/app/tasks/.
- **Sync+async в одном роутере** (tagfetch, misc).
- **Per-source if/elif:** `_step_details_{...}` (admin_vue) и 4 near-identical фетчера (content_search) — нужен strategy interface.
