# src/plugins/ — plugin loader and AST guard

## OVERVIEW
3 tracked `.py` / 725 LOC, 0 subdirs (`git ls-files`). `src/` is a path root (`package = false`),
so `plugins` is TOP-LEVEL: `from plugins import PluginManager` (`app/plugins.py:27`), called from
`create_app` via `src/app/plugins.py` (`app/__init__.py:448-449`).

```
src/plugins/                      # 3 tracked .py / 725 LOC (git ls-files)
├── __init__.py                   # 236 — PluginManager (discovery, guard call, exec)
├── interface.py                  # 151 — BasePlugin ABC + the plugin.json schema
└── security.py                   # 338 — AST filter + SHA-256 manifest
```

## TRUST MODEL — READ BEFORE WRITING ANYTHING HERE

- A plugin is arbitrary Python executed **in-process**: same uid, same memory, same SQLite file as
  MediaVault. It is not a lesser actor, it is the app. **TRUSTED CODE — never call the guard a
  safety net.**
- **The AST filter is a FILTER, NOT A SANDBOX** (`security.py:13-14`). It refuses dangerous NAMES it
  can see; what it cannot resolve statically becomes a warning that is logged, then ignored.
- `initialize(app)` (`interface.py:65`) hands over the LIVE `FastAPI` object: a plugin can add
  routes and middleware (defeating `_SecurityHeadersMiddleware`) and read `app.state.settings`
  with its credentials. The guard never inspects that.
- Startup-only, over `plugin.py` plus every sibling `.py`: no runtime supervision, no
  syscall filter, no memory limit. TOFU means whoever can write `settings.json` or the plugin folder
  deletes the `plugins_hashes` entry and resets trust (`app/plugins.py:54-58`).

## WHERE TO LOOK

| Want | Where |
|---|---|
| Guard runs on every `*.py`; hard violations refuse exec | `__init__.py:105-113`, refusal `:118-121` |
| Allowed roots = caller roots (`app/plugins.py:39`, `:77-95`) + the plugin's own folder | `__init__.py:102` |
| Plugin folder is `{DB_DIR}/plugins` · opt-in + TOFU gate | `app/plugins.py:32`, `:46-58` |
| Block sets: calls · attrs · getattr values · file-ops · import leaves | `security.py:49`, `:64`, `:70`, `:83`, `:99` |
| Import allow-list · `_path_allowed` · `scan_plugin_source` → `(hard, warnings)` | `security.py:29`, `:43`, `:210-216`, `:292-320` |
| `BasePlugin` ABC (3 abstract + 5 optional) · `plugin.json` contract | `interface.py:55`, `:8-48` |

## CONVENTIONS

- Logging uses the sanctioned `log_*` facade (`__init__.py:15`); the other two modules log nothing.
  New plugin code goes in the plugin folder: this is the loader, not a plugin host.
- Keep `scan_plugin_source` pure `source -> (hard, warnings)` — `tests/test_plugins_security.py`
  calls it directly. It checks files, not behaviour: aliases are resolved (`:149-163`) but paths are
  literal-only (`:166`).

## ANTI-PATTERNS (THIS PROJECT)

- **Never call `PluginManager.load_all()`** (`__init__.py:173`): zero callers repo-wide, and it
  bypasses BOTH the opt-in gate and the SHA-256 check, because those live in the caller
  (`app/plugins.py:46-58`), not in the loader. `unload_all()` (`:232`) is dead too, and the gate
  defaults OFF (`:46`) and must stay that way.
- **Never widen a block set hoping it closes the hole.** `getattr(o, 'ev' + 'al')`,
  `bytes.fromhex(...)`, `type.__getattribute__` walk past all five call/attr/import sets. Only a
  subprocess sandbox would help and none exists. Same for the import allow-lists: `subprocess`,
  `ctypes`, `importlib`, `pickle`, `marshal`, `dis`, `sqlite3`, `builtins` are excluded on purpose
  (`security.py:25-28`) and must stay that way.
- **Never assume a hash mismatch is recoverable.** The toggle endpoint (`routes/admin.py:627`)
  writes only `plugins_enabled` and nothing ever clears a `plugins_hashes` entry, so an edited
  plugin cannot be re-enabled without hand-editing `settings.json`.
- **Never hand a plugin anything narrower than the live `app`** — it breaks route registration.

## COMMANDS
```bash
uv run pytest tests/test_plugins_security.py -v   # 6 tests, the guard's only net; ruff lints tests/ only
```

## NOTES

- State lands on `app.state.plugins_loaded` / `plugin_manager` (`app/plugins.py:73-74`), pre-seeded
  to `None`/`{}` at `app/__init__.py:376-377`. One broad `except Exception` (`app/plugins.py:70`)
  means a broken plugin never fails the boot, only logs. `sys.modules[f"plugins.{name}"]` (`__init__.py:124`)
  is never removed, so a same-process reload leaves the old module shadowed.
