# PROJECT KNOWLEDGE BASE

**Generated:** 2026-08-09
**Commit:** 310338b
**Branch:** v1.4.7.2-vue-ts

## OVERVIEW
Local web tool (FastAPI + SQLAlchemy 2.x async + Granian; Vue 3 + TS + Vite + Tailwind v4; legacy vanilla JS) for collecting, tagging and viewing media with Rule34/Danbooru tag support, comics reader, gallery lightbox, plugin system. Three subapps: **MediaVault** (read-only gallery/comics), **Content Management** (tagging/tagfetch/content-search), **Admin Panel** (users, DB, API keys, plugins, metrics).

## STRUCTURE
```
MediaVault/
├── src/                 # ⚠ NOT a package: no src/__init__.py, [tool.uv] package=false
│   ├── run.py           # Granian entry: Server('app:create_app', factory=True); workers forced=1
│   ├── credential_store.py  # Keyring ↔ plain-text API-key storage
│   ├── alembic.ini + alembic/  # migrations INSIDE src/ → run from src/ cwd
│   ├── app/             # FastAPI package: create_app() + 14 routers + services/ + tasks/
│   ├── backends/        # external API clients: ApiRawBackend + JoyReactor GraphQL (2 clients)
│   └── plugins/         # BasePlugin ABC + PluginManager (mechanism only)
├── static/
│   ├── vue/             # Vue 3 source: 5 independent Vite builds (lightbox/admin/mediavault/content-mgmt/settings)
│   ├── legacy/          # vanilla JS UI, no bundler
│   ├── css/ fonts/ favicon/ lib/   # 6 CSS, woff2 fonts, vendored three.module.js
│   └── dist/            # ⚠ BUILD OUTPUT, gitignored — built on demand
├── templates/           # 16 Jinja2 files (base.html defines legacy script-load order)
├── tests/               # 21 pytest files + conftest.py, flat (no subdirs)
├── docs/                # MkDocs Material site (RU), mkdocstrings API ref
├── packaging/aur/       # PKGBUILD + .SRCINFO (mediavault-bin)
└── .gitea/workflows/    # ⚠ CI = Gitea Actions (NOT GitHub Actions)
```

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| App bootstrap | `src/app/__init__.py` | `create_app()` (352 lines), routers imported inside fn |
| HTTP endpoints | `src/app/routes/` | 14 routers, see `src/app/routes/AGENTS.md` |
| ORM models | `src/app/models.py` | 11 models (12 `class` incl. `Base`); schema = Alembic only |
| DB access | `src/app/database.py` | sync `get_db()` + async engine/session |
| Auth | `src/app/auth.py` | `require_auth`/`require_admin` Depends + sync helpers |
| External API clients | `src/backends/` | `backends.fetch_tags` dispatcher; JoyReactor = hand-wired |
| Plugin system | `src/plugins/` + `src/app/plugins.py` | mechanism vs wiring (enabled_map) |
| Background tasks | `src/app/tasks/` | scan, content-search downloads, metrics snapshot |
| Business logic | `src/app/services/` | booru_client, thumbnail, tag_resolver, metrics |
| App state | `src/app/state.py` | settings, scan_progress, api_cache, credential_store |
| Config paths/settings | `src/app/config.py` | `_DB_PATH`, `SETTINGS_FILE`, `_DEFAULT_SETTINGS` |
| i18n (backend) | `src/app/i18n.py` | LOCALE dict (~640 keys EN/RU) |
| i18n (frontend) | `static/vue/src/i18n/` | vue-i18n, locales/{en,ru}.json |
| Lightbox/ContentSearch | `static/vue/src/components/` | Vue singletons, see `static/vue/AGENTS.md` |
| Vue admin panel | `static/vue/src/admin/` | own build/router/store, see its AGENTS.md |
| Settings page | `static/vue/src/settings/` | standalone build (`vite.settings.config.ts`), own entry `settings.ts` + `style.css`; template does NOT extend base.html |
| Legacy UI | `static/legacy/` | vanilla JS, no bundler — load order in base.html |
| Page templates | `templates/` | Jinja2; admin.html does NOT extend base.html |
| Tests (Python) | `tests/` | conftest patches paths BEFORE importing app |
| Tests (Vue) | `static/vue/src/__tests__/` + `tests/e2e/` | vitest unit + playwright e2e |
| Docs | `docs/` | RU; must update in same commit as feature |
| Packaging | `packaging/aur/mediavault-bin/` | PKGBUILD, .SRCINFO |

