# src/alembic/ — владелец схемы

- 18 линейных ревизий в `versions/`; HEAD — `f1a7c3d90e42` (`add_artist_feeds`), её `down_revision` — `d4f1a8c93b57`.
- `env.py` импортирует `app.models` только ради `target_metadata`; ORM в рантайме не используется — все запросы в `src/app` это `sqlalchemy.text()`.
- Программный вызов из приложения cwd-независим (абсолютный ini + `%(here)s`), идёт в потоке (`env.py` зовёт `asyncio.run()`), не фатален при ошибке, перед `fileConfig` ставит `config_file_name = None`, чтобы не отключать логгеры приложения.
- CLI: `cd src && uv run alembic upgrade head` (либо `uv run alembic -c src/alembic.ini ...` с корректным `script_location`).
- `MEDIAVAULT_ALEMBIC_DB_PATH` — env-override пути к БД для миграций (ставится/снимается `routes/db_mgmt.py`).

## CONVENTIONS
- Только аддитивные миграции; **никогда** `DROP TABLE`; удаление данных — DELETE (+ VACUUM вручную/в обслуживании).
- Новую ревизию добавлять с `down_revision = <предыдущий head>`; не редактировать применённые ревизии.
- `metadata.create_all()` запрещён.

## ANTI-PATTERNS
- Не синхронизировать ORM-модели как рантайм-схему: они нужны Alembic для метаданных.
- Не ломать `env.py` порядок: `create_async_engine`/`asyncio.run()` и `fileConfig`-обход.
