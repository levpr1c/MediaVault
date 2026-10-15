# src/alembic/ — schema owner

Alembic is the ONLY schema owner here: `metadata.create_all()` occurs nowhere in `src/`. 7 tracked
`.py` / 534 LOC (the addition is the `9f2c4a1b7e3d` revision, untracked when first measured).
Counts are `git ls-files`-based; `versions/` is folded in here, no file of its own.

## STRUCTURE

```
alembic/
├── env.py           # 72 — URL builder + online/offline runners
├── script.py.mako   # 28 — `alembic revision` template, NOT the house style
├── README           # 1 — stock boilerplate, carries no information
└── versions/        # 354 — 5 tracked revisions, one linear chain
```

Chain, no branches and no merge revisions: `61d7cb7f61ee` baseline → `9129b98e22d4` metrics_history →
`8ab4e405b4a9` roles/permissions → `c7e3a9f1b2d4` 6 perf indexes → `2b9efd46e0e3` TOTP 2FA →
`9f2c4a1b7e3d` source_site. That head was **UNTRACKED** until 2026-10-16 (a clean checkout used to stop
at `2b9efd46e0e3`); it is committed now, so HEAD and a fresh clone agree.

## WHERE TO LOOK

| Want | Where |
|---|---|
| `files` DDL (11 tables) · `width`/`height INTEGER DEFAULT 0` | `versions/61d7cb7f61ee_baseline_schema.py:55-71`, `:62-63` |
| Guarded ALTERs content_rating/content_class/source_site · `idx_files_phash` | same file `:157-162`, `:165` |
| `_has_column()`: SQLAlchemy 2.0 removed `Inspector.has_column` | `:37-39` (copy at `versions/9f2c4a1b7e3d:60-62`) |
| `metrics_history` DDL · its `DROP TABLE IF EXISTS` downgrade | `versions/9129b98e22d4:25-33`, `:37` |
| Oldest user → `god`; downgrade maps `god` → `admin` | `versions/8ab4e405b4a9:37-40`, `:48-51` |
| 6 `ix_*` create/drop · TOTP cols · source_site add/index/backfill | `c7e3a9f1b2d4:30-35`, `:39-44` · `2b9efd46e0e3:32-37` · `9f2c4a1b7e3d:73-97`, `:100-108` |
| `from app.models import Base`, the ONLY runtime import of `app.models` | `env.py:8` |
| `MEDIAVAULT_ALEMBIC_DB_PATH` · `_DB_PATH` fallback · `target_metadata` | `env.py:23`, `:22`, `:15` |
| `asyncio.run()` (why callers need a thread) · `fileConfig` skip · `render_as_batch` | `env.py:66`, `:12-13`, `:35`, `:46` |
| `prepend_sys_path = .` · dead `sqlalchemy.url` placeholder | `../alembic.ini:21`, `:89` |

## CONVENTIONS

- **Hand-write revisions, never autogenerate.** `versions/2b9efd46e0e3:12-15`: live DBs diverge from `models.py`, autogenerate emits noise.
- **Guard every add.** Baseline and `versions/9f2c4a1b7e3d` test `_has_column`/`_has_index` first. `batch_alter_table` + `add_column` on an existing column raises `OperationalError: duplicate column name` (verified against this Alembic, not inferred), so it is NOT idempotent despite `versions/2b9efd46e0e3:15` claiming "идемпотентно"; that revision and `versions/8ab4e405b4a9:33-34` carry no guard.
- **`IF NOT EXISTS` for baseline DDL.** Idempotent, but it does not ALTER an existing table, which is why an old stamped DB never gains later columns.
- **App imports only behind `try/except ImportError` + local fallback** (`versions/9f2c4a1b7e3d:28-50`); a hard app import breaks the offline render.
- **Docstring is the changelog** (`Revision ID`/`Revises`/`Create Date`, then why-not-what). After `alembic revision`, hand-fix the body: `script.py.mako:8,16-18` emits `typing.Sequence`/`Union`, all 6 revisions use `collections.abc.Sequence` + `str | Sequence[str] | None`.
- **`print()` is sanctioned here** (`versions/9f2c4a1b7e3d:94`): alembic owns stdout for the run.

## ANTI-PATTERNS (THIS PROJECT)

| Never | Because |
|---|---|
| `metadata.create_all()`, or any DDL in `models.py`/`database.py` | Zero hits in `src/`. Schema is Alembic only |
| `DROP TABLE` on live data | Wipes are DELETE + VACUUM. A `downgrade()` may drop what its own `upgrade()` created (`versions/9129b98e22d4:37`, baseline `:177-178`) |
| Add a head without fixing the pinned tests | 4 suites hardcode ids: `tests/test_role_migration.py:25`, `tests/test_migration_source_site.py:30-31`, `tests/test_perf_indexes.py:153`, `:367` (`downgrade(cfg,'-3')`), `:411` (`ver=='2b9efd46e0e3'`), `:419` (`ver=='9f2c4a1b7e3d'`). A new head forces `-4` and moves both targets. `tests/test_migrations.py:82` is the exception: `get_current_head()`, survives |
| Run the CLI from the repo root | `alembic.ini:21` is `prepend_sys_path = .` against the ini's own directory. Use `cwd=src` with `-c alembic.ini`, NOT `-c src/alembic.ini` |
| Retarget the DB via `alembic.ini:89` | Dead placeholder. `env.py:23` is the only channel: `MEDIAVAULT_ALEMBIC_DB_PATH`, else `app.config._DB_PATH` |
| Drop `cfg.config_file_name = None` from an in-process upgrade | All 4 callers set it (`app/__init__.py:149`, `app/routes/db_mgmt.py:110`, `tests/conftest.py:97`, `tests/test_perf_indexes.py:32`). env.py's `fileConfig(disable_existing_loggers=True)` then kills app logging for the whole process. Read `script_location` FIRST, it is memoised (`app/__init__.py:144`, `app/routes/db_mgmt.py:109`) |

## COMMANDS

```bash
cd src && uv run alembic -c alembic.ini upgrade head        # cwd=src is mandatory
cd src && uv run alembic -c alembic.ini heads               # one head, or you broke the chain
cd src && uv run alembic -c alembic.ini revision -m "add_x" # then hand-fix the generated body
uv run pytest tests/test_migrations.py tests/test_role_migration.py tests/test_perf_indexes.py \
          tests/test_migration_source_site.py -v
```

## NOTES

- `down_revision` is a hand-typed `str` in all 6 files and nothing validates the chain at import: a typo silently creates a second head and the app upgrades nothing.
- `versions/9f2c4a1b7e3d:7-10` is why this is its own domain: a DB stamped at the previous head never re-runs the baseline, so the baseline's guarded ALTERs never fire on it.
- The baseline docstring cites `database.py _ensure_db_schema()` (`:24`) and `scan.py:380/:598` (`:11-12`). Both stale: that function exists nowhere in `src/`. Trust the DDL.
- `metrics_history` is live with NO ORM model, so `target_metadata` (`env.py:15`) cannot see it and autogenerate would propose creating it a second time.