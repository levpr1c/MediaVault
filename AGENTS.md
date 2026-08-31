# PROJECT KNOWLEDGE BASE

**Generated:** 2026-08-22
**Commit:** df8f1ae
**Branch:** v1.4.7.2-vue-ts

## OVERVIEW
Local web tool (FastAPI + SQLAlchemy 2.x async + Granian; Vue 3 + TS + Vite; legacy vanilla JS) for collecting, tagging and viewing media with Rule34/Danbooru tag support, comics reader, gallery lightbox, plugin system. User-facing subapps: **MediaVault** (gallery/comics), **Content Management** (tagging/tagfetch/content-search), **Admin Panel** (access/DB/API-keys/plugins/metrics) — plus portal (login/home/setup).

## STRUCTURE
```
MediaVault/
├── src/                 # ⚠ NOT a package: no src/__init__.py, [tool.uv] package=false
│   ├── run.py           # Granian entry: app:create_app; --port/--bind/--debug; workers FORCED=1 (:48-49)
│   ├── credential_store.py  # keyring ↔ plaintext API keys; init/migrate wired in create_app()
│   ├── alembic.ini + alembic/  # migrations INSIDE src/ → run from src/ cwd; 3 revisions
│   ├── app/             # FastAPI pkg: create_app() + 15 routers + services/ + tasks/ (→ its AGENTS.md)
│   ├── backends/        # external API clients: ApiRawBackend + 2 JoyReactor GraphQL clients (→ own AGENTS.md)
│   └── plugins/         # BasePlugin ABC + PluginManager (mechanism only)
├── static/
│   ├── vue/             # Vue 3 source: SIX independent Vite builds (lightbox/admin/mediavault/content-mgmt/settings/portal) → own AGENTS.md; ⚠ НЕ монтируется — см. MOUNTING ниже
│   ├── legacy/          # vanilla JS UI, no bundler → own AGENTS.md; load order = base.html contract
│   ├── css/ fonts/ favicon/   # served at /static/{css,fonts,favicon}
│   ├── lib/             # ⚠ DEAD: vendored three.module.js (1.27MB), ноль runtime-ссылок — НЕ монтируется
│   └── dist/            # ⚠ BUILD OUTPUT, gitignored — build on demand; served at /static/dist
├── templates/           # 14 Jinja2 files; base.html = master; admin/settings/content-mgmt/mediavault/home/login/setup are standalone
├── tests/               # 35 pytest files (~269 tests), flat → own AGENTS.md
├── docs/                # MkDocs Material site (RU), mkdocstrings → own AGENTS.md
└── packaging/aur/       # PKGBUILD + .SRCINFO (mediavault-bin); STALE pkgver (see ANTI-PATTERNS)
```

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| App bootstrap | `src/app/__init__.py` | create_app(): middleware→mounts→plugins→15 include_router inside fn |
| HTTP endpoints | `src/app/routes/` | 15 routers incl NEW tag_aliases.py |
| ORM models | `src/app/models.py` | 11 models; schema = Alembic ONLY |
| DB access | `src/app/database.py` | async get_async_session() primary; sync get_db() DEPRECATED (plugin re-export) |
| Auth | `src/app/auth.py` | Depends(require_auth/require_admin) + sync _auth_required/_admin_required |
| External APIs | `src/backends/` | fetch_tags/search_tags dispatch |
| Plugins | `src/plugins/` + `src/app/plugins.py` | mechanism vs wiring; enabled by default |
| Background work | `src/app/tasks/` | scan, content_search downloads, metrics snapshot |
| Business logic | `src/app/services/` | booru_client, thumbnail, tag_resolver, metrics |
| App state | `src/app/state.py` | settings, scan_progress, caches, spawn_task() |
| Config/paths | `src/app/config.py` | _DB_PATH, SETTINGS_FILE, _safe_media_path() (SSRF contour) |
| i18n backend | `src/app/i18n.py` | LOCALE 340 keys × EN/RU, symmetric |
| Lightbox | `static/vue/src/lightbox/mount.ts` + components/Lightbox* | window.Lb API singleton |
| Mediavault SPA | `static/vue/src/mediavault/` | router/store/hooks/views; template mediavault.html |
| Content-mgmt SPA | `static/vue/src/content-mgmt/` | → its AGENTS.md |
| Portal (login/home/setup) | `static/vue/src/portal/` | mounted by 3 templates; SetupApp wizard |
| Admin SPA | `static/vue/src/admin/` | → its AGENTS.md |
| Settings page | `static/vue/src/settings/` | standalone build, does NOT extend base.html |
| Legacy UI | `static/legacy/` | load order in templates/base.html |
| Tests (pytest) | `tests/` | conftest patches paths BEFORE importing app |
| Tests (Vue) | `static/vue/src/__tests__/` + `static/vue/tests/e2e/` | vitest unit + playwright e2e |
| Docs | `docs/` | RU; update in same commit as feature |

