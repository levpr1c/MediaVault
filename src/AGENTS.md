# src/ — process entry, packaging boundary, schema

`src/` is NOT an importable Python package: `pyproject.toml:65` sets `[tool.uv] package = false`.
So there is no `src.__init__`, no `src.` prefix anywhere, and pytest puts this directory on the path
with `pythonpath = ["src"]` (`pyproject.toml:99`). Every import in the tree is `from app import ...`.
Two `.py` files live at this level and only these two; everything else is delegated to a child directory.

## STRUCTURE

```
src/                              # 162 tracked .py / 41926 LOC, 4 dirs below src/ (git ls-files
                                  #   + wc -l, re-measured 2026-11-29; был 107 / 23284 на 2026-11-04)
├── run.py                        # 134 — the only entry point: flock, bind, Granian, exit
├── credential_store.py           # 123 — KeyringStore + plaintext fallback, nothing else
├── alembic.ini                   # 149 — Alembic config, lives here on purpose (see below)
├── alembic/                      # 19 .py / 1366 — the ONLY schema owner (env.py + 18 revisions)
├── app/                          # 110 .py / 35878 — factory, routes, services, tasks
├── backends/                     # 29 .py / 4165 — site API clients
└── sources/                      # 2 .py / 260 — frozen source registry (replaced plugin discovery)
                                  # слагаемые: 257 (два корневых) + 1366 + 35878 + 4165 + 260 = 41926
```

