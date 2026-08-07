# MediaVault — База знаний

**Generated:** 2026-08-03 | **Ветка:** v1.4.7.2-vue-ts | **Commit:** 6f69111
**Стек:** FastAPI + SQLAlchemy 2.x async + Granian · Vue 3 + TS + Vite + Tailwind v4 · legacy vanilla JS

## ОБЗОР

Локальный веб-инструмент для сбора, тегирования и просмотра медиа. Три саб-приложения:
MV (`/mediavault/`, read-only), CM (`/content-mgmt/`, admin), Admin (`/admin/` + Vue admin panel).

Монолит `legacy/web_app.py` **полностью мигрирован** в `src/app/` и удалён (ветка v1.4.7).

## СТРУКТУРА

```
MediaVault/
├── src/
│   ├── run.py                   # Granian ASGI → create_app() (bind 127.0.0.1:5050, 1 воркер)
│   ├── app/                     # FastAPI: create_app(), 13 роутеров, services, tasks
│   │   ├── __init__.py          # create_app() — app factory (265 строк)
│   │   ├── config/database/models/auth/helpers/i18n/plugins/state
│   │   ├── routes/              # 13 APIRouter → src/app/routes/AGENTS.md
│   │   ├── services/            # Бизнес-логика: booru_client, thumbnail, tag_resolver...
│   │   └── tasks/               # Фоновые: scan.py (623), content_search.py (990)
│   ├── backends/                # API клиенты: api_raw.py + joyreactor/ (GraphQL, parsers)
│   ├── plugins/                 # BasePlugin (interface.py) + PluginManager (__init__.py)
│   ├── credential_store.py      # API ключи: keyring / plain text
│   └── alembic/                 # Миграции: versions/cfe59c303402_initial_schema.py
├── static/
│   ├── vue/                     # Vue 3: Lightbox (split), ContentSearch, admin/ → static/vue/AGENTS.md
│   ├── legacy/                  # Vanilla JS (gallery, comics, tagfetch) → static/legacy/AGENTS.md
│   ├── css/ fonts/ lib/ dist/   # CSS (7), шрифты, Three.js/Chart.js, Vite build → lightbox.js
├── templates/                   # 17 Jinja2 шаблонов (admin/, content-mgmt/, shared/, tagfetch/)
├── tests/                       # Pytest: 9 файлов + conftest (FastAPI TestClient) → tests/AGENTS.md
├── packaging/aur/               # AUR PKGBUILD (mediavault-bin)
├── pyproject.toml               # uv, ruff, pytest, basedpyright, alembic
└── mediavault.spec              # PyInstaller spec
```

## ГДЕ ИСКАТЬ

| Задача | Файл(ы) |
|--------|---------|
| App factory | `src/app/__init__.py` (create_app) |
| Роуты (13) | `src/app/routes/` — pages, auth, admin, admin_vue, media, tags, tagfetch, content_search, comics, db_mgmt, dedup, misc, realtime |
| ORM модели | `src/app/models.py` — File, Comic, User, TagCategory, TagAlias + 7 |
| БД sync + async | `src/app/database.py` — get_db(), find_file_in_db(), async_engine |
| Auth Depends | `src/app/auth.py` — require_auth(), require_admin() |
| Состояние, кеши | `src/app/state.py` — settings, scan_progress, api_cache, md5_cache |
| Config, пути, md5 | `src/app/config.py` — _DB_PATH, _safe_media_path(), compute_md5() |
| i18n | `src/app/i18n.py` — LOCALE dict EN/RU |
| Логирование | `src/app/helpers.py` — log_debug/info/error + ANSI |
| Плагины | `src/plugins/` — interface.py (BasePlugin), __init__.py (PluginManager) |
| API ключи | `src/credential_store.py` — CredentialStore |
| External APIs | `src/backends/` — api_raw.py; joyreactor/ (GraphQL no-login) |
| Миниатюры | `src/app/services/thumbnail.py` — AVIF (Pillow/FFmpeg), dhash |
| Vue lightbox | `static/vue/src/components/Lightbox*.vue` — Shell/Panel/Toolbar/Gallery/Manga |
| Vue content-search | `static/vue/src/components/ContentSearch.vue` |
| Vue admin | `static/vue/src/admin/` + `src/app/routes/admin_vue.py` |
| Vue entry | `static/vue/src/main.ts` — Lightbox singleton + conditional mounts |
| Legacy JS | `static/legacy/` — shared/, content/, mediavault/, tagfetch/ |
| Тесты | `tests/conftest.py` (FastAPI TestClient) + 9 тест-файлов |

## КАРТА API (JSON)

13 router-модулей, ~120 эндпоинтов. Детали: `src/app/routes/AGENTS.md`.

