# src/app/routes/ — API Layer

**14 файлов, ~7.3k строк** — все HTTP-эндпоинты приложения.

## Инвентарь роутов

| Файл | Строк | База маршрутов |
|------|-------|----------------|
| content_search.py | 1677 | `/api/content-mgmt/search`, download*, nhentai-gallery |
| tagfetch.py | 1662 | `/api/auto_*`, `/api/categories`, `/api/comics/auto-tagfetch*` |
| media.py | 884 | `/api/gallery`, `/api/browse`, `/api/thumbnail`, `/api/fileinfo`, `/api/similar` |
| admin_vue.py | 726 | `/api/admin-vue/*` (Vue admin panel) |
| pages.py | 463 | Страницы (GET) |
| misc.py | 423 | `/api/settings`, `/api/nhentai/search`, `/api/theme` |
| db_mgmt.py | 397 | `/api/export_db`, `/api/import_db`, `/api/clear_*`, `/api/regenerate_thumbnails*` |
| comics.py | 378 | `/api/comics/list`, add, delete, update |
| admin.py | 343 | `/api/admin/users`, dashboard, plugins, `/api/scan_*` |
| dedup.py | 238 | `/api/deduplicate`, rehash, find-duplicates, remove-duplicates |
| realtime.py | 210 | `/api/scan-progress` (SSE + WebSocket) |
| tags.py | 134 | `/api/tags`, bulk, autocomplete, resolve |
| auth.py | 97 | `/api/login`, logout, auth_status, set_password |

## Конвенции

- `router = APIRouter(tags=['name'])` → `@router.get/post(...)`
- Экспорт: `xxx_router` → регистрация в `create_app()` (импорт внутри функции)
- **Async роуты:** `Depends(require_auth)` / `Depends(require_admin)`
- **Sync роуты** (tagfetch, misc): `_admin_required(request)` — НЕ Depends
- Ошибки: `@api_error_handler`
- БД: `get_db()` → conn → conn.close()

## Антипаттерны

- **content_search.py (1677) и tagfetch.py (1662)** — монолиты, нужен split на services/tasks
- **Sync + async вперемешку** — в одном router могут быть оба типа хэндлеров
