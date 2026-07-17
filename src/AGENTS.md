# src/ — Бэкенд

**Стек:** Flask + SQLite + Python 3 | **LOC:** ~10k (web_app.py 7912, backends/ ~875, plugins/ ~339)

## Файлы

| Файл | LOC | Роль |
|------|-----|------|
| `web_app.py` | 7912 | Весь бэкенд: 122+ роутов, SQLite, аутентификация, API |
| `credential_store.py` | 124 | Хранилище API ключей (keyring/plain text) |
| `backends/api_raw.py` | 374 | Прямые HTTP запросы к NHentai API |
| `backends/gallerydl.py` | 457 | gallery-dl Python API + CLI (Kemono/Coomer) |
| `plugins/__init__.py` | 193 | PluginManager — загрузчик плагинов |
| `plugins/interface.py` | 146 | BasePlugin — интерфейс плагинов |

## web_app.py — Структура

### Порядок декораторов (обязательно)
`@app.route` → `@admin_required` → `@api_error_handler`

### Страницы (HTML/Jinja2)
- `/` → `index()` — Главная
- `/mediavault/gallery` → `mediavault_gallery_route()` — Галерея MV
- `/mediavault/comics` → `mediavault_comics_route()` — Комиксы MV
- `/mediavault/view` → `mediavault_view_route()` — Просмотр
- `/content-mgmt/search` → `content_search_page()` — CM поиск
- `/content-mgmt/tags-auto/manual/manage/group` → CM теги
- `/content-mgmt/comics-edit` → `content_mgmt_comics_edit()` — Комиксы
- `/content-mgmt/comics-tags` → `comics_tags_page()` — Теги комиксов
- `/admin` → `admin_panel()` — Админка
- `/settings` → `settings_page()` — Настройки
- `/login` → `login_page()` — Логин

### API Группы

**Аутентификация:** `GET /api/auth_status`, `POST /api/login`, `POST /api/logout`, `POST /api/set_password`, `POST /api/account/change_username`

**Медиа:** `GET /api/gallery`, `/api/media`, `/api/thumbnail`, `/api/fileinfo`, `/api/browse`, `/api/similar`

**Теги:** `GET/POST /api/categories`, `POST /api/tags`, `POST /api/tags/bulk`, `GET /api/tags/autocomplete`, `GET /api/popular_tags`

**Сканирование:** `POST /api/scan_folder`, `GET /api/scan_status`, `POST /api/rescan/full`, `POST /api/auto_scan`, `POST /api/auto_status`

**БД:** `GET /api/export_db`, `POST /api/import_db`, `POST /api/clear_*`, `POST /api/delete_all`, `POST /api/deduplicate`, `POST /api/rehash`

**Комиксы:** `GET /api/comics/search`, `/api/comics/list`, `POST /api/comics/add`, `POST /api/comics/delete`, `POST /api/comics/update`, `POST /api/comics/pages/tag`

**Content Search:** `GET /api/content-mgmt/search`, `POST /api/content-mgmt/search/download`, `POST /api/content-mgmt/search/download-manga`, `POST /api/content-mgmt/search/download-async`

**Админ:** `GET /api/admin/users` + CRUD, `GET /api/admin/plugin-credentials`, `GET /api/admin/dashboard`

## credential_store.py

- `CredentialStore` класс — keyring (GNOME/KDE) + fallback plain text
- Методы: `get_credential()`, `set_credential()`, `delete_credential()`

## backends/api_raw.py

- `api_raw_nhentai()` — прямой HTTP запрос к NHentai API
- Используется когда gallery-dl API недоступен

## backends/gallerydl.py

- Универсальный бэкенд: gallery-dl Python API (danbooru, rule34, nhentai, ehentai)
- CLI subprocess только для Kemono/Coomer
- Методы: `search()`, `get_gallery()`, `download()`

## plugins/

- `BasePlugin` — интерфейс: `plugin.json`, `get_pages()`, `get_gallery_type()`
- `PluginManager` — загрузчик: `discover()`, `get_search_plugins()`, `get_gallery_plugins()`
- Плагины: `plugin_type` (search/gallery/both), `gallery_type` (manga/single)

## ПРАВИЛА

- **Коммиты на русском:** коммиты пишем на русском языке
- **Универсальность плагинов:** при работе с плагинами код должен быть универсальным и не упоминать названия конкретных плагинов в коде MediaVault

## ТЕХДОЛГ

1. **Монолит `web_app.py`** — Flask Blueprints по группам: auth, media, tags, comics, content_search, admin
2. **Нет миграций БД** — нужен Alembic (сейчас ALTER TABLE вручную)
3. **Нет индексов** — поиск по тегам тормозит на больших коллекциях
4. **gallery-dl Python API** — без retry-логики и rate limiting (только для Kemono CLI)
5. **`isinstance` проверки** — плагины возвращают dict вместо объектов (нестандартно)

### Что НЕ трогать
- Порядок декораторов `@app.route` → `@admin_required` → `@api_error_handler`
- SQLite → PostgreSQL — проект локальный, SQLite достаточно
- Логирование ANSI — менять только при переходе на structured logging
