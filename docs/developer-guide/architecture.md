# Архитектура

## Слои

```
┌─────────────────────────────────────────────────┐
│  Granian (ASGI, Rust) — src/run.py              │
│  bind :5050, 1 воркер                            │
└───────────────────────┬─────────────────────────┘
                        │
┌───────────────────────▼─────────────────────────┐
│  FastAPI — src/app/__init__.py: create_app()     │
│  • 13 APIRouter из routes/ (импорты внутри       │
│    функции — против circular imports)            │
│  • lifespan: alembic upgrade head + start_background_task │
│  • @api_error_handler для API-роутов             │
└───────────────────────┬─────────────────────────┘
                        │
        ┌───────────────┴───────────────┐
        ▼                               ▼
┌───────────────┐             ┌──────────────────┐
│ Services      │             │ State / Cache    │
│ src/app/      │             │ src/app/state.py │
│ services/     │             │ settings, scan_  │
│ booru_client  │             │ progress, api_   │
│ thumbnail     │             │ cache, md5_cache │
│ tag_resolver  │             └──────────────────┘
└───────┬───────┘
        ▼
┌───────────────────────────────────────────────┐
│ Backends — src/backends/                       │
│ api_raw.py (Rule34, Danbooru, NHentai, ...)    │
│ joyreactor/ (GraphQL no-login)                 │
└───────────────────────────────────────────────┘
```

## Запуск

```bash
uv run python src/run.py           # боевой режим, Granian
uv run python src/run.py --debug   # debug-логи, 1 воркер
```

`create_app()` — **единственный** способ создать приложение (app factory). Используется и в `src/run.py`, и в тестах.

## База данных (два доступа)

| Тип | Механизм | Файл |
|---|---|---|
| **sync** | `sqlite3.Connection` (WAL + busy_timeout=30000) | `get_db()` в `src/app/database.py` |
| **async** | `async_engine` + `AsyncSession` (aiosqlite) | `src/app/database.py` |

Схема — через SQLAlchemy 2.x модели + Alembic миграции. При старте `lifespan` выполняет `alembic upgrade head`.

## Фоновые задачи

- `src/app/tasks/scan.py` — сканирование media_dir (миниатюры, MD5, теги)
- `src/app/tasks/content_search.py` — скачивание с booru-сайтов
- Запускаются через `start_background_task()` (asyncio) — см. `src/app/helpers.py`/`state.py`

## Внешние API

| Сервис | Модуль | Тип |
|---|---|---|
| Rule34 / Danbooru | `src/backends/api_raw.py` | REST/JSON |
| NHentai | `src/backends/api_raw.py` | REST/JSON |
| E-Hentai | `src/backends/api_raw.py` | REST/JSON |
| JoyReactor | `src/backends/joyreactor/` | GraphQL |

## Кеши

- `state.api_cache` — кеш ответов внешних API
- `state.md5_cache` — кеш MD5-хешей файлов
- Потокобезопасность: asyncio-замки (после миграции с threading), исключения — `scan_progress_lock` (threading, для sync-потребителей)

---

**Дальше:** [Карта API](api-map.md), [База данных](models.md).
