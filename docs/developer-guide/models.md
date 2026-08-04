# База данных

SQLite. Два уровня доступа: sync (`sqlite3`) и async (SQLAlchemy 2.x + aiosqlite).

## Модели

`src/app/models.py` — SQLAlchemy 2.x декларативные модели:

| Модель | Назначение |
|---|---|
| `File` | Медиа-файл: путь (PK), MD5, размер, тип, даты, теги, аспект |
| `Comic` | Комикс/подборка: имя, файлы, обложка |
| `User` | Пользователь: имя, password_hash (Werkzeug), роль |
| `TagCategory` | Категория тега: имя, цвет, порядок |
| `TagAlias` | Алиас тега: `alias` → канонический `name` |
| + 7 | Вспомогательные (кеш, прогресс, плагины и т.д.) |

> **Важно:** `File.path` — TEXT PRIMARY KEY. Колонки `id` у таблицы `files` **нет** (см. известные баги в `conventions.md`).

## Структура таблиц

```
files(path TEXT PK, md5, size, type, tags, ...)
comics(...)
users(username, password_hash, role, ...)
tag_categories(id, name, color, ...)
tag_aliases(alias, name, ...)
```

## Доступ sync

```python
from src.app.database import get_db

conn = get_db()   # sqlite3.Connection, WAL + busy_timeout=30000
rows = conn.execute("SELECT * FROM files LIMIT 10").fetchall()
```

## Доступ async

```python
from src.app.database import get_async_session

async with get_async_session() as session:
    result = await session.execute(...)
```

## Миграции (Alembic)

```bash
cd src && uv run alembic upgrade head   # применить
uv run alembic revision -m "описание"  # создать новую
```

- Начальная схема: `src/alembic/versions/cfe59c303402_initial_schema.py`
- При старте приложения `lifespan` автоматически выполняет `alembic upgrade head`
- **Запрещено `DROP TABLE`** — только `DELETE FROM` + `VACUUM`

## Расположение

`~/.local/share/MediaVault/MediaVaultDataBase.db` (см. `_DB_PATH` в `src/app/config.py`).

---

**Дальше:** [Конвенции](conventions.md).
