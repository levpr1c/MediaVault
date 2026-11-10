# src/alembic/ — владелец схемы

Alembic — ЕДИНСТВЕННЫЙ владелец схемы здесь: `metadata.create_all()` нет нигде в `src/`. 7 `.py` в git
/ 534 LOC (добавка — ревизия `9f2c4a1b7e3d`, при первом замере была не в git).
Счётчики по `git ls-files`; `versions/` свёрнут сюда, без отдельного файла.

## СТРУКТУРА

```
alembic/
├── env.py           # 72 — URL builder + online/offline runners
├── script.py.mako   # 28 — `alembic revision` template, NOT the house style
├── README           # 1 — stock boilerplate, carries no information
└── versions/        # 354 — 5 tracked revisions, one linear chain
```

Цепочка, без ветвей и merge-ревизий: `61d7cb7f61ee` базовая → `9129b98e22d4` metrics_history →
`8ab4e405b4a9` роли/права → `c7e3a9f1b2d4` 6 перф-индексов → `2b9efd46e0e3` TOTP 2FA →
`9f2c4a1b7e3d` source_site → `7b3e5d2a91c4` sessions → `c4a8e1f7d2b6` trash → `e3a7c9d12f80`
search_watermarks → `a4d8f1c67b02` totp replay guard → `b3f7d9c21e45` ix_comic_pages_file_path →
`d4f1a8c93b57` post_date/post_id → `f1a7c3d90e42` **artist_feeds (HEAD)**. Ревизия `9f2c4a1b7e3d`
до 2026-10-16 была **НЕ В GIT** (чистый чекаут раньше останавливался на `2b9efd46e0e3`); сейчас
закоммичены все, значит HEAD и свежий клон согласованы.

## ГДЕ ИСКАТЬ

| Ищем | Где |
|---|---|
| DDL `files` (11 таблиц) · `width`/`height INTEGER DEFAULT 0` | `versions/61d7cb7f61ee_baseline_schema.py:55-71`, `:62-63` |
| Гарды ALTER content_rating/content_class/source_site · `idx_files_phash` | тот же файл `:157-162`, `:165` |
| `_has_column()`: SQLAlchemy 2.0 удалил `Inspector.has_column` | `:37-39` (копия на `versions/9f2c4a1b7e3d:60-62`) |
| DDL `metrics_history` · его downgrade `DROP TABLE IF EXISTS` | `versions/9129b98e22d4:25-33`, `:37` |
| Старейший пользователь → `god`; downgrade маппит `god` → `admin` | `versions/8ab4e405b4a9:37-40`, `:48-51` |
| 6 create/drop `ix_*` · колонки TOTP · add/index/backfill source_site | `c7e3a9f1b2d4:30-35`, `:39-44` · `2b9efd46e0e3:32-37` · `9f2c4a1b7e3d:73-97`, `:100-108` |
| `from app.models import Base`, ЕДИНСТВЕННЫЙ runtime-импорт `app.models` | `env.py:8` |
| `MEDIAVAULT_ALEMBIC_DB_PATH` · fallback `_DB_PATH` · `target_metadata` | `env.py:23`, `:22`, `:15` |
| `asyncio.run()` (почему вызывающим нужен поток) · пропуск `fileConfig` · `render_as_batch` | `env.py:66`, `:12-13`, `:35`, `:46` |
| `prepend_sys_path = .` · мёртвый placeholder `sqlalchemy.url` | `../alembic.ini:21`, `:89` |

## СОГЛАШЕНИЯ

