# Карта API

FastAPI, 15 router-модулей, ~150 эндпоинтов. Все роутеры регистрируются в `create_app()` (`src/app/__init__.py`).

## Роутеры

| Router | База маршрутов | Файл |
|---|---|---|
| `auth` | `/api/login`, `/api/logout`, `/api/auth_status`, `/api/set_password` | `src/app/routes/auth.py` |
| `admin` | `/api/admin/access`, `/api/admin/dashboard`, `/api/admin/plugins`, `/api/scan_*` | `src/app/routes/admin.py` |
| `admin_vue` | `/admin` (SPA) + `/api/admin-vue/*` (Ping Test) | `src/app/routes/admin_vue.py` |
| `media` | `/api/gallery` (пагинация+поиск), `/api/browse`, `/api/thumbnail`, `/api/fileinfo`, `/api/similar` | `src/app/routes/media.py` |
| `tags` | `/api/tags`, `/api/tags/bulk`, `/api/tags/autocomplete`, `/api/tags/resolve` | `src/app/routes/tags.py` |
| `tagfetch` | `/api/auto_status`, `/api/categories`, `/api/auto_scan` | `src/app/routes/tagfetch.py` |
| `content_search` | `/api/content-mgmt/search`, `/api/content-mgmt/search/download*` | `src/app/routes/content_search.py` |
| `comics` | `/api/comics/list`, `/api/comics/add`, `/api/comics/delete`, `/api/comics/update`, `/api/comics/upload-file`, `/api/comics/import-cbz`, `/api/comics/{id}/split`, `/api/comics/merge` | `src/app/routes/comics.py` |
| `db_mgmt` | `/api/export_db`, `/api/import_db`, `/api/clear_*`, `/api/regenerate_thumbnails*` | `src/app/routes/db_mgmt.py` |
| `dedup` | `/api/deduplicate`, `/api/rehash`, `/api/find-duplicates`, `/api/remove-duplicates` | `src/app/routes/dedup.py` |
| `misc` | `/api/settings`, `/api/nhentai/search`, `/api/theme` | `src/app/routes/misc.py` |
| `realtime` | `/api/scan-progress` (SSE + WebSocket) | `src/app/routes/realtime.py` |
| `tag_aliases` | `/api/tag-aliases` (CRUD алиасов тегов) | `src/app/routes/tag_aliases.py` |
| `metrics` | `/metrics` (Prometheus), история метрик | `src/app/routes/metrics.py` |
| `pages` | Страницы (GET): `/`, `/login`, `/mediavault/*`, `/content-mgmt/*`, `/admin` | `src/app/routes/pages.py` |

## Общие паттерны

- **Auth:** `Depends(require_auth)` / `Depends(require_admin)` — async Depends из `src/app/auth.py`
- **Ошибки:** глобальные exception handlers в `create_app()` — единый JSON-формат для `/api/*`
- **Ответы:** JSON, кириллица сохраняется

## Типовые сценарии

| Задача | Эндпоинты |
|---|---|
| Получить галерею | `GET /api/gallery` |
| Миниатюра файла | `GET /api/thumbnail` |
| Информация о файле | `GET /api/fileinfo` |
| Похожие файлы | `GET /api/similar` |
| Поиск тегов | `GET /api/tags` + `GET /api/tags/autocomplete` |
| Bulk-теги | `POST /api/tags/bulk` |
| Tag fetch (авто-теги) | `POST /api/auto_scan` |
| Поиск в интернете | `POST /api/content-mgmt/search` |
| Список комиксов | `GET /api/comics/list` |
| Экспорт БД | `GET /api/export_db` |
| Дедупликация | `POST /api/deduplicate` |
| Прогресс скана | `GET /api/scan-progress` (SSE/WS) |
| Настройки | `GET/POST /api/settings` |

> Полная автогенерация эндпоинтов — в [API Reference](../api-reference/index.md).