## CODE MAP
> Centrality unmeasured: LSP/codegraph unavailable at generation; ground truth from source.

| Symbol | Type | Location | Role |
|--------|------|----------|------|
| `create_app` | factory | `src/app/__init__.py` | whole bootstrap; routers imported inside fn |
| `lifespan` | async ctx | `src/app/__init__.py` | backup → alembic upgrade (non-fatal) → metrics-snapshot task |
| `fetch_tags/search_tags` | dispatch | `src/backends/__init__.py` | BACKENDS registry; joyreactor NOT in registry |
| `PluginManager` / `BasePlugin` | class/ABC | `src/plugins/` | mechanism; wiring in `app/plugins.py` |
| `mountLightbox` | fn | `static/vue/src/lightbox/mount.ts` | window.Lb.open/close + __lbState; double-mount guard |
| `spawn_task` | fn | `src/app/state.py` | fire-and-forget, GC-safe strong refs |
| `_safe_media_path` | fn | `src/app/config.py` | containment resolver; pairs with test_security_fixes |
| `require_auth/require_admin` | Depends | `src/app/auth.py` | open-access gate when no users |
| `LOCALE/_t/inject_i18n` | dict/fns | `src/app/i18n.py` | LOCALE_JSON injected WHOLE into every page |

## STATIC MOUNTING (allow-list)
- **Whole-tree mount removed 2026-08-30** (security fix): `app.mount('/static', ...)` replaced by per-subdir mounts in `src/app/__init__.py` (static-files block).
- **Served** (`/static/{sub}` → `static/{sub}/`): **css, dist, favicon, fonts, legacy** — the only subdirs with runtime references (templates/legacy JS/css). `dist` is the built Vue output; `legacy` is vanilla JS.
- **NOT served:** `static/vue/` (TS/Vue source — build once into `dist/`; do NOT mount) and `static/lib/` (dead vendored three.module.js, zero runtime consumers).
- **Adding a new static asset dir:** add it to the mount loop explicitly (same pattern); NEVER revert to a whole-tree `/static` mount — that re-opens F-C4-07 (unauthenticated frontend source disclosure).
- **Auth:** `auth_redirect_middleware` allowlist keeps `/static/` prefix (src/app/__init__.py) — subdir mounts need no per-route auth.

## CONVENTIONS
- **Import model:** `sys.path.insert(0, src/)` (run.py) + pytest `pythonpath=["src"]` → imports are `from app import ...` / `from backends...` — NEVER `src.`-prefixed.
- **Alembic:** run from `src/` cwd; URL built from `config._DB_PATH`; `render_as_batch=True`. Lifespan tolerates failed migration.
- **Ruff:** line-length 120 but E501 ignored; single quotes; B008/SIM108 ignored; E402 only in tests/conftest. CI lints **tests/ ONLY**.
- **pytest:** `asyncio_mode="auto"`; addopts force `--cov=src` (coverage always on).
- **basedpyright:** basic mode; tests env has several reports downgraded to warning on purpose.
- **Logging:** `log_debug/log_info/log_error` (+color variants) from helpers — NOT print/logging. Known violators: `app/plugins.py`, `src/plugins/*`, `credential_store.py`.
- **API errors:** global http/general exception handlers in create_app → JSON for /api/. `@api_error_handler` is DEAD — never register/use it.
- **DB:** never DROP TABLE — DELETE FROM + VACUUM only. Raw text() SQL coexists with ORM models.
- **Auth dual idiom:** async routes use Depends; sync handlers (misc/tagfetch) call `_admin_required(request)` and check return value in body.
- **Frontend:** TS strict + verbatimModuleSyntax (`import type` mandatory). Tailwind v4 plugin in lightbox (root) AND content-mgmt builds; admin/mediavault/settings/portal builds use manual CSS vars (style.css token blocks marked "Do not remove").
- **CM restyle tokens:** content-mgmt accent = orange family (`#ff9800`/`#fb8c00` dark, `#ef6c00`/`#e65100` light); radii scale panels 12 / cards 10 / buttons 8 / chips 6, pills 999px reserved for count badges; animations via motion-v (^2.3.0), every one gated by prefers-reduced-motion.
- **Two i18n systems:** backend LOCALE vs frontend vue-i18n — keep in sync manually.
- **Docs:** any feature/code change → docs updated same commit.

