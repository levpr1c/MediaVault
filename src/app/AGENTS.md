# src/app — FastAPI app assembly

## OVERVIEW
App factory + lifespan + singletons + ORM; routes live in `routes/`, schema changes via Alembic only.

## WHERE TO LOOK

| Want | File:line |
|---|---|
| App factory, middleware, router mounting, exception handlers | `__init__.py:191` |
| Startup sequence (backup, migrate, seed, metrics) | `__init__.py:112` |
| Global singletons, fire-and-forget tasks | `state.py` |
| Paths, settings defaults, SSRF boundary | `config.py:186` |
| Engine, session, DB gate, file lookup helpers | `database.py` |
| ORM models (11 tables) | `models.py` |
| Auth idioms, open-access gate | `auth.py` |
| Logging helpers | `helpers.py` |
| EN/RU strings | `i18n.py` |
| Plugin wiring | `plugins.py` |
| HTTP endpoints | `routes/` |

## CONVENTIONS

- `create_app()` in `__init__.py:191`: sole entry point. 15 routers imported INSIDE factory to dodge circular imports.
- Middleware order fixed: auth-redirect, security-headers, metrics. Do not reorder; redirect must run first.
- Static mounts allow-list only: `css/dist/favicon/fonts/legacy` at `:379`, plugins at `:408`. No new mount without allow-list entry.
- Exception handlers return JSON for `/api/*`, HTML/templates elsewhere. Per-route errors shape `{'error': snake_string}`; global handlers only, no per-route try/except to HTML.
- Lifespan `:112`: backup, alembic upgrade (non-fatal, logs + continues), seed, metrics snapshot. No code after `yield` by design, see anti-patterns.
- `state.py`: all singletons here. `spawn_task()` is fire-and-forget with `_bg_tasks` set as GC guard; keep a ref or coroutine gets collected.
- `config.py`: canonical home for `META_TAGS`, `_norm_path`, `is_restricted_path`, `_DB_PATH`, `SETTINGS_FILE`, `_DEFAULT_SETTINGS`. `_safe_media_path()` at `:186` is the SSRF boundary, all media paths go through it.
- `database.py`: engine created at import. `_DBGate` serializes SQLite writes. Async session via `get_async_session()`; sync `get_db()` is DEPRECATED, do not use in new code.
- `models.py`: 11 ORM models. Never `metadata.create_all()` here; schema changes via `alembic/` migrations only.
- `auth.py`: dual idiom, async `Depends` for routes, sync `_check_*` inside service body. No-users state means open access, gate on `users` table empty, not on config flag.
- `helpers.py`: `log_*()` only. Sole logging facade for this package.
- `i18n.py`: 814-line `LOCALE` dict, EN/RU. Data/logic split is the target, keep new strings as flat keys, no nested logic.
- `plugins.py`: wiring only. `@api_error_handler` there is dead, real handlers live in `__init__.py`.

## ANTI-PATTERNS

- Shutdown section after lifespan `yield` (`__init__.py:188`): cancels `_bg_tasks`, awaits gather with 5s timeout, disposes `async_engine`. Vault teardown (SIGINT to cryptomator-cli + fusermount -u) lands here later. Keep order cancel→gather→dispose.
- Never import routers at module top in `__init__.py`: reintroduces circular imports. Keep inside `create_app()`.
- Never add static mounts outside allow-list: breaks path traversal guard in `_safe_media_path()`.
- Never use `print()` or stdlib `logging`/`logger.` in `src/app` (existing `plugins.py` violator is grandfathered, do not copy).
- Never duplicate `META_TAGS` / `_norm_path` / `is_restricted_path`: canonical home is `config.py`, import from there.
- Never duplicate `find_file_in_db` / `_relocate_or_clean` / `_get_tag_categories`: copies exist in `database.py` (older, no cache) — canonical is `services/media_helpers.py` (negative-cache + settings param). Fix at media_helpers, delete others.
- Never return `{'detail': ...}` from routes: contract is `{'error': snake_string}`.
- Never put schema DDL in `models.py`: Alembic owns schema.

## Commands

```bash
uv run python src/run.py
uv run pytest tests/
```
