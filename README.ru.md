# MediaVault

[![EN](https://img.shields.io/badge/lang-EN-blue.svg)](README.md)
[![CI](https://github.com/levpr1c/MediaVault/actions/workflows/ci.yml/badge.svg)](https://github.com/levpr1c/MediaVault/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**MediaVault** — локальное self-hosted веб-приложение для сбора, тегирования, упорядочивания и просмотра медиа: картинок, видео, комиксов и манги. Приложение сканирует папки с медиа, находит теги для файлов на booru-сайтах (Rule34, Danbooru, Yandere, JoyReactor и других) и показывает всё в едином SPA-интерфейсе с галереей, поиском, каталогом комиксов и полноэкранным лайтбоксом.

Проект рассчитан на одного владельца / домашний сервер: база данных и настройки лежат локально, облачных зависимостей нет.

## Возможности

| Раздел | Что умеет |
|---|---|
| **Галерея** | Obsidian-стена (row-major masonry), поиск по тегам с booru-подсказками, сайдбар тегов текущей страницы, сортировка, фильтры папок/сайтов/типа, плотность и стиль карточек, пагинация |
| **Лайтбокс** | Полноэкранный просмотр с зумом/pinch, навигацией, слайдшоу, полноэкранным режимом, скачиванием, панелью тегов по категориям, выбором тегов для поиска по галерее/сайтам, редактированием тегов для админа |
| **Комиксы** | Каталог с обложками, фильтром языка, поиском и сортировкой; читалка в режимах ленты и лайтбокса; экспорт/импорт метаданных |
| **Поиск MediaVault** | Единый поиск по booru-источникам с цветными категориями тегов, фильтром AI-метаданных, отправкой в галерею / скачиванием с индексацией тегов |
| **Новое** | Лента новых постов выбранных авторов/источников, очередь скачивания и история |
| **Загрузка** | Поэтапная загрузка нескольких файлов с локальным предпросмотром, выбором источника/тегов и обработкой дублей |
| **Теги** | Категории с цветами (artist, copyright, character, general, meta), авто-теги (`photo`, `video`, `gif`, `animated`, `sound`), теги соотношения сторон, массовое тегирование |
| **Tagfetch** | Ручной и автоматический поиск тегов по MD5 на поддерживаемых booru, прогресс через SSE и очередь повторов |
| **SFW / NSFW** | Локальные WD-теггер и NudeNet-классификатор, авто- и ручная классификация, SFW-маска в галерее/комиксах/поиске |
| **Тип контента** | Классификация art / photo / comic с результатом по файлу и fallback |
| **Дубли / корзина** | Поиск дублей по перцептивному хешу, безопасное удаление в `.mv-trash` с восстановлением и автоочисткой |
| **Хранилище** | Опциональная разблокировка/блокировка Cryptomator-хранилища (Docker-профили `host-mount` и `in-container`) |
| **Админка / настройки** | Пользователи и права ролей, TOTP 2FA, API-ключи, бэкап/восстановление БД, инструменты метаданных/миниатюр, метрики, настройки |
| **Интерфейс** | Тёмная/светлая Obsidian-тема, единые токены темы всех SPA, адаптив под десктоп/телефон, RU/EN i18n, поддержка reduced-motion |

## Стек

| Слой | Технологии |
|---|---|
| Сервер | Python 3.13 (≥3.11.5), FastAPI / Starlette, Granian (один Rust ASGI воркер) |
| База данных | SQLite (WAL) + SQLAlchemy 2 async + aiosqlite + миграции Alembic |
| HTTP | httpx (прокси/SSRF-пиннинг), парсеры BeautifulSoup/lxml |
| Фронтенд | Vue 3.5 + TypeScript + Vite 8 + Bun, Pinia, Vue Router, vue-i18n, motion-v |
| Стили | CSS-переменные с единым каноническим файлом цветов для всех SPA (`static/vue/src/shared/theme/theme.css`) |
| Миниатюры | AVIF для картинок (Pillow) и кадров видео (FFmpeg) |
| AI (опционально) | ONNX Runtime + NumPy для SFW, art/real и модельных тегов (`uv sync --extra tagger`) |
| Тесты | pytest + pytest-asyncio; Vitest + happy-dom; Playwright e2e |

## Быстрый старт

### Из исходников (рекомендуется)

Нужны: [uv](https://docs.astral.sh/uv/), Python 3.11.5+ (рекомендуется 3.13), Bun 1.4.5+, FFmpeg.

```bash
git clone https://github.com/levpr1c/MediaVault.git
cd MediaVault
uv sync
# опционально AI-функции:
# uv sync --extra tagger
cd static/vue && bun install --frozen-lockfile && bun run build && cd ../..
uv run python src/run.py
# → http://localhost:5050
```

При первом запуске открой `http://localhost:5050/setup`, создай аккаунт владельца и укажи папку с медиа. Сервер работает в один Granian-воркер и держит lock-файл, чтобы два экземпляра не использовали одну БД одновременно.

Опционально: `ffmpeg` для миниатюр/проб видео; Secret Service (GNOME Keyring / KDE Wallet) для шифрованного хранения API-ключей — иначе ключи лежат в `settings.json` с ограниченными правами. Debian/Ubuntu: `sudo apt install ffmpeg python3-keyring`.

### Docker

```bash
mkdir -p secrets
cp secrets/mediavault.env.example secrets/mediavault.env
chmod 600 secrets/mediavault.env
docker compose up -d --build
# → http://localhost:5050
```

Профиль по умолчанию `host-mount` монтирует уже разблокированную папку медиа, БД и конфиг. Опциональный профиль `in-container` монтирует зашифрованное Cryptomator-хранилище и разблокирует его внутри контейнера (`docker compose --profile in-container up -d --build`; нужны `/dev/fuse` и `SYS_ADMIN`). Подробности и замечания по безопасности — в [DOCKER.md](DOCKER.md).

### AUR (Arch Linux)

```bash
yay -S mediavault-bin
# или
paru -S mediavault-bin
mediavault
```

## Документация

Документация — локальный сайт MkDocs Material, собираемый из `docs/`:

| Документ | О чём |
|---|---|
| [Руководство пользователя](docs/user-guide/index.md) | Галерея, лайтбокс, комиксы, теги, tagfetch, поиск, манга, админка, настройки |
| [Руководство разработчика](docs/developer-guide/index.md) | Архитектура, карта API, модели БД, фронтенд, тесты, гейты безопасности |
| [API reference](docs/api-reference/index.md) | HTTP API из docstring'ов маршрутов |
| [Быстрый старт](docs/quickstart.md) | Установка и первая настройка |
| [AGENTS.md](AGENTS.md) | Конвенции репозитория и заметки по архитектуре |

Локальная сборка/просмотр:

```bash
uv sync --only-group dev
uv run mkdocs serve -f docs/mkdocs.yml
# → http://localhost:8000
# production-сборка:
uv run mkdocs build -f docs/mkdocs.yml   # результат в ./site
```

## Структура проекта

```text
src/
  run.py                  # точка входа Granian (один воркер, lock-файл)
  app/                    # create_app, роутеры, сервисы, задачи, auth/CSRF, модели
  backends/               # API/скраперы источников (Rule34, Danbooru, …)
  sources/                # реестр источников
  alembic/                # миграции БД (Alembic — единственный владелец схемы)
templates/                # Jinja-шаблоны оболочек SPA
static/vue/               # Vue 3 + Vite SPA (gallery/search/comics/new/admin/content-mgmt/settings/portal)
  src/shared/theme/       # канонические цветовые токены всех SPA-сборок
docs/                     # документация MkDocs
packaging/                # AUR-пакет
Dockerfile, docker-compose.yml, DOCKER.md
tests/                    # pytest-тесты бэкенда; в static/vue — Vitest и Playwright
```

## Команды для разработки

```bash
# бэкенд
uv run python src/run.py
uv run pytest tests/ -q --no-header --no-cov
uv run ruff check tests/

# фронтенд
cd static/vue
bun run type-check
bunx vitest run
bun run build
bun run test:e2e        # нужен запущенный сервер на :5050

# документация
uv run mkdocs build -f docs/mkdocs.yml
```

GitHub Actions workflows в `.github/workflows/`:

- `ci.yml` — lockfile/lint/тесты бэкенда, audit/type-check/тесты/сборка фронтенда, сборка Docker-образа;
- `docker.yml` — сборка контейнера и публикация в GHCR при push/tag (PR собираются без push);
- `docs.yml` — сборка локального сайта документации и выгрузка артефактом (без GitHub Pages).

## Где лежат данные

| Данные | Путь по умолчанию |
|---|---|
| База данных (файлы, теги, комиксы, сессии, метрики) | `~/.local/share/MediaVault/MediaVaultDataBase.db` |
| Настройки, API-ключи, ключ сессии | `~/.config/MediaVault/settings.json`, `session.key` |
| Лог / бэкапы | `~/.local/share/MediaVault/mediavault.log`, `db_backup/` |
| Папка медиа | задаётся в `/setup`; файлы, загрузки и `.mv-trash` лежат внутри неё |

Полезные переменные окружения: `MEDIAVAULT_ALEMBIC_DB_PATH`, `MEDIAVAULT_LOG_LEVEL`, `VAULT_PASSWORD`; Docker Compose дополнительно поддерживает `MV_MEDIA_DIR`, `MV_DATA_DIR`, `MV_CONFIG_DIR`, `MV_PORT`, `MV_DEPLOYMENT`.

## Безопасность

- Авторизация: серверная сессия + CSRF double-submit (`X-CSRF-Token` на mutating `/api/*`), роли `god/admin/moderator/user`, опциональная TOTP 2FA.
- Сервер слушает `127.0.0.1`, если не указано иное. Не публикуй порт 5050 напрямую в интернет без TLS/reverse proxy.
- API-ключи хранятся в `settings.json` (0600) и опционально в системной связке; не коммить `secrets/mediavault.env` и файлы настроек.
- Пути к медиа проверяются на containment; исходящие HTTP-запросы проходят SSRF-защиту и опциональный прокси.
- AI-функции ставятся отдельным extra; без них приложение корректно откатывается на теговые эвристики.

## Лицензия

MIT — см. [LICENSE](LICENSE). Copyright (c) 2026 MediaVault Contributors.