- **Ревизии пишутся руками, никогда autogenerate.** `versions/2b9efd46e0e3:12-15`: живые БД расходятся с `models.py`, autogenerate выдаёт шум.
- **Каждая добавка под гардом.** Базовая ревизия и `versions/9f2c4a1b7e3d` сначала тестируют `_has_column`/`_has_index`. `batch_alter_table` + `add_column` на существующей колонке бросает `OperationalError: duplicate column name` (проверено на этом Alembic, не выведено), значит НЕ идемпотентно, вопреки заявлению «идемпотентно» на `versions/2b9efd46e0e3:15`; у той ревизии и у `versions/8ab4e405b4a9:33-34` гарда нет.
- **`IF NOT EXISTS` для базового DDL.** Идемпотентно, но не ALTERит существующую таблицу — поэтому застампованная старая БД никогда не получает поздних колонок.
- **Импорты приложения только за `try/except ImportError` + локальный fallback** (`versions/9f2c4a1b7e3d:28-50`); жёсткий импорт приложения ломает offline render.
- **Docstring — changelog** (`Revision ID`/`Revises`/`Create Date`, затем «почему», не «что»). После `alembic revision` тело правится руками: `script.py.mako:8,16-18` эмитит `typing.Sequence`/`Union`, все 6 ревизий используют `collections.abc.Sequence` + `str | Sequence[str] | None`.
- **`print()` здесь санкционирован** (`versions/9f2c4a1b7e3d:94`): alembic владеет stdout этого запуска.

## АНТИ-ПАТТЕРНЫ (ЭТОТ ПРОЕКТ)

| Никогда | Потому что |
|---|---|
| `metadata.create_all()`, или любой DDL в `models.py`/`database.py` | Ноль попаданий в `src/`. Схема — только Alembic |
| `DROP TABLE` на живых данных | Зачистки — DELETE + VACUUM. `downgrade()` может дропнуть то, что создал его собственный `upgrade()` (`versions/9129b98e22d4:37`, базовая `:177-178`) |
| Добавить head, не поправив приколотые тесты | Три сьюта хардкодят id/шаги: `tests/test_role_migration.py:25`, `tests/test_migration_source_site.py:30-31`, `tests/test_perf_indexes.py:153`, `:367` (`downgrade(cfg,'-10')` — счётчик ШАГОВ, растёт с каждым новым head выше `c7e3a9f1b2d4`), `:411` (`ver=='2b9efd46e0e3'`), `:419` (`ver=='9f2c4a1b7e3d'`). Последние два — по id и переживают новый head; шаговый ломается. Исключение — `tests/test_migrations.py:82`: `get_current_head()`, выживает |
| Гнать CLI из корня репозитория | `alembic.ini:21` — `prepend_sys_path = .` относительно каталога самого ini. Используйте `cwd=src` с `-c alembic.ini`, НЕ `-c src/alembic.ini` |
| Ретаргетировать БД через `alembic.ini:89` | Мёртвый placeholder. `env.py:23` — единственный канал: `MEDIAVAULT_ALEMBIC_DB_PATH`, иначе `app.config._DB_PATH` |
| Убрать `cfg.config_file_name = None` из in-process upgrade | Все 4 вызывающих его ставят (`app/__init__.py:149`, `app/routes/db_mgmt.py:110`, `tests/conftest.py:97`, `tests/test_perf_indexes.py:32`). `fileConfig(disable_existing_loggers=True)` в env.py тогда убивает логирование приложения всему процессу. Читайте `script_location` ПЕРВЫМ — он мемоизирован (`app/__init__.py:144`, `app/routes/db_mgmt.py:109`) |

## КОМАНДЫ

```bash
cd src && uv run alembic -c alembic.ini upgrade head        # cwd=src is mandatory
cd src && uv run alembic -c alembic.ini heads               # one head, or you broke the chain
cd src && uv run alembic -c alembic.ini revision -m "add_x" # then hand-fix the generated body
uv run pytest tests/test_migrations.py tests/test_role_migration.py tests/test_perf_indexes.py \
          tests/test_migration_source_site.py -v
```

## ЗАМЕТКИ

- `down_revision` — ручной `str` во всех 6 файлах, и цепочку при импорте никто не валидирует: опечатка тихо создаёт второй head, а приложение ничего не апгрейдит.
- `versions/9f2c4a1b7e3d:7-10` — почему это отдельный домен: БД, застампованная на предыдущем head, никогда не перезапускает базовую, значит гарды ALTER базовой на ней не срабатывают.
- Docstring базовой ревизии ссылается на `database.py _ensure_db_schema()` (`:24`) и `scan.py:380/:598` (`:11-12`). Оба устарели: такой функции в `src/` нет нигде. Доверяйте DDL.
- `metrics_history` живая БЕЗ ORM-модели, значит `target_metadata` (`env.py:15`) её не видит, и autogenerate предложит создать её второй раз.
