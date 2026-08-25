# Архитектура

## Слои

```
┌─────────────────────────────────────────────────┐
│  Granian (ASGI, Rust) — src/run.py              │
│  bind 127.0.0.1:5050, 1 воркер                  │
└───────────────────────┬─────────────────────────┘
                        │
┌───────────────────────▼─────────────────────────┐
│  FastAPI — src/app/__init__.py: create_app()     │
│  • 15 APIRouter из routes/ (импорты внутри       │
│    функции — против circular imports)            │
│  • lifespan: backup → alembic upgrade head       │
│  • глобальные exception handlers: JSON для /api/ │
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
- `src/app/tasks/metrics_snapshot.py` — периодический снапшот метрик (запускается в lifespan)
- Запуск — `spawn_task()` из `src/app/state.py`: fire-and-forget с сильными ссылками (защита от GC)

## Производительность

Блок оптимизаций, разгружающих event loop и БД.

### Разблокировка event loop

Все блокирующие операции в async-роутах обёрнуты в `asyncio.to_thread`, чтобы не останавливать цикл событий:

- обход ФС при relocate (`_walk_find`), листинг каталогов (`/api/browse`), DNS-resolve для SSRF-проверок
- генерация миниатюр (`get_thumbnail`), чтение размеров картинки (`/api/fileinfo`), подсчёт MD5
- в `lifespan`: бэкап БД и `alembic upgrade head`

### TTL-кешы

Реализация: `src/app/services/cache.py` — `TTLCache`, dict-совместимый кеш с инъекцией часов (детерминенные тесты).

| Кеш | TTL | Назначение |
|---|---|---|
| `state.api_cache` | ~5 мин (`DEFAULT_TTL_SECONDS`) | ответы внешних API |
| `state.md5_cache` | ~5 мин | MD5-хеши файлов |
| `tag_read_cache` | `TAG_READ_CACHE_TTL` | горячие теговые чтения; сброс через `invalidate_tag_read_caches()` |
| browse-кеш | `BROWSE_CACHE_TTL` = 300 c | статусы листинга `/api/browse` |

В отличие от прежних безлимитных dict'ов записи вытесняются по времени — память больше не растёт вместе с аптаймом.

### Индексы БД

Миграция `c7e3a9f1b2d4_add_performance_indexes` добавляет:

| Индекс | Таблица | Под что |
|---|---|---|
| `ix_files_path` | files | выборка по пути, пагинация галереи |
| `ix_files_name` | files | поиск по имени (`q`) |
| `ix_files_folder_type_mtime` | files | фильтр папки + сортировки newest/oldest |
| `ix_tag_category_members_tag_name` | tag_category_members | категории тегов |
| `ix_comic_pages_comic_id` | comic_pages | страницы комикса |
| `ix_file_tags_path` | file_tags | теги файла |

Плюс `idx_files_phash` из baseline-миграции (похожие файлы).

### Мемоизация настроек

`load_settings()` в `src/app/config.py` кеширует словарь настроек и инвалидирует кеш по mtime файла + TTL. Частые чтения настроек на каждый запрос больше не бьют по диску; `save_settings()` сбрасывает кеш при записи.

## Внешние API

| Сервис | Модуль | Тип |
|---|---|---|
| Rule34 / Danbooru | `src/backends/api_raw.py` | REST/JSON |
| NHentai | `src/backends/api_raw.py` | REST/JSON |
| E-Hentai | `src/backends/api_raw.py` | REST/JSON |
| JoyReactor | `src/backends/joyreactor/` | GraphQL |

## Кеши

Детали и TTL — в разделе [Производительность](#event-loop) выше.

- Потокобезопасность: asyncio-замки (после миграции с threading), исключения — `scan_progress_lock` (threading, для sync-потребителей)

---

**Дальше:** [Карта API](api-map.md), [База данных](models.md).