## ANTI-PATTERNS (THIS PROJECT)
- **Routers hosting business logic + bg coroutines** — tagfetch.py ~700 LOC of `_*_bg`; new async work → tasks/.
- **Per-source if/elif chains** — admin_vue `_step_details_{nhentai,ehentai,joyreactor}`; content_search 4 near-identical gallery fetchers; if/elif inside ApiRawBackend.
- **Two parallel JoyReactor clients** (client.py 943 + graphql_no_login.py 589) — changes usually need both.
- **Duplicated media helpers** (dhash/dimensions/aspect-ratio/ffprobe-audio) across tasks/scan.py, tasks/content_search.py, services/thumbnail.py, routes/media.py — edit ALL copies together.
- **Oversized monoliths:** TagManagerView.vue now split (shell 282 + components/tabs/); ComicsEditorView.vue 1528, Lightbox.vue 1424 (split started: Shell/Panel/Toolbar/Gallery/Manga), tagfetch.py 1777 / content_search.py 1727, tasks/content_search.py 1052, comics.py 841, media.py 1093, admin_vue.py 737, misc.py 593, tasks/scan.py 661, backends/joyreactor/client.py 943, backends/joyreactor/graphql_no_login.py 589.
- **Vue tests assert raw CSS strings** (cssBlock()) — selector rename breaks tests without breaking UI.
- **Untyped globals:** window.Lb / window.__lbState / Shared.* / _i18nData.
- **Stale packaging:** PKGBUILD pkgver 1.4.5 vs pyproject 1.4.7.2 — pinned: no v1.4.7.2 release tag exists (latest = v1.4.5), bumping would break the AUR source URL. License unified to MIT 2026-08-30 (LICENSE/PKGBUILD/pyproject). Legacy PyInstaller path removed 2026-08-24 (mediavault.spec + requirements.txt deleted).
- **`/api/admin/backends/status` no-op** — ApiRawBackend has no is_available attr.
- **credential_store wiring:** init_credential_store()/migrate_old_keys() run in create_app() when settings['credential_backend'] == 'KeyringStore' (Phase E); keyring also activates via misc.py:327 admin toggle. Failed init keeps credential_backend — migration retries next start.

## COMMANDS
```bash
uv run python src/run.py            # dev server → http://127.0.0.1:5050 (workers always 1)
uv run python src/run.py --debug    # debug logs
uv run pytest tests/ -v             # coverage ALWAYS on (addopts)
cd static/vue && npm run build      # vue-tsc && vite (lightbox) then 5 sub-builds parallel
cd static/vue && npm run test       # vitest run (34 files)
cd static/vue && npm run test:e2e   # playwright; needs live server :5050
cd src && uv run alembic upgrade head  # migrations (cwd MUST be src/)
uv run ruff check tests/            # CI lint scope = tests/ only
uv run basedpyright                 # basic mode, src/ + tests/
uv run mkdocs serve -f docs/mkdocs.yml
```

## NOTES
- **AGENTS.md policy:** `.gitignore` blocks exact paths `src/AGENTS.md` and `templates/AGENTS.md` — do NOT create there; subdir docs like `src/app/AGENTS.md` are fine.
- **`static/dist/` gitignored** — absent on fresh clone; `npm run build` on demand.
- **Open access rule:** no users in DB → auth_redirect_middleware sends everything to `/setup` (god-account creation); after setup, login required.
- **Creds differ:** e2e uses live-DB `admin`/`admin`; pytest uses temp-DB `admin`/`admin123`.
- **JoyReactor video URLs:** GraphQL does not expose them — HTML scrape of joyreactor.cc/post/{id} regex `data-src` (.webm|.mp4) is authoritative; slug-based video URL → 404.
- **Security boundary:** routes/media.py (SSRF guards, SafeFileResponse) ↔ tests/test_security_fixes.py (42 tests) — changes must be paired.
- **Coverage reality:** ~37% total; worst core gaps: routes/tagfetch.py 10%, services/workers.py + tag_extractor.py 0%, plugin manager 18%.
- **⚠ Pre-existing failures:** 4 failing tests in tests/test_tagfetch_check_status.py at generation time.
- **3 Alembic revisions:** baseline `61d7cb7f61ee`, `8ab4e405b4a9_add_user_roles_permissions`, `9129b98e22d4_add_metrics_history`.
- **CI:** Gitea Actions, branch-pinned to v1.4.7.2-vue-ts; NO release workflow; docs.yml force-pushes orphan `pages` branch. `uv.lock` is tracked.
