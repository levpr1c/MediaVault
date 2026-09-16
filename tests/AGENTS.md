# tests/

## OVERVIEW

* pytest backend suite. 35 files, ~269 tests, flat layout, no subdirs.
* `pythonpath=src`, `asyncio_mode=auto`. Import from `app.*` directly.
* Coverage ALWAYS on via `addopts`. No opt-out flag.
* Commands:
  * `uv run pytest tests/ -v`
  * `uv run pytest tests/test_x.py -v`
  * `uv run ruff check tests/` (CI lints `tests/` ONLY)

## WHERE TO LOOK

| File | Covers | Note |
|---|---|---|
| `conftest.py` | temp DB, app boot, fixtures | SACRED, read before touching anything |
| `test_security_fixes.py` | authz, path traversal, SSRF | 42 tests, paired with `routes/media.py` |
| `test_tagfetch_check_status.py` | tagfetch status endpoint | 4 PRE-EXISTING failures, don't chase |
| `test_*.py` (rest) | routes, tasks, plugins, tags | one file per surface, flat |
| `e2e/` (repo root, not here) | live-DB flows | different creds, don't mix |

## CONVENTIONS

* `conftest.py` order is load-bearing, engine is created at import:
  1. `tempfile` DB + media/cache dirs
  2. `importlib` load `config.py`
  3. patch `_DB_PATH`, `_DB_DIR`, `SETTINGS` BEFORE any `app` import
  4. `create_app()` then `alembic upgrade` on temp sqlite
  5. raw `INSERT` admin user (`admin` / `admin123`)
* Fixtures: `client` (no auth), `auth_client` (admin/admin123), `user_client`.
* Single shared `_app` + temp DB: NOT isolated. Save/restore `state.settings` when mutating.
* `asyncio_mode=auto`, no marks or decorators needed.
* HTTP fakes: `httpx.MockTransport` + `monkeypatch` only. Network forbidden.
* DB reset: `DELETE` + `VACUUM`. Never `DROP TABLE`.
* `test_security_fixes.py` changes MUST be paired with `src/app/routes/media.py`.
* `admin` / `admin123` here is temp-DB seed. Not same as e2e live-DB `admin` / `admin`.
* Tests-first zones (zero coverage, add before refactor):
  * `workers.py`, `tag_extractor.py`
  * `tag_resolver` remote loaders
  * `PluginManager` lifecycle
  * all `tasks/` functions

## ANTI-PATTERNS

* Reordering `conftest.py` imports. Breaks engine binding, whole suite red.
* `unittest.mock`, `respx`, real HTTP. Banned, use `MockTransport`.
* `DROP TABLE` in fixtures or tests. Corrupts shared temp DB.
* Mutating `state.settings` without restore. Leaks across tests.
* Adding `asyncio` marks or plugins. Already auto, just noise.
* Disabling coverage to go faster. `addopts` is intentional.
* Fixing the 4 `test_tagfetch_check_status.py` failures as drive-by. Pre-existing, track separately.
* Copying e2e creds or live-DB assumptions into unit tests.
