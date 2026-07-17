# MediaVault — База знаний

**Ветка:** v1.4.5 | **Стек:** Flask SPA + Vanilla JS + SQLite

## ОБЗОР

Локальный веб-инструмент для сбора, тегирования и просмотра медиа с
поддержкой Rule34/Danbooru тегов, читалкой комиксов, галереей и лайтбоксом.
Три саб-приложения: MV (/mediavault/, read-only), CM (/content-mgmt/, admin),
Admin (/admin).

## СТРУКТУРА

```
MediaVault/
├── src/                          # Бэкенд: Flask (web_app.py ~7.9к строк)
│   ├── web_app.py                # 122+ роутов, SQLite, 7912 строк
│   ├── credential_store.py       # Хранилище ключей API (keyring / файл)
│   ├── plugins/                  # Система плагинов (interface + manager)
│   └── backends/                 # Бэкенды: api_raw.py + gallerydl.py
├── static/
│   ├── shared/                   # Общие JS модули (17 файлов)
│   │   ├── utils.js              # Shared.* хелперы, _i18nData
│   │   ├── lightbox.js           # Lightbox класс (просмотрщик)
│   │   ├── grid-renderer.js      # HTML генераторы сеток
│   │   ├── icons.js              # SiteIcons.getIcon — inline SVG
│   │   ├── gallery/gallery.js    # Галерея MV
│   │   └── comics/comics.js      # CRUD + рендер комиксов
│   ├── content/                   # CM SPA (8 файлов)
│   │   ├── main.js               # SPA роутер + init
│   │   ├── content-search.js     # Поиск по R34/Dan/NH/EH
│   │   └── comics-tags.js        # Drag-n-drop теги комиксов
│   ├── admin/admin.js            # Админка: 7 секций
│   ├── mediavault/               # MV галерея (mediavault.js, api.js, db.js)
│   ├── css/                      # 8 CSS файлов
│   └── fonts/                    # Шрифты (IBM Plex Sans, Unbounded)
├── templates/                    # 17+ Jinja2 шаблонов
│   ├── base.html                 # Базовый шаблон
│   └── shared/                   # Переиспользуемые partials
├── docs/                         # Документация
├── test.py                       # CLI тестер (975 строк)
├── packaging/aur/                # AUR PKGBUILD
└── requirements.txt              # Python зависимости
```

## ГДЕ ИСКАТЬ

| Задача | Файл(ы) | Ключевые символы |
|--------|---------|-------------------|
| Роуты, API, БД | `src/web_app.py` | 122+ роутов, SQLite WAL |
| Хранилище ключей | `src/credential_store.py` | `CredentialStore`, keyring/plain |
| Галерея MV | `static/mediavault/mediavault.js` | `MediaVault.init()` |
| Лайтбокс | `static/shared/lightbox.js` | `Lightbox` класс |
| CM: поиск контента | `static/content/content-search.js` | `doSearch()`, `showLightbox()` |
| CM: теги комиксов | `static/content/comics-tags.js` | `comicsTagsRender()` |
| CM: CRUD комиксов | `static/content/comics.js` | `comicsRender()`, `addComic()` |
| CM: роутинг SPA | `static/content/main.js` | `init()`, `loadSection()` |
| Админка | `static/admin/admin.js` | `AdminDashboard.init()`, 7 секций |
| Общие утилиты | `static/shared/utils.js` | `Shared.*`, `_i18nData` |
| Иконки | `static/shared/icons.js` | `SiteIcons.getIcon` |
| Базовый шаблон | `templates/base.html` | `{% block content %}`, `{% block scripts %}` |
| Тесты | `test.py` | CLI тестер (12 групп проверок) |

## КАРТА API (бэкенд)

### Страницы (GET)
| Маршрут | Функция | Описание |
|---------|---------|----------|
| `/` | `index()` | Главная |
| `/mediavault/gallery` | `mediavault_gallery_route()` | Галерея MV |
| `/mediavault/comics` | `mediavault_comics_route()` | Комиксы MV |
| `/mediavault/view` | `mediavault_view_route()` | Просмотр MV |
| `/content-mgmt/search` | `content_search_page()` | CM поиск |
| `/content-mgmt/comics-tags` | `comics_tags_page()` | CM теги комиксов |
| `/content-mgmt/comics-edit` | `content_mgmt_comics_edit()` | CM редактор комиксов |
| `/content-mgmt/tags-auto` | `content_mgmt_tags_auto()` | CM авто-теги |
| `/content-mgmt/tags-manual` | `content_mgmt_tags_manual()` | CM ручные теги |
| `/content-mgmt/tags-manage` | `content_mgmt_tags_manage()` | CM управление тегами |
| `/admin` | `admin_panel()` | Панель администратора |
| `/settings` | `settings_page()` | Настройки |
| `/popular-tags` | `popular_tags_route()` | Популярные теги |
| `/login` | `login_page()` | Логин |

