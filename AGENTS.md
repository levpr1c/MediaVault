# MediaVault — База знаний

**Ветка:** v1.4.6-vue-ts | **Стек:** FastAPI + SQLAlchemy 2.x async + Vue 3 + TypeScript

## ОБЗОР

Локальный веб-инструмент для сбора, тегирования и просмотра медиа. Три саб-приложения:
MV (/mediavault/, read-only), CM (/content-mgmt/, admin), Admin (/admin).

Бэкенд мигрирует с Flask (`legacy/web_app.py` ~7900 строк) на FastAPI (`src/app/`).
Фронтенд: Vue 3 (lightbox + content-search) + legacy vanilla JS (остальной UI).

## СТРУКТУРА

```
MediaVault/
├── src/
│   ├── run.py                   # Точка входа: Granian ASGI → create_app()
│   ├── app/                     # FastAPI app factory + модули (НОВОЕ)
│   │   ├── __init__.py          # create_app() — app factory
│   │   ├── config.py            # Пути, расширения, load/save settings
│   │   ├── database.py          # SQLite sync + async engine, schema
│   │   ├── models.py            # SQLAlchemy ORM (12 моделей)
│   │   ├── auth.py              # require_auth/require_admin Depends
│   │   ├── helpers.py           # Логирование (ANSI), path_safety
│   │   ├── i18n.py              # LOCALE dict (EN/RU), _t(), inject_i18n()
│   │   ├── plugins.py           # init_plugins() — bridge к PluginManager
│   │   ├── state.py             # Централизованный mutable state (settings, scan_progress, caches)
│   │   ├── routes/              # 12 FastAPI APIRouter модулей
│   │   ├── services/            # Бизнес-логика (booru_client, thumbnail, etc.)
│   │   └── tasks/               # Фоновые задачи (scan, content_search)
│   ├── backends/                # API клиенты (Rule34, Danbooru, JoyReactor)
│   ├── plugins/                 # Plugin system (BasePlugin + PluginManager)
│   ├── credential_store.py      # Хранилище ключей API (keyring / plain text)
│   ├── alembic/                 # Миграции БД
│   ├── alembic.ini              # Alembic config
│   └── legacy/
│       └── web_app.py               # ЛЕГАСИ: Flask монолит (~7900 строк)
├── static/
│   ├── vue/                     # Vue 3 SPA (lightbox + content-search)
│   ├── legacy/                  # Vanilla JS (остальной UI)
│   ├── css/                     # CSS файлы (7 файлов)
│   ├── fonts/                   # IBM Plex Sans, Unbounded (woff2)
│   ├── lib/                     # Three.js, Chart.js
│   └── dist/                    # Vite build output (lightbox.js)
├── templates/                   # Jinja2 шаблоны (12 файлов)
├── tests/                       # Pytest (conftest + 2 тест-файла)
├── packaging/aur/               # AUR PKGBUILD
├── pyproject.toml               # uv, ruff, pytest, basedpyright, alembic
├── mediavault.spec              # PyInstaller spec
└── requirements.txt             # pip fallback
```

## ГДЕ ИСКАТЬ

| Задача | Файл(ы) |
|--------|---------|
| App factory, роуты | `src/app/__init__.py` (create_app), `src/app/routes/*.py` (12 модулей) |
| ORM модели | `src/app/models.py` — File, Comic, User, TagCategory, TagAlias + 7 more |
| Состояние, кеши | `src/app/state.py` — settings, scan_progress, thumb_regen, api_cache, md5_cache, credential_store |
| БД: sync + async, поиск | `src/app/database.py` — get_db(), find_file_in_db(), _relocate_or_clean(), async_engine |
| Auth Depends | `src/app/auth.py` — require_auth(), require_admin(), _admin_required() |
| Конфиг, пути, хэши | `src/app/config.py` — _DB_PATH, _safe_media_path(), compute_md5(), HTTP_TIMEOUT_* constants |
| i18n | `src/app/i18n.py` — LOCALE dict (~670 ключей EN/RU) |
| Логирование | `src/app/helpers.py` — log_debug/info/error + ANSI цвета |
| Плагины | `src/plugins/interface.py` (BasePlugin), `src/plugins/__init__.py` (PluginManager) |
| API ключи | `src/credential_store.py` — CredentialStore (keyring/plain) |
| External APIs | `src/backends/api_raw.py` — booru clients; `src/backends/joyreactor/` |
| Thumbnail generation | `src/app/services/thumbnail.py` — _get_thumbnail(), _regen_all_thumbnails(), _compute_dhash() |
| Vue lightbox | `static/vue/src/components/Lightbox.vue` (1673 строки) |
| Vue content-search | `static/vue/src/components/ContentSearch.vue` (1631 строка) |
| Vue entry | `static/vue/src/main.ts` — Lightbox singleton + conditional mount |
| Legacy JS | `static/legacy/` — shared/, content/, mediavault/, tagfetch/ |
| Legacy lightbox | `static/legacy/shared/gallery/lightbox.ts` → заменён Vue-компонентом |
| Тесты | `tests/conftest.py`, `tests/test_smoke.py`, `tests/test_lightbox_api.py` |

## КАРТА API

### Страницы (GET) — `src/app/routes/pages.py`
| Маршрут | Шаблон | Описание |
|---------|--------|----------|
| `/` | `home.html` | Главная |
| `/login` | `login.html` | Логин |
| `/mediavault/gallery` | `shared/gallery.html` | Галерея MV |
| `/mediavault/comics` | `shared/comics-list.html` | Комиксы MV |
| `/mediavault/view` | `shared/view.html` | Просмотр MV |
| `/content-mgmt/search` | `content-search.html` | CM поиск (Vue ContentSearch) |
| `/content-mgmt/tags-auto` | `tagfetch/auto.html` | Авто-теги |
| `/content-mgmt/tags-manual` | `tagfetch/manual.html` | Ручные теги |
| `/content-mgmt/tags-manage` | `content-mgmt/tags.html` | Управление тегами |
| `/content-mgmt/comics-tags` | — | Drag-n-drop теги комиксов |
| `/content-mgmt/comics-edit` | — | Редактор комиксов |
| `/admin` | `admin/admin.html` | Админ-панель |

### API (JSON) — разбит по 12 router-модулям
| Router | Маршруты | Описание |
|--------|----------|----------|
| `auth` | `/api/login`, `/api/logout`, `/api/auth_status`, `/api/set_password` | Аутентификация |
| `admin` | `/api/admin/users`, `/api/admin/dashboard`, `/api/admin/plugins`, `/api/scan_*` | Админ |
| `media` | `/api/gallery`, `/api/browse`, `/api/thumbnail`, `/api/fileinfo`, `/api/similar` | Медиа |
| `tags` | `/api/tags`, `/api/tags/bulk`, `/api/tags/autocomplete`, `/api/tags/resolve` | Теги |
| `tagfetch` | `/api/auto_status`, `/api/categories`, `/api/auto_scan`, `/api/comics/auto-tagfetch*` | Tagfetch |
| `content_search` | `/api/content-mgmt/search`, `/api/content-mgmt/search/download*` | Контент-поиск |
| `comics` | `/api/comics/list`, `/api/comics/add`, `/api/comics/delete`, `/api/comics/update` | Комиксы |
| `db_mgmt` | `/api/export_db`, `/api/import_db`, `/api/clear_*`, `/api/regenerate_thumbnails*` | Управление БД |
| `dedup` | `/api/deduplicate`, `/api/rehash`, `/api/find-duplicates`, `/api/remove-duplicates` | Дубликаты |
| `misc` | `/api/settings`, `/api/nhentai/search`, `/api/theme` | Разное |
| `realtime` | `/api/scan-progress` (SSE) | Прогресс сканирования |
| `pages` | Страницы (GET) | HTML рендер |

## КОНВЕНЦИИ

### Бэкенд (FastAPI)
- **App factory:** `create_app()` в `src/app/__init__.py` — единственный способ создания приложения
- **Router регистрация:** Создай APIRouter в `src/app/routes/`, зарегистрируй в `create_app()`
- **Auth:** `Depends(require_auth)` / `Depends(require_admin)` — async Depends
- **Sync auth (legacy):** `_admin_required(request)` / `_auth_required(request)` — возвращает None или JSONResponse
- **БД sync:** `get_db()` → `sqlite3.Connection` (WAL + busy_timeout=30000)
- **БД async:** `async_engine` + `get_async_session()` → AsyncSession (aiosqlite)
- **Логирование:** `log_debug/info/error()` + ANSI цвета через `helpers.py`
- **Пароли:** Werkzeug `generate_password_hash`/`check_password_hash`

### Бэкенд (Legacy Flask — `legacy/web_app.py`)
- **НЕ ДОБАВЛЯТЬ новые роуты в legacy/web_app.py** — только в `src/app/routes/`
- Flask роуты дублируются: часть API работает через Flask, часть через FastAPI
- `_web()` / `_wa()` — lazy imports для доступа к состоянию legacy/web_app.py