| Router | База маршрутов |
|--------|----------------|
| `auth` | `/api/login`, `/api/logout`, `/api/auth_status`, `/api/set_password` |
| `admin` | `/api/admin/users`, `/api/admin/dashboard`, `/api/admin/plugins`, `/api/scan_*` |
| `admin_vue` | `/api/admin-vue/*` (Vue admin panel) |
| `media` | `/api/gallery`, `/api/browse`, `/api/thumbnail`, `/api/fileinfo`, `/api/similar` |
| `tags` | `/api/tags`, `/api/tags/bulk`, `/api/tags/autocomplete`, `/api/tags/resolve` |
| `tagfetch` | `/api/auto_status`, `/api/categories`, `/api/auto_scan` |
| `content_search` | `/api/content-mgmt/search`, `/api/content-mgmt/search/download*` |
| `comics` | `/api/comics/list`, `/api/comics/add`, `/api/comics/delete`, `/api/comics/update` |
| `db_mgmt` | `/api/export_db`, `/api/import_db`, `/api/clear_*`, `/api/regenerate_thumbnails*` |
| `dedup` | `/api/deduplicate`, `/api/rehash`, `/api/find-duplicates`, `/api/remove-duplicates` |
| `misc` | `/api/settings`, `/api/nhentai/search`, `/api/theme` |
| `realtime` | `/api/scan-progress` (SSE + WebSocket) |
| `pages` | Страницы (GET): `/`, `/login`, `/mediavault/*`, `/content-mgmt/*`, `/admin` |

## КОНВЕНЦИИ

### Бэкенд (FastAPI)
- **App factory:** `create_app()` — единственный способ создания приложения
- **Router:** APIRouter в `src/app/routes/` → регистрация в `create_app()` (импорты внутри функции — против circular imports)
- **Auth:** `Depends(require_auth)` / `Depends(require_admin)` — async Depends
- **БД sync:** `get_db()` → `sqlite3.Connection` (WAL + busy_timeout=30000)
- **БД async:** `async_engine` + `get_async_session()` → AsyncSession (aiosqlite)
- **Логирование:** `log_debug/info/error()` — не `print()`/`logging`
- **Ошибки:** `@api_error_handler` для API роутов
- **Пароли:** Werkzeug `generate_password_hash`/`check_password_hash`

### Фронтенд
- **Vue 3 (новое):** `static/vue/src/` — lightbox, content-search, admin
- **Legacy JS:** `static/legacy/` — vanilla JS, без bundler
- **CSS:** 7 файлов, порядок: base → content/admin/tagfetch → mediavault
- **i18n:** `_i18nData` (legacy) / `LOCALE` dict (backend)
- **Иконки:** `SiteIcons.getIcon()` в `static/legacy/shared/icons.js`
- **Mobile:** нет `window.innerWidth` в JS — `.desktop-only` через CSS media query

## АНТИПАТТЕРНЫ (ЭТОТ ПРОЕКТ)

- **Lightbox без try-catch** — всегда оборачивай `window.Lb.open()`/`.close()`
- **Пустые `catch(e) {}`** — запрещены
- **CSS `!important`** — только в `mediavault.css` (есть нарушения вне файла)
- **`MobileSearch.register()`** — бросает "is not a function", обёрнуто в try-catch
- **gallery-dl** — только CLI субпроцесс (Kemono/Coomer), не Python API
- **`DROP TABLE`** — запрещено: `DELETE FROM` + `VACUUM`

## КОМАНДЫ

```bash
# Запуск
uv run python src/run.py                          # FastAPI + Granian, :5050
uv run python src/run.py --debug                  # debug-логи, 1 воркер

# Тесты
uv run pytest tests/ -v                           # Pytest (FastAPI TestClient)
cd static/vue && npx vitest run                   # Vue unit tests
cd static/vue && npx playwright test              # Vue e2e tests

# Линтинг
uv run ruff check tests/                          # Ruff — только tests/, src/ исключён
uv run ruff format tests/

# Сборка Vue
cd static/vue && npm run build                    # → static/dist/lightbox.js

# Бинарник
uv run pyinstaller mediavault.spec --clean --noconfirm

# Миграции БД
cd src && uv run alembic upgrade head
```

## ЗАВИСИМОСТИ

- **Python (uv):** FastAPI, SQLAlchemy 2.x (async), aiosqlite, Alembic, httpx, Pydantic, Granian, Jinja2; legacy: Werkzeug, requests, Pillow, keyring, beautifulsoup4, lxml
- **Frontend (npm):** vue, vue-router, @phosphor-icons/vue, @primeicons/vue, @yeger/vue-masonry-wall, Tailwind CSS v4; dev: Vite, Vitest, Playwright, vue-tsc, TS 5.7
- **Системные:** FFmpeg (миниатюры видео), python3-keyring (опционально)

## ДАННЫЕ

| Данные | Путь |
|--------|------|
| SQLite БД | `~/.local/share/MediaVault/MediaVaultDataBase.db` |
| Настройки | `~/.config/MediaVault/settings.json` |
| Плагины | `{DB_DIR}/plugins/` |
| Debug log | `~/.local/share/MediaVault/mediavault.log` |

## ПРАВИЛА

- **Коммиты на русском**
- **Документация:** после обновления/нового функционала — писать документацию по нему в `docs/` (см. `docs/AGENTS.md`)
- **Универсальность плагинов** — код не упоминает конкретные плагины
- **Новые роуты → `src/app/routes/`**
- **Ruff enforcing** — только в `tests/`, `src/` исключён (legacy)

## ТЕХДОЛГ

1. **Vue lightbox:** split на Shell/Panel/Toolbar/Gallery/Manga — идёт
2. **Legacy JS без сборки** — vanilla JS + TS без bundler (кроме Vue)
3. **Большие router-модули:** `content_search.py` (1677), `tagfetch.py` (1662) — нужен split
4. **`src/app/tasks/content_search.py`** — 990 строк