### API (JSON)
| Маршрут | Описание |
|---------|----------|
| `GET /api/gallery` | Данные галереи |
| `GET /api/media` | Медиа-файлы |
| `GET /api/thumbnail` | Миниатюры |
| `GET /api/fileinfo` | Информация о файле |
| `GET /api/browse` | Навигация по папкам |
| `GET/POST /api/categories` | Категории тегов |
| `GET/POST /api/settings` | Настройки |
| `POST /api/login` / `logout` | Аутентификация |
| `POST /api/scan_folder` | Сканирование папки |
| `GET /api/scan_status` | Статус сканирования |
| `POST /api/tags` / `tags/bulk` | Тегирование |
| `GET /api/tags/autocomplete` | Автодополнение тегов |
| `POST /api/comics/*` | CRUD комиксов |
| `GET /api/content-mgmt/search` | Поиск контента (R34/Dan/NH/EH + плагины) |
| `POST /api/content-mgmt/search/download` | Скачивание |
| `POST /api/content-mgmt/search/download-manga` | Скачивание манги NHentai |
| `POST /api/rehash` | Перехеширование |
| `POST /api/find-duplicates` / `remove-duplicates` | Дубликаты |
| `GET /api/export_db` / `POST /api/import_db` | Экспорт/импорт БД |
| `GET /api/admin/users` + CRUD | Управление пользователями |
| `GET /api/admin/plugin-credentials` | Credential schema плагинов |

## КОНВЕНЦИИ

### Бэкенд
- **Порядок декораторов:** `@app.route` → `@admin_required` → `@api_error_handler`
- **Ошибки API:** 403 JSON (`@admin_required`), 401 JSON (`@auth_required`), 500 JSON (`@api_error_handler`)
- **Логирование:** `log_debug()`/`log_info()`/`log_error()` с ANSI цветами
- **БД:** SQLite WAL + `busy_timeout=5000`. **Нет `DROP TABLE`** — `DELETE FROM` или `VACUUM`
- **Пароли:** Werkzeug `generate_password_hash`/`check_password_hash`

### Фронтенд
- **ES модули:** `{% block content %}` рендерится до `{% block scripts %}`
- **Mobile:** Нет `window.innerWidth` в JS. `.desktop-only` скрыт через CSS media query
- **Иконки:** Только inline SVG (никаких emoji). `SiteIcons.getIcon`
- **i18n:** `_i18nData` глобальная переменная, ключи в `src/web_app.py` (LOCALE dict)

### CSS
- `.action-btn` — стандартизирован: `border-radius:8px; inline-flex; SVG+text`
- `focus-visible` через `box-shadow`, не `outline`
- Порядок CSS: `shared.css` → (content, admin, tagfetch, settings) → `mediavault.css` (последний)
- `!important` — только в `mediavault.css`

## АНТИПАТТЕРНЫ

- **Lightbox без try-catch** — всегда оборачивай `new Lightbox()` и `.close()` (глючит если закрыть до открытия)
- **Пустые catch блоки** — `catch(e) {}` запрещены
- **gallery-dl как Python API** — только CLI субпроцесс (для Kemono/Coomer; основные бэкены используют Python API)
- **CSS `!important`** — только в `mediavault.css` (есть 21 нарушение вне mediavault.css)
- **`MobileSearch.register()`** — бросает "is not a function", обёрнуто в try-catch

## КОМАНДЫ

```bash
venv/bin/python src/web_app.py                   # Запуск на :5050
venv/bin/python src/web_app.py --debug            # С авто-перезагрузкой
venv/bin/python test.py                           # Все проверки
venv/bin/python test.py --check py/js/css         # Выборочные
venv/bin/python test.py --fix                     # Починить LOCALE ключи
venv/bin/pyinstaller mediavault.spec --clean --noconfirm  # Бинарник
```

## ЗАВИСИМОСТИ

### Python
Flask, requests, Pillow, keyring, SecretStorage, beautifulsoup4, lxml

### Системные
FFmpeg (миниатюры видео), python3-keyring (опционально)

## ЗАМЕТКИ

- `MobileSearch.register()` кидает "is not a function" — обёрнуто в try-catch
- Дубликаты LOCALE значений: `navAdmin`/`userRoleAdmin` → "Admin" и др.
- Нет pytest, ruff, flake8, CI/CD, Docker. Весь тест — `test.py`
- Админка: 7 секций (Users, Database, API Keys, Scan, Mount, Plugins)
- Content Search: unified API с `tags_by_category` для цветных категорий тегов
- NHentai manga download: скачивает все страницы в `Downloads/nhentai/{gid}/`
- Три саб-приложения: MV (read-only), CM (admin), Admin
- **v1.4.5:** Плагины — plugin_type (search/gallery/both), gallery_type (manga/single), plugin credentials на странице API Keys
- **v2 миграция:** `docs/TECH-STACK-REVIEW.md` планирует Hono + Svelte 5 + Bun

## ПРАВИЛА

- **Коммиты на русском:** коммиты пишем на русском языке
- **Универсальность плагинов:** при работе с плагинами код должен быть универсальным и не упоминать названия конкретных плагинов в коде MediaVault

## ТЕХДОЛГ

1. **Монолит `web_app.py` ~7900 строк** — все роуты, БД, бизнес-логика в одном файле
2. **Нет тестов** — нет pytest, unittest, jest. Весь тест — кастомный `test.py`
3. **Vanilla JS без сборки** — ES модули грузятся напрямую, нет TypeScript
4. **Дублирование `comics.js`** — в `shared/comics/` и `content/comics.js`
5. **Нет WebSocket** — прогресс через SSE
6. **`!important` violations** — 21 использование вне `mediavault.css`
7. **Пустые `catch(e) {}` блоки** — 20+ по всему JS-фронтенду
