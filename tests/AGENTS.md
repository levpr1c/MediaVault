# tests/

## OVERVIEW

* pytest backend suite, flat, no subpackages.
* **Tracked (`git ls-files tests/`) = 111 files / 21654 LOC: 109 `.py` (107 `test_*.py`) + this file + one `.css` fixture.** Re-measured 2026-11-04 after pass 2c removed `test_plugins_security.py` and `test_admin_vue_sources.py` (both plugin-only subjects); the `.py` count still ROSE from the 2026-10-16 figure of 106 because other passes added files, so do not read the delta as this pass's. **2026-11-04, tag-aliases removal:** `tests/test_tag_aliases.py` (235, 4 endpoint suites) deleted with the feature, so the directory is now **111 `.py` / 22439 LOC on disk** (`find` + `wc -l`, includes this KB's sibling files but not the deleted one). Before the 2026-10-16 commit the same line read "62 files / 11590 LOC, 46 `.py` UNTRACKED", which is the number to expect again if the tree goes dirty. Any count that mixes the two states is wrong; say which one you mean.
* `tests/__init__.py` is 0 lines. `tests/conftest.py` is 183 lines.
* `tests/e2e/` holds ONLY `__fixtures__/home-freeze/portal.baseline.css`, zero specs. Real Playwright specs are in `static/vue/tests/e2e/`.
* `pyproject.toml:83-90`: `testpaths=["tests"]`, `pythonpath=["src"]`, `asyncio_mode="auto"`, `addopts="-v --tb=short --cov=src --cov-report=term-missing"`. Coverage unconditional, `--no-cov` forbidden. `[tool.coverage.run]` omits `src/run.py` and `src/alembic/*` (`pyproject.toml:95-98`). Imports read `from app import ...`.

## COMMANDS

* `uv run pytest tests/ -q` sequential, source of truth. **154s** measured 2026-10-03.
* `uv run pytest tests/ -q -n 8 -p xdist` parallel. **70s** measured 2026-10-03.
* `uv run pytest --collect-only -q -o addopts=""` count only, no coverage, 0.5s: **1128 collected**.
* xdist: each coverage worker eats 300 to 500 MB, so cap workers at 8 on a 12C/14GB box.

## FAILURE BASELINE (measured 2026-10-03, commit 7704f5d, dirty tree)

Sequential: **785 passed / 15 failed / 800**, 154.01s. `-n 8`: **795 passed / 5 failed / 800**, 70.40s.

DETERMINISTIC, 5. Fail in isolation. Do NOT chase as flakes:
* `tests/test_tagfetch_check_status.py`, all 4. `POST /api/check_status` is `Depends(require_auth)` at `src/app/routes/tagfetch.py:101`; the tests use the unauthenticated `client` fixture, so they get 401 and `assert resp.status_code == 200` blows up. Confirmed in isolation: 4x `assert 401 == 200`.
* `tests/test_vault.py::test_vault_settings_keys_accepted`. `tests/test_vault.py:67` asserts `st['cli_available'] is False`, but `cryptomator-cli` IS installed here. Confirmed in isolation: `assert True is False`.

ORDER-DEPENDENT, 10, pass in isolation, only fail inside the full run:
* `tests/test_security_fixes.py` thumbs x3: `test_thumbs_auth_ok`, `test_thumbs_unauth_denied`, `test_thumbs_zero_users_allowed` (FileNotFoundError, thumbs dir not populated yet).
* `tests/test_auto_scan_folders.py` x3 (`test_auto_scan_filters_by_folder`, `test_auto_scan_empty_folders_walks_all`, `test_auto_scan_root_select_all_walks_all`) and `tests/test_auto_scan_excludes_managed_galleries.py` x3 (all of it): `{'error':'no media dir'}` from a leaked `state.settings`.
* `tests/test_w5_7_download_matrix.py::test_device_pipe_open_for_user`: 423 Locked instead of 404.

Verified 2026-10-03: those 10 pass in isolation (`10 passed in 5.88s`) and the 5 above still fail (`5 failed in 2.18s`). The `-n 8` run this session failed ONLY the 5 deterministic ones, so the order-dependent set did NOT reproduce under xdist. Do not expect a stable xdist count. The only failing set that may vary is the order-dependent one; anything outside it is a real regression.

## SACRED ORDER in conftest.py

`src/app/database.py:57-61` builds the async engine at IMPORT time (`async_engine = create_async_engine(_build_async_db_url(), ...)`), so paths must be patched BEFORE any `app` import. Reorder and engine binding breaks; the suite goes red. `pyproject.toml:73` `per-file-ignores = {"tests/conftest.py" = ["E402"]}` exists precisely to permit this.
1. `:31-32` `tempfile.mkstemp` temp DB, `:34` `tempfile.mkdtemp` settings dir.
2. `:37-44` `importlib.util.spec_from_file_location` loads `src/app/config.py` DIRECTLY, bypassing `app.__init__`, registered as BOTH `sys.modules['app.config']` and `sys.modules['src.app.config']`.
3. `:47-50` patch `_DB_PATH`, `_DB_DIR`, `SETTINGS_DIR`, `SETTINGS_FILE`.
4. `:58-59` temp `media_dir` plus `thumbs/`.
5. `:67-68` only NOW `from app import create_app`; `:70-87` one module-level `_app = create_app(settings=_TEST_SETTINGS)`.
6. `:95-101` Alembic `upgrade head` (reads `script_location` before nulling `config_file_name`); `:104-110` raw `sqlite3` INSERT of `admin`/`admin123`; `:113` `_invalidate_users_cache()`.