### Фронтенд
- **Vue 3 (новое):** `static/vue/src/` — lightbox + content-search компоненты
- **Legacy JS:** `static/legacy/` — vanilla JS для gallery, comics, tagfetch, admin
- **CSS:** 7 файлов в `static/css/`, порядок: base → content/admin/tagfetch → mediavault
- **i18n:** `_i18nData` (legacy) / `LOCALE` dict (backend), ключи в `src/app/i18n.py`
- **Иконки:** `SiteIcons.getIcon()` в `static/legacy/shared/icons.js` — inline SVG
- **Mobile:** Нет `window.innerWidth` в JS. `.desktop-only` через CSS media query

### CSS
- `.action-btn` — `border-radius:8px; inline-flex; SVG+text`
- `focus-visible` через `box-shadow`, не `outline`
- `!important` — только в `mediavault.css`

## АНТИПАТТЕРНЫ

- **Lightbox без try-catch** — всегда оборачивай `window.Lb.open()` и `.close()`
- **Пустые `catch(e) {}`** — запрещены
- **CSS `!important`** — только в `mediavault.css` (есть нарушения вне файла)
- **`MobileSearch.register()`** — бросает "is not a function", обёрнуто в try-catch
- **gallery-dl** — только CLI субпроцесс (Kemono/Coomer), не Python API
- **`DROP TABLE`** — запрещено, используй `DELETE FROM` + `VACUUM`

## КОМАНДЫ

```bash
# Запуск (рекомендуемый)
uv run python src/run.py                          # FastAPI + Granian, :5050
uv run python src/run.py --debug                  # Debug mode (1 воркер)

# Запуск (legacy Flask)
venv/bin/python src/legacy/web_app.py                    # Flask, :5050
venv/bin/python src/legacy/web_app.py --debug

# Тесты
uv run pytest tests/ -v                           # Pytest
cd static/vue && npx vitest run                   # Vue unit tests
cd static/vue && npx playwright test              # Vue e2e tests

# Линтинг
uv run ruff check tests/                          # Ruff (только tests/)
uv run ruff format tests/

# Сборка Vue
cd static/vue && npm run build                    # → static/dist/lightbox.js

# Сборка бинарника
uv run pyinstaller mediavault.spec --clean --noconfirm

# Миграции БД
cd src && uv run alembic upgrade head
```

## ЗАВИСИМОСТИ

### Python (uv)
**Core:** FastAPI, SQLAlchemy 2.x (async), aiosqlite, Alembic, httpx, Pydantic, Granian
**Legacy:** Flask, Werkzeug, requests, Pillow, keyring, beautifulsoup4, lxml

### Frontend (npm)
**Vue 3:** vue, vue-router, PrimeVue, Tailwind CSS v4, masonry-layout
**Dev:** Vite, Vitest, Playwright, vue-tsc, TypeScript 5.7

### Системные
FFmpeg (миниатюры видео), python3-keyring (опционально)

## ДАННЫЕ

| Данные | Путь |
|--------|------|
| SQLite БД | `~/.local/share/MediaVault/MediaVaultDataBase.db` |
| Настройки | `~/.config/MediaVault/settings.json` |
| Плагины | `{DB_DIR}/plugins/` |
| Debug log | `~/.local/share/MediaVault/mediavault.log` |

## ПРАВИЛА

- **Коммиты на русском** — коммиты пишем на русском языке
- **Универсальность плагинов** — код не должен упоминать конкретные плагины
- **Новые роуты → `src/app/routes/`** — не в `legacy/web_app.py`
- **Ruff enforcing** — только в `tests/`, `src/` исключён (legacy)

## ТЕХДОЛГ

1. **Монолит `legacy/web_app.py` ~7900 строк** — dual-mode Flask/FastAPI, миграция идёт
2. **conftest.py на Flask** — тесты используют Flask test client, не FastAPI TestClient
3. **Legacy JS без сборки** — vanilla JS + TS без bundler (кроме Vue)
4. **Дублирование lightbox** — legacy `lightbox.ts` + Vue `Lightbox.vue` сосуществуют
5. **`!important` violations** — использования вне `mediavault.css`
6. **Пустые `catch(e) {}` блоки** — 20+ по всему legacy JS
7. **Vue lightbox: 1673 строки** — монолитный компонент, нужен split
