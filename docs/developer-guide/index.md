# Руководство разработчика

Внутреннее устройство MediaVault: архитектура, API, база данных, фронтенд, конвенции.

## Разделы

- [Архитектура](architecture.md) — слои, запуск, app factory
- [Карта API](api-map.md) — 13 роутеров, ~120 эндпоинтов
- [База данных](models.md) — ORM-модели, миграции Alembic
- [Фронтенд](frontend.md) — Vue 3 + legacy JS, сборка Vite
- [Тестирование](testing.md) — pytest, Vitest, Playwright
- [Конвенции](conventions.md) — стиль, антипаттерны, правила
- [Разработка плагинов](plugins-dev.md) — BasePlugin, PluginManager
- [Сборка и релиз](build.md) — фронтенд, AUR, миграции БД

## Быстрый обзор структуры

```
MediaVault/
├── src/
│   ├── run.py                   # Granian ASGI → create_app() (bind 127.0.0.1:5050)
│   ├── app/                     # FastAPI: create_app(), routes/, services/, tasks/
│   ├── backends/                # API-клиенты: api_raw.py + joyreactor/
│   ├── plugins/                 # BasePlugin + PluginManager
│   ├── credential_store.py      # API-ключи: Secret Service (keyring) / plain text
│   └── alembic/                 # Миграции БД
├── static/
│   ├── vue/                     # Vue 3: Lightbox (split), ContentSearch, admin/
│   ├── legacy/                  # Vanilla JS (gallery, comics, tagfetch)
│   └── css/ fonts/ lib/ dist/   # CSS, шрифты, Three.js/Chart.js, Vite build
├── templates/                   # 17 Jinja2 шаблонов
├── tests/                       # Pytest: 9 файлов + conftest
└── pyproject.toml               # uv, ruff, pytest, basedpyright, alembic
```
