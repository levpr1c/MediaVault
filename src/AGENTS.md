# src/ — process entry, packaging boundary, schema

`src/` is NOT an importable Python package: `pyproject.toml:51` sets `[tool.uv] package = false`.
So there is no `src.__init__`, no `src.` prefix anywhere, and pytest puts this directory on the path
with `pythonpath = ["src"]` (`pyproject.toml:85`). Every import in the tree is `from app import ...`.
Two files live at this level and only these two; everything else is delegated to a child directory.

## STRUCTURE

```
src/                              # 104 tracked .py / 23114 LOC, 11 subdirs (git ls-files)
├── run.py                        # 116 — the only entry point: flock, bind, Granian, exit
├── credential_store.py           # 121 — KeyringStore + plaintext fallback, nothing else
├── alembic.ini                   # 149 — Alembic config, lives here on purpose (see below)
├── alembic/                      # 6 .py / 426 — the ONLY schema owner
├── app/                          # 80 .py / 19274 — factory, routes, services, tasks + plugins.py
├── backends/                     # 12 .py / 2344 — site API clients
└── plugins/                      # 3 .py / 725 — BasePlugin ABC + PluginManager + AST guard
```

## WHERE TO LOOK

| Want | Where |
|---|---|
| `sys.path.insert()` that makes `app` importable from a bare `python src/run.py` | `run.py:14` |
| Docstring claims `workers=auto(cpu_count)` and advertises `--workers 4`: **both STALE** | `run.py:5`, `:7` |
| `--workers` parsed, then discarded; `workers = 1` hard-forced | `run.py:81-82`, `:91-92` |
| `--port` default 5050 · `--bind` default from `settings['deployment']` | `run.py:74`, `:60-68`, `:94-96` |
| Exclusive `flock` on `{DB_DIR}/.mediavault.lock`; `SystemExit(2)` on contention | `run.py:20`, `:100`, `:54` |
| Granian `Server('app:create_app', factory=True, workers=1)` | `run.py:106-115` |
| `keyring` import is optional (`_HAVE_KEYRING`); every method swallows exceptions | `credential_store.py:11-15`, `:33-37` |
| Credential store uses the sanctioned `log_*` facade, not stdlib `logging` | `credential_store.py:9` |
| `script_location = %(here)s/alembic` · `prepend_sys_path = .` | `alembic.ini:8`, `:21` |
| `sqlalchemy.url` is a dead placeholder, never read | `alembic.ini:89` |
| `package = false` · `pythonpath` · coverage always on | `pyproject.toml:51`, `:85`, `:90` |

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
- **Logging surfaces are split by directory, deliberately.** `app/` and `credential_store.py` use the
  `log_*` facade; `backends/joyreactor/` uses stdlib `logger.*` (legacy). A new top-level module picks
  `log_*`, which means importing `app.helpers` from here is correct.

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

- Only two env vars CONFIGURE the app: `VAULT_PASSWORD`, read once in
  `app/__init__.py:358`, and `MEDIAVAULT_ALEMBIC_DB_PATH`, read in `alembic/env.py:23`. Neither is a
  general config mechanism — but the process environment is not otherwise sealed: `app/config.py:98-100`
  honours `NO_PROXY`/`no_proxy`, `app/services/thumbnail.py:71` reads `FONTCONFIG_PATH`, and
  `app/config.py:83` copies all of `os.environ`.
- `run.py:5` and `run.py:7` document a multi-worker CLI that no longer exists. The `:91-92` discard is
  the truth; if you ever re-enable workers, that lock logic and the docstring both have to change.
- `credential_store.py` has no test-visible fallback class: the plaintext path is just "keyring absent,
  read `settings.json`". Treat it as a silent downgrade, and never assume a secret was stored safely.
- `src/app/AGENTS.md`, `src/backends/AGENTS.md`, `src/app/routes/AGENTS.md` and the two remaining
  `src/app/*` files own their directories. Schema questions belong to `src/alembic/AGENTS.md`, HTTP to
  `src/app/routes/AGENTS.md`, and neither is restated here.
- Measured 2026-10-16 at `e7e60de` + the 13 commits that committed the dirty tree (the earlier 2026-10-02
  pass cited `7704f5d`, 22 commits behind). The tree is clean now, so these counts are `git ls-files`
  AND `find` at once — including the head revision
  `alembic/versions/9f2c4a1b7e3d_add_source_site.py`, which was untracked when it was first measured and
  used to be excluded.
- **This file is NOT git-ignored any more.** `.gitignore:53` lists only `templates/AGENTS.md`; the
  `src/AGENTS.md` entry was removed on 2026-10-03 (see `.gitignore:50-51`), and this file is tracked
  now, exactly like its 18 sibling KBs. Edit it in place like any other KB.