## CODE MAP
> Entry chains (LSP/codegraph unavailable at generation; ground truth from source).

```
src/run.py (Granian)
  └─ app:create_app → auth_redirect_middleware → metrics middleware → SessionMiddleware
       → /static + /thumbs mounts → init_plugins → 14 include_router()
       → lifespan: db backup → alembic upgrade head → metrics-snapshot loop

templates/base.html (master layout)
  ├─ legacy <script> stack (logger → utils → api → grid → gallery → ... → init.js last)
  └─ /static/dist/lightbox.js  (main.ts: Lightbox singleton + #mv-content-search + #mv-settings)

Admin chain: routes/admin_vue.py:71 GET /admin
  └─ templates/admin.html (no base.html, no legacy JS)
       └─ /static/dist/admin/assets/admin.js (src/admin/admin.ts: AdminApp + Pinia + router)
```

| Symbol | Type | Location | Refs | Role |
|--------|------|----------|------|------|
| `create_app` | factory | `src/app/__init__.py` | run.py, conftest | whole app bootstrap |
| `fetch_tags/search_tags` | dispatch | `src/backends/__init__.py` | routes | backend registry entry |
| `PluginManager` | class | `src/plugins/__init__.py` | app/plugins.py | plugin discover/load |
| `BasePlugin` | ABC | `src/plugins/interface.py` | plugins | plugin contract |
| `window.Lb` | global | `static/vue/src/main.ts` | legacy + templates | lightbox open/close API |
| `Shared.*` | namespace | `static/legacy/shared/utils.js` | legacy | shared utilities |

## CONVENTIONS
- **Import model:** `sys.path.insert(0, src/)` (run.py) + pytest `pythonpath=["src"]` → imports are `from app import ...` / `from backends...` — NEVER `src.`-prefixed.
- **Alembic:** run from `src/` cwd (`cd src && alembic upgrade head`); URL built in `env.py` from `app.config._DB_PATH` (ini URL is a stub); `render_as_batch=True`.
- **Ruff:** line-length 120 but `E501` ignored; `quote-style = "single"`; `known-first-party = ["app","backends","plugins"]`; ignores `B008` (FastAPI Depends), `SIM108`, `E402` only in conftest.
- **pytest:** `asyncio_mode = "auto"` (no decorators); `addopts` injects `--cov=src` — coverage always on, pytest-cov required; `pythonpath=["src"]`.
- **basedpyright:** `typeCheckingMode = "basic"`; tests env has several reports downgraded to warning on purpose.
- **Logging:** `log_debug()`/`log_info()`/`log_error()` — NOT `print()`/`logging`.
- **API errors:** global `http_exception_handler`/`general_exception_handler` registered in `create_app` — JSON error responses. ⚠ `@api_error_handler` (auth.py:136) is dead code: declared/exported but never registered or called.
- **DB:** never `DROP TABLE` — `DELETE FROM` + `VACUUM` only.
- **Auth:** async routers use `Depends(require_auth)` / `Depends(require_admin)` in handler signature; sync handlers (misc, tagfetch) call `_admin_required(request)` in body — no decorators.
- **Frontend:** TS `strict` + `verbatimModuleSyntax` (`import type` mandatory); two Vite builds — lightbox = IIFE `inlineDynamicImports`, admin = ESM split; Tailwind v4 CSS-first (`@import "tailwindcss"`), **admin build has NO Tailwind plugin**; vitest = happy-dom + globals; e2e needs live server on `:5050`.
- **Docs:** mkdocstrings Google-style docstrings; `docs/` updated in the same commit as the feature.
- **CI:** Gitea Actions, branch-pinned; ruff checks **`tests/` only** (not `src/`); no basedpyright, no playwright in CI.