### The plugin loader was DELETED (pass 2c, 2026-11-04)
`src/plugins/` (`interface.py` BasePlugin ABC, `__init__.py` PluginManager, `security.py` AST guard
+ SHA-256 manifest) and `src/app/plugins.py` are gone, together with the two `app.state` attributes
they populated (the plugin manager and the loaded-plugins map) and the `init_plugins()` call in
`create_app()`. No plugin was ever installed: the manager was always `None`, every consumer already
guarded the lookup with `getattr(..., None)`, and the admin Plugins View had been deleted from the
frontend in `ebfd80d`, so the whole path was dead in production. Site identity now comes from
`sources/` (`from sources import get, is_comics`), and the plugin-only admin endpoints
(`/api/admin/plugins`, `/api/admin/plugins/{name}/toggle`, `/api/admin/plugin-credentials`) are gone.
The persisted settings keys `plugins_enabled`, `plugins_hashes` and `plugin_credentials` were
deliberately LEFT in `config.py` / `settings_ops.py` / the redaction tuple: removing a persisted key
is a data decision, not that pass's. `plugins_enabled` and `plugins_hashes` are now unread;
`plugin_credentials` is still written through `apply_settings_update` and redacted in `misc.py`.
```

## WHERE TO LOOK

| Want | Where |
|---|---|
| `sys.path.insert()` that makes `app` importable from a bare `python src/run.py` | `run.py:14` |
| Docstring claims `workers=auto(cpu_count)` and advertises `--workers 4`: **both STALE** | `run.py:5`, `:7` |
| `--workers` parsed, then discarded; `workers = 1` hard-forced | `run.py:90-91`, `:105-106` |
| `--port` default 5050 · `--bind` default from `settings['deployment']` | `run.py:83`, `:84`, `:66-73`, `:110` |
| Exclusive `flock` on `{DB_DIR}/.mediavault.lock`; `SystemExit(2)` on contention | `run.py:51-53`, `:60` |
| Granian `Server('app:create_app', factory=True, workers=1)` | `run.py:120-124` |
| `keyring` import is optional (`_HAVE_KEYRING`); every method swallows exceptions | `credential_store.py:14-17`, `:26-44` |
| Credential store logs through `get_logger(__name__)`, never stdlib `logging` | `credential_store.py:9-11` |
| `script_location = %(here)s/alembic` · `prepend_sys_path = .` | `alembic.ini:8`, `:21` |
| `sqlalchemy.url` is a dead placeholder, never read | `alembic.ini:89` |
| `package = false` · `pythonpath` · coverage always on | `pyproject.toml:65`, `:99`, `:104` |

## CONVENTIONS

- **This directory owns process lifecycle and nothing else.** No route, no service, no SQL, no ORM
  model lives here. If a change needs one, it goes in a child; `app/` already has a subdirectory for
  every kind of work.
- **`run.py` is the single bootstrap path.** `app:create_app` is handed to Granian as a factory
  string, so the app is constructed inside the server worker, not at import of `run.py`.
- **`alembic.ini` stays inside `src/`.** `prepend_sys_path = .` resolves against the ini's own
  directory, so `python -c "import app"` works only when cwd is `src/`. Moving the ini breaks the CLI
  without touching a single migration.
- **Credentials are opt-in hardening, never encryption.** `KeyringStore` needs the `keyring` package;
  without it every secret is plaintext in `settings.json`. `os.chmod 0600` on that file is
  best-effort and silently skipped on non-POSIX.
- **One logging stack, no per-directory dialects.** `app/`, `backends/` (joyreactor included) and
  `credential_store.py` all use `from app.logging_setup import get_logger`; `logger.*` survives nowhere.
  The `log_*` facade left in `app/helpers.py` is a shim for `tagfetch_*` only — do not pick it for a new
  module (`tests/test_logging_migration.py` fails if a migrated module imports it).

## ANTI-PATTERNS (THIS PROJECT)

- **Never** add `src/__init__.py` or install `src` as a package. `package = false` and the
  `from app import ...` idiom depend on `src/` being a plain path root.
- **Never** let `--workers` take effect. Two workers open two engines on one SQLite file and diverge
  in WAL state; `run.py:20-38` exists because `:5050` allows `SO_REUSEPORT` co-bind, so the second
  instance starts silently. The lock file is the guard, the worker count is the mitigation.
- **Never** touch `alembic.ini:89` or add a second config file. Migration DB redirection goes through
  `MEDIAVAULT_ALEMBIC_DB_PATH` only (see `src/alembic/AGENTS.md`).
- **Never** run the alembic CLI from the repo root: `cwd=src` with `-c alembic.ini`, not
  `-c src/alembic.ini`. See `src/alembic/AGENTS.md` for the full schema rules.
- **Never** reorder `tests/conftest.py` imports. `app/database.py` builds the async engine at import
  time (`database.py:57-61`); conftest pre-registers a patched `app.config` via `importlib` before any
  app import can happen, and the sequence is load-bearing.
- **Never** put a credential in code, an env var, or a new store. There is no encryption layer to add
  to; either the OS keyring holds it or `settings.json` does.

## COMMANDS

```bash
uv run python src/run.py                 # :5050, exclusive flock, SystemExit(2) if already running
uv run python src/run.py --port 8080 --debug
cd src && uv run alembic -c alembic.ini upgrade head    # cwd=src, see src/alembic/AGENTS.md
uv run pytest tests/ -q                  # coverage is on by addopts; nothing forbids --no-cov
uv run ruff check tests/                 # CI lint scope is tests/ only, src/ is not gated
```

## NOTES

- Three env vars CONFIGURE the app: `VAULT_PASSWORD`, read once in
  `app/__init__.py:453`, `MEDIAVAULT_ALEMBIC_DB_PATH`, read in `alembic/env.py:23`, and
  `MEDIAVAULT_LOG_LEVEL`, written by `run.py:102` on `--debug` and read in
  `app/logging_setup.py:292` / `:333` (it is the only knob for log verbosity). None is a
  general config mechanism — but the process environment is not otherwise sealed: `app/config.py:116-122`
  reads `ALL_PROXY`/`HTTPS_PROXY`/`HTTP_PROXY` in any case (`NO_PROXY` is honoured through httpx
  `trust_env`, see `_ensure_no_proxy_default` `:125`), and `app/services/thumbnail.py:203` sets
  `FONTCONFIG_PATH` for the ffmpeg subprocess. `app/config.py:83` does NOT copy `os.environ` — that
  earlier line pointed at `API_DELAY`.
- `run.py:5` and `run.py:7` document a multi-worker CLI that no longer exists. The `:105-106` discard is
  the truth; if you ever re-enable workers, that lock logic and the docstring both have to change.
- `credential_store.py` has no test-visible fallback class: the plaintext path is just "keyring absent,
  read `settings.json`". Treat it as a silent downgrade, and never assume a secret was stored safely.
- `src/app/AGENTS.md`, `src/backends/AGENTS.md`, `src/app/routes/AGENTS.md` and the two remaining
  `src/app/*` files own their directories. Schema questions belong to `src/alembic/AGENTS.md`, HTTP to
  `src/app/routes/AGENTS.md`, and neither is restated here.
- Measured 2026-11-29 with `git ls-files` + `wc -l` on a tree whose only dirty entry is an untracked
  `plugins/` directory, so the counts are `git ls-files` AND `find` at once: **162 `.py` / 41926 LOC**
  across 4 subdirectories, and every one of the 18 Alembic revisions is tracked. The previous figures
  (107 / 23284, 11 dirs, 6 revisions — the 2026-11-04 pass; before it 2026-10-02 at `7704f5d`) predate
  the security, SFW and comics-reader work and the twelve migrations that came with it.
- **This file is NOT git-ignored any more.** `.gitignore:53` lists only `templates/AGENTS.md`; the
  `src/AGENTS.md` entry was removed on 2026-10-03 (see `.gitignore:50-51`), and this file is tracked
  now, exactly like its sibling KBs — **17 tracked `AGENTS.md` in the repo, this one and 16 nested**
  (`src/plugins/AGENTS.md` and the `views/gallery-v2` KB went with their directories; no KB covers
  `src/sources/` yet). Edit it in place like any other KB.