# src/app — app assembly

App factory, lifespan, singletons, DB/session plumbing, auth gates. HTTP lives in `routes/`, business
logic in `services/`, background work in `tasks/`. Schema is owned by `src/alembic/` ONLY. 80 tracked
`.py` / 19274 LOC — routes 22/6214, services 29/6539, tasks 19/3008, top level 10/3513. All counts are
`git ls-files`-based, and since the tree was committed they equal `find` (they did not before: the
gallery frontend and several KBs were untracked). Parts
sum to the 19274 total exactly.

## WHERE TO LOOK

| Want | Where |
|---|---|
| `create_app()` — sole entry point; router imports INSIDE it | `__init__.py:215`, `:452-467` |
| `include_router` × 17; only `realtime` gets `prefix='/api'` | `__init__.py:469-486` |
| Lifespan startup: db dir → backup → alembic → seed → metrics task | `__init__.py:113-187` |
| Lifespan shutdown: vault teardown → cancel bg → gather(5 s) → `engine.dispose()` | `__init__.py:188-212` |
| `auth_redirect` middleware · security-header set | `__init__.py:233`, `:268-273` |
| Global exception handlers, `/api/*` → `{'error': snake}` | `__init__.py:382`, `:399` |
| Static allow-list mount `/static/{css,dist,favicon,fonts,legacy}` · `/thumbs/{path}` (containment 404 → auth 401) | `__init__.py:420-423`, `:430` |
| `session.secret_key` generate + persist · `render_template()` | `__init__.py:317-323`, `:48` |
| `spawn_task()`, `_bg_tasks` GC guard, scan/thumb/download progress, login-fail counters | `state.py:82`, `:79` |
| `_safe_media_path()` SSRF boundary · `is_restricted_path` · `_norm_path` | `config.py:291`, `:286`, `:279` |
| Hardcoded DB path · settings file · defaults · 5 s settings cache | `config.py:28`, `:39`, `:167`, `:198` |
| Async engine (built AT IMPORT) · session factory · `_DBGate` · `get_async_session()` | `database.py:57`, `:63`, `:70`, `:147` |
| `get_db()` DEPRECATED; only real caller is `_has_users_sync` | `database.py:35`, `auth.py:52` |
| Zero-users open access · `require_auth`/`require_admin` · sync `_admin_required` | `auth.py:25`, `:65`, `:128` |
| 11 ORM models (imported by exactly ONE file: `alembic/env.py:8`) | `models.py` |
| Plugin load: opt-in default-OFF + TOFU SHA-256 (a FILTER, not a sandbox) | `plugins.py:17`, `:45-58` |
| `log_*` facade (sole logging surface) · `LOCALE` en/ru 376+376 · 77 response models | `helpers.py:59-112`, `i18n.py:16`, `schemas.py` |
| `GET /api/gallery` — the ONE gallery contract; SPA shells `gallery-vue`/`gallery-v2` (both committed now; `gallery-vue` is a tombstone redirect) | `routes/media.py:224`, `routes/pages.py:180-188`, `:191-199` |
| 8-column `files` SELECT (paged `:149` / fetch-all `:155`) → row mapping, per-row `fetched` `:167` · `COUNT(DISTINCT path)` `:168` · cap 200 (`media_helpers.py:430`) · 3 sort keys, NO `path` tiebreaker | `services/media_gallery.py:149`, `schemas.py:11-20`, `services/media_helpers.py:431-434` (applied `media_gallery.py:143-144`) |
| Thumbnail AR crop `_THUMB_RATIO_LIMIT = 21/9` (`config.py:157`, rationale `:148-156`) · crop site `thumbnail.py:34-58` · `get_image_dimensions` → `(0, 0)` only on PIL failure (`media_helpers.py:245`; 1 live row) | `services/thumbnail.py:34-58`, `services/media_helpers.py:231-245` |
| `GET /api/fetch_file` MD5→tags r34+danbooru, `require_admin` (UNCOMMITTED) | `routes/media.py:488` → `services/media_fetch.py:33` |

## CONVENTIONS

- **Imports inside the factory.** Every router import sits in the body of `create_app()`; module-top imports reintroduce the circular-import cycle. Same for the `asyncio.to_thread` startup calls.
- **Middleware order is the REVERSE of registration** (Starlette `add_middleware` does `insert(0,…)`). Outer→inner: ServerError → Session → metrics → `_SecurityHeaders` → `auth_redirect` → ExceptionMiddleware → route. So `auth_redirect` runs LAST of the four. NO CORS / GZip / CSRF / body-size limit (`max_body_size` is not passed to `FastAPI()`).
- **Lifespan failures are non-fatal.** Backup and `alembic upgrade head` run in a worker thread (env.py calls `asyncio.run()`, illegal inside the loop) and only log; `cfg.config_file_name = None` first, so env.py's `fileConfig(disable_existing_loggers=True)` cannot kill app logging.
- **Static mounts come from the allow-list loop only.** `static/vue` (TS source) and `static/lib` (dead vendored three.js) are deliberately unserved; a mount outside the tuple re-opens disclosure.
- **Error shape is `{'error': snake_string}`**, never `{'detail': ...}`. `RequestValidationError` is not overridden, so 422s still return FastAPI's `{'detail': [...]}`.
- **DB**: engine built at import (`database.py:57-61`), so `tests/conftest.py` import order is sacred. `get_async_session()` never commits or rolls back — every writer calls `await session.commit()`; `session.rollback()` appears nowhere in `src/app`. `_DBGate` serializes only the DB file swap (sole `_db_gate.write()` site `routes/db_mgmt.py:127`); every session takes `read()`.
- **Background work only via `state.spawn_task(name, coro)`** — strong ref in `_bg_tasks` so pending coroutines are not GC'd, swallows+logs exceptions, never retries.
- **Auth is a dual idiom**: async `Depends(require_auth/require_admin)` in signatures, or sync `_auth_required/_admin_required(request)` returning a `JSONResponse` to return from the body.