## FIXTURES

* `app` (`:137`), `client` (`:143`, no auth), `auth_client` (`:150`, admin/admin123), `user_client` (`:160`, `regular`/`pass123`).
* ONE shared `_app` and ONE temp DB for the whole run. Tests are NOT isolated. Save/restore `state.settings` when mutating it; that leak is exactly what causes the auto_scan failures. `admin`/`admin123` is a temp-DB seed from raw SQL, NOT the e2e live-DB credential.

## WHERE TO LOOK

| File | Tests | Covers |
|---|---|---|
| `test_unauthorized_access.py` | 86 | Pins the static allow-list: `/static/favicon/favicon-dark.svg` returns 200 anonymously (`/static/css/*` и `/static/fonts/*` УДАЛЕНЫ 2026-11-15 вместе с `templates/base.html`; `/popular-tags` даёт анониму 404); `/static/dist/legacy`-эпохи больше нет (`static/legacy` удалён в `9a213de`), `/static/vue/src/main.ts` и `/static/lib/three.module.js` дают 404. Вторая половина гейта (что закрыто сессией) — `test_static_gate.py` |
| `test_security_fixes.py` | 65 | `_safe_media_path` (`src/app/config.py:291`) traversal, SSRF, thumbs auth, TOCTOU, error leaks, session-cookie flags, security headers. Imports the helper and `app.routes.media`: change one, change the other |
| `test_misc_remediation.py` | 18 | holds `test_settings_post_keeps_fromimport_references_live` (`:119`), the regression test for the in-place settings sync fix (`b7b37ff`) |
| ~~`test_plugins_security.py`~~ | — | удалён в pass 2c вместе с плагинной системой (AST guard + SHA-256 manifest + opt-in). `test_single_instance_lock.py` (2 tests) uses `tmp_path` only, never boots a server |

## ALEMBIC HEAD-PINNING

Adding a revision at HEAD breaks 3 suites; they hardcode revision ids or step counts.
* `tests/test_role_migration.py:25` `PREV_REV = '9129b98e22d4'`, used at `:140` — цель по id, новый head её не двигает.
* `tests/test_perf_indexes.py:367` `command.downgrade(cfg, '-11')` — ШАГИ, а не id: каждый новый head выше
  `c7e3a9f1b2d4` обязан увеличить это число (было `-9` до `f1a7c3d90e42`, `-10` до `a83f5d1c9e70`). `:413` / `:417` — по id
  (`9f2c4a1b7e3d`) и переживают новый head.
* `tests/test_migration_source_site.py` pins `2b9efd46e0e3` by id and downgrades to it by id — переживает.
* `tests/test_migrations.py:82` is the exception: it resolves `get_current_head()` and survives a new head.
* `tests/test_artist_feeds.py` держит `PREV_REV = 'd4f1a8c93b57'` как базу своей таблицы и тоже по id.

## CONVENTIONS

* `asyncio_mode=auto`, no marks or decorators. HTTP fakes: `httpx.MockTransport` + `monkeypatch` only. `unittest.mock`, `respx`, real HTTP all BANNED. DB reset is `DELETE` + `VACUUM`, NEVER `DROP TABLE`, it corrupts the shared temp DB.
* LINT SCOPE: CI (`.gitea/workflows/ci.yml:36`) runs `uv run ruff check tests/` and nothing else. `pyproject.toml:56-79`: `line-length=120`, `select=["E","F","W","I","UP","B","SIM"]`, `ignore=["E501","B008","SIM108"]`, `quote-style="single"`. Measured 2026-10-16: `tests/` = **0 errors** (`All checks passed!`) — the last two had been held for an owner decision since the previous pass and were fixed that day with `ruff check tests/ --fix`: `F401` unused `import json` at `tests/test_vault.py:7` and `W292` no newline at EOF at `tests/test_auto_scanned_paths.py:105`. `ruff check src/` is NOT in CI and reports **127 errors**, so it is not a gate.
* Tests-first zones, add a test before refactoring: `src/app/services/tag_extractor.py` (the `PluginManager` lifecycle entry is gone — the plugin system was deleted in pass 2c), and `src/app/tasks/{scan_full,scan_quick,tagfetch_gallery,content_search_manager,content_search_jr,tagfetch_comics_enrich}.py`. (`services/tag_resolver.py`, previously listed here, was deleted with the tag-aliases feature.) NOT all of tasks/: `scan.py`, `scan_helpers.py`, `metrics_snapshot.py`, `find_originals.py`, `tagfetch_comics.py`, `content_search_dl_file.py`, `content_search_dl_manga.py` ARE covered. `workers.py` is NOT a tests-first zone: `tests/test_workers.py` has 9 tests with a mocked `ProcessPoolExecutor`.

## ANTI-PATTERNS

* Reordering `conftest.py`. Breaks engine binding, whole suite red. Mutating `state.settings` without restore leaks into later tests.
* `DROP TABLE` in fixtures or tests. `unittest.mock`, `respx`, real network. Disabling coverage for speed, `addopts` is intentional.
* Fixing the 5 deterministic failures as a drive-by. They are not flakes, track separately. Adding `asyncio` marks is pure noise.
* Expecting the live DB or the Playwright suite here. That is `static/vue/tests/e2e/` (needs a running :5050 and a LIVE-DB account; its specs disagree with each other on credentials, `admin/admin` in `admin.spec.ts` vs `admin/adminadmin` in `bento-matrix.spec.ts`). Never reuse the pytest `admin/admin123` fixture credential against the live DB.