## ANTI-PATTERNS (THIS PROJECT)
- **Routers hosting business logic + background coroutines** — `routes/tagfetch.py` has ~700 lines of `_*_bg` coroutines; belongs in `src/app/tasks/`. New async work → tasks/.
- **Per-source if/elif chains** — `admin_vue.py` `_step_details_{nhentai,ehentai,joyreactor}`; content_search has 4 near-identical gallery fetchers. Source should be a strategy interface.
- **Two parallel JoyReactor clients** — `client.py` (auth, 943 LOC) + `graphql_no_login.py` (589 LOC) share surface; changes usually need both.
- **Duplicated media helpers** — dhash/dimensions/aspect-ratio/ffprobe-audio duplicated across `tasks/scan.py`, `tasks/content_search.py`, `routes/media.py`.
- **Vue admin views 40-60% scoped CSS** — a >1000-line SFC there is not necessarily complex logic.
- **Vue tests assert raw CSS source strings** (`cssBlock()`) — renaming a selector breaks tests without breaking UI.
- **`window.Lb` / `window.Shared` globals** — no type-safe integration.
- **Stale packaging:** `mediavault.spec` → deleted `src/web_app.py` (PyInstaller build broken); PKGBUILD pkgver 1.4.5 vs project 1.4.7.2; license MIT (pyproject) vs GPL-3.0 (PKGBUILD).
- **`requirements.txt`** — legacy duplicate of pyproject deps, desynced (missing werkzeug/jinja2/etc).
- **Stray root files** — `a.out`, `manga-viewer-root-causes.excalidraw`, `source-test-snapshot.md`.
- **`/api/admin/backends/status` no-op for api_raw** — `ApiRawBackend` has no `is_available` attr → always reports True.

## COMMANDS
```bash
uv run python src/run.py          # dev server → http://127.0.0.1:5050 (workers always 1)
uv run python src/run.py --debug  # ANSI logs + ~/.local/share/MediaVault/mediavault.log
uv run pytest tests/ -v           # coverage always on (addopts)
cd static/vue && npm run build    # vue-tsc && vite (lightbox) && 5 сборок параллельно
cd static/vue && npm run test     # vitest run
cd static/vue && npm run test:e2e # requires live server on :5050 (terminal 1)
cd src && uv run alembic upgrade head   # migrations (cwd MUST be src/)
uv run ruff check tests/          # CI lint scope = tests/ only
uv run basedpyright               # basic mode, src/ + tests/
uv run mkdocs serve -f docs/mkdocs.yml
```

## NOTES
- **AGENTS.md policy:** `.gitignore` blocks `src/AGENTS.md` and `templates/AGENTS.md` — do NOT create there; root-only copies.
- **`static/dist/` is gitignored build output** — absent on fresh clone; build on demand.
- **Open access rule:** no users in DB → app is accessible without login (`_has_users()` gate).
- **e2e creds differ from pytest:** e2e uses live-DB `admin`/`admin`; pytest uses temp-DB `admin`/`admin123`.
- **JoyReactor video URLs:** GraphQL does not expose them — HTML scrape of `joyreactor.cc/post/{id}` is authoritative (`data-src` regex).
- **Security boundary:** `routes/media.py` (SSRF guards, SafeFileResponse) ↔ `tests/test_security_fixes.py` (35-test regression suite) — any change there must be paired.
- **Two i18n systems:** backend LOCALE dict vs frontend vue-i18n — keep in sync manually.
- **2 Alembic revisions** — `61d7cb7f61ee_baseline_schema.py`, `9129b98e22d4_add_metrics_history.py`.