## ANTI-PATTERNS

- **Never** `metadata.create_all()` or any DDL in `models.py`/`database.py`. Schema = Alembic only.
- **Never** import a router at module top in `__init__.py`; **never** add a static mount outside the `('css','dist','favicon','fonts','legacy')` allow-list; **never** return `{'detail': ...}` or add a per-route exception handler — `__init__.py:382` / `:399` are the only ones.
- **Never** use `get_db()` in new code: `async with get_async_session() as session:` + `text()`.
- **Never** duplicate the file-lookup / tag-category helpers. `find_file_in_db`, `_relocate_or_clean`, `_get_tag_categories` exist in BOTH `database.py` (older, no cache) and `services/media_helpers.py` (canonical: `settings` param + negative cache) — fix media_helpers, delete the `database.py` copies. Same for `META_TAGS` / `_norm_path` / `is_restricted_path` (canonical home `config.py`).
- **Never** use `print()` or stdlib `logging`/`logger.` in `src/app`; `helpers.py` is the one sanctioned facade and the only importer of stdlib `logging`.
- **Never** assume the ORM is the data path: zero `session.query()`, all 45 modules use raw `sqlalchemy.text()`. The only `select(File)` in the tree is a docstring example at `database.py:153`.
- **Never** take an aspect ratio from a blanket CSS value, and never cap a full-bleed surface with a container `px` max-width to hide the mismatch. The server crop is a hard `21/9` clamp, so a thumb for a file outside `[0.4286, 2.3333]` does NOT match the payload aspect (16 of 2832 live rows). Derive from `width/height`; to remove the crop, change `config.py:157` and the crop site (`services/thumbnail.py:34-58`).
- **Never** rely on `ORDER BY` stability that does not exist. All three sort keys (`services/media_helpers.py:431-434`) are non-unique with no `path` tiebreaker, so `LIMIT/OFFSET` pages can repeat or skip rows. The `total`/`pages` counts, however, DO track the server-side `tagged`/`untagged` filters (SQL predicates at `media_gallery.py:135-142`, feeding the `COUNT(DISTINCT path)` at `:168`), and the SPA reads the per-row `fetched` payload flag rather than re-deriving it — so the old "both counts describe the UNFILTERED set" trap no longer applies to those two params.

## FACTS THAT SURPRISE

- `models.py:1-7` claims the models are "synced with the raw-SQL schema in database.py". False: `database.py` holds no DDL and the docstring omits `TagAlias`. `TagCategory.members` (`:118-120`) has no ForeignKey and no `primaryjoin`, so `configure_mappers()` raises `NoForeignKeysError` — latent only, because nothing queries the ORM.
- Zero users = OPEN ACCESS (F-22): `require_auth` returns a synthetic admin (`auth.py:79`). Gate on the `users` table being empty, never on a config flag. `_has_users`/`_has_users_sync` degrade to `False` on DB error (`auth.py:38`, `:57`), so a DB failure looks like "no users".
- Auth raises `HTTPException(401, detail={'error': 'auth_required'})` while the handler does `str(exc.detail)`, so the real 401 body is `{"error": "{'error': 'auth_required'}"}`. There are no `404.html`/`5xx.html` templates, so the fallback at `__init__.py:393-397` renders page errors.
- Login throttle: 5 failures per `username|ip` → 429, TTL 900 s (`routes/auth.py:34`, `state.py:116`); TOTP: 20 failures / 900 s, `valid_window=1`, 10 hashed recovery codes (`routes/auth.py:30-36`). `init_plugins()` (`__init__.py:448-449`) adds no middleware, mounts or routes.
- `GET /api/gallery` has ONE backend contract, but the Vue gallery history is a minefield: the LIVE Vue gallery is `static/vue/src/mediavault/views/gallery/` (33 files — **tracked since 2026-10-16**; before that it existed only on disk), the generation `static/vue/src/mediavault/views/gallery-v2/` that 22 commits built (**46 paths**) is **DELETED** — on disk then, in git since `d24c926` — and the legacy vanilla-JS gallery is still the only one navigation links (the user has ruled it must never be deleted). An earlier v4 (`71639c8`) was fully reverted in `a91a036`. Row-major flow is user-declared sacred (2026-09-19) and now delivered by ABSOLUTE BOXES — `views/gallery/core/layout/masonry.ts` round-robins `index % columns` and emits placements in index order; the failure it guards against is the old `i % _cols` flex-column packer (`gallery.js:348`, whose own `:339` comment correctly diagnosed that CSS columns cannot guarantee row-major with variable-height cards).
