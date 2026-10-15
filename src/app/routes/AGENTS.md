# src/app/routes/ — HTTP layer

22 tracked `.py` / 6214 LOC (`git ls-files`, which equals `find` now that the tree is committed; measured as `wc -l`). One module = one
`APIRouter()` named `{name}_router`; `comics/` sub-routers are bare
`router = APIRouter()`, re-included 3× by `comics/__init__.py`.
20 `APIRouter()` instances = 17 top-level + 3 comics sub-routers, carrying 166 endpoint decorators
(all 166 handlers are `async def`; there is not one sync endpoint).
All 17 top-level routers are imported and `include_router()`d INSIDE `create_app()` — circular-import guard.
Only `realtime_router` gets `prefix='/api'` (`app/__init__.py:483`); every other path is absolute in the
decorator. Zero `@app.exception_handler` here — the only handlers are `app/__init__.py:382` and `:399`.

## ROUTER INVENTORY (measured: `wc -l`, endpoint decorators)

| File | LOC | Routes | Contents / gotchas |
|---|---:|---:|---|
| `admin.py` | 707 | 18 | `/api/admin/access*`, dashboard, plugins, scan launch. Defines `require_permission:96`, `require_any_permission:133`, `require_server_download:187`. `/api/admin/backends/status:570` is LIVE (real `ApiRawBackend.is_available`, `backends/api_raw.py:40`; falls back to `True` when a backend lacks the method). `/content-mgmnt:271` is a TYPO, dead route |
| `auth.py` | 530 | 11 | login/logout, auth_status, set_password, change_username, TOTP 2FA (5 endpoints). Throttle constants `:30-36` (5 login / 20 TOTP failures, 900 s TTL, 10 recovery codes). Only file touching `get_db()`'s consumer `_has_users_sync` |
| `db_mgmt.py` | 731 | 14 | export/import_db, clear_*, regenerate_thumbnails(+stream), cancel_regen. Sole `_db_gate.write()` site `:127`. **`/api/regenerate_thumbnails_status:245` has NO auth dependency** |
| `media.py` | 504 | 9 | `/api/gallery:224`, browse, thumbnail:421, fileinfo, cdn, similar, `fetch_file:488` (UNCOMMITTED, `require_admin`, not `require_auth`), pick_folder. `/api/thumbnail` falls back to serving the FULL-SIZE ORIGINAL for images (`media.py:453-465`; video 404s at `:455`) and generates SYNCHRONOUSLY on a cold cache (`media.py:440` → PIL/ffmpeg). SSRF boundary via `_safe_media_path()` ↔ `tests/test_security_fixes.py` |
| `misc.py` | 416 | 17 | `/setup`, `/settings`, `/api/settings`, theme/effects, nhentai+ehentai, credential backend (`POST /api/set_credential_backend:266` builds `KeyringStore()`), find-originals. Uses sync `_auth_required(request)` in 2 bodies |
| `content_search.py` | 389 | 17 | `/api/content-mgmt/search*`, 8 download endpoints all behind `Depends(require_server_download())`. Vault-locked check `'Cryptomator' in media_dir:350` only picks an i18n key; downloads gate on a separate `os.listdir(media_dir)` truthiness check |
| `tagfetch.py` | 380 | 10 | `/api/auto_*`, check_status, clear_cache, popular_tags, categories, save_file/save_all. Mixes `Depends` with 5 sync `_admin_required(request)` calls |
| `pages.py` | 318 | 23 | HTML shell routes; `/content-mgmt/{path:path}:307` serves the SPA only for whitelisted paths, else 404. 15 of 23 endpoints are `Depends(require_permission(...))`. UNCOMMITTED `GET /mediavault/gallery-vue:180-188` and `GET /mediavault/gallery-v2:191-199`, both `require_permission('view')`, both render `mediavault.html` — two more frontends over the same `/api/gallery` |
| `dedup.py` | 249 | 5 | deduplicate, rehash(+progress), find/remove-duplicates |
| `realtime.py` | 224 | 2 | `/scan-progress` SSE (with `prefix='/api'`) + `/ws/scan` WS. NOT auth-exempt: SSE has `Depends(require_auth):150`, WS checks the session cookie before `accept()` and closes 1008 (`:196-201`). Both still inherit the zero-user open-access window |
| `comics/` | 888 | 16 | subpackage: `__init__` 153/2, `crud` 319/8, `tags` 220/4, `metadata` 148/2, `common` 48/0. `tags.py:79-88` writes comic PAGES into `files` with real PIL dimensions (images only), so `?folder=comics` is dimension-aware; the `comics`/`comic_pages` catalog has NO dimensions and never reaches `/api/gallery` |
| `tag_aliases.py` | 209 | 4 | `/api/tag-aliases` CRUD + fetch |
| `metrics.py` | 171 | 3 | `/metrics`, `/api/admin/metrics`, history. Also exports `register_metrics_middleware` (called from `app/__init__.py:300-301`) |
| `admin_vue.py` | 157 | 5 | `/admin` shell, `/api/admin-vue/{sources,ping-test,source-test}`; SSE generators live in `services/source_testing_streams.py` |
| `tagfetch_comics.py` | 120 | 5 | `/api/comics/auto-tagfetch`, enrich-metadata, auto-fetch, auto-fetch-gallery, auto-fetch-all. 5 sync `_admin_required(request)` calls |
| `tags.py` | 144 | 4 | `/api/tags`, bulk, autocomplete, resolve |
| `vault.py` | 73 | 3 | Cryptomator supervisor: `/api/vault/{status,unlock,lock}` |
| `__init__.py` | 4 | 0 | package marker only — no router, re-exports nothing |

## CONVENTIONS

- `{name}_router = APIRouter()`, no `tags=`. `app.include_router()` inside `create_app()`.
- **Auth idiom A** — async: `user: dict = Depends(require_auth | require_admin | require_permission('x'))`.
- **Auth idiom B** — body check: `err = _admin_required(request); if err: return err`. 10 sites total
  (`tagfetch.py` 5, `tagfetch_comics.py` 5) plus 2 `_auth_required` in `misc.py`.
- **DB**: `async with get_async_session() as session:` + `text(...)` + explicit `await session.commit()`.
  Zero `session.query()`, zero ORM entity queries.
- Permission gates: `require_permission` = 27 `Depends(...)` sites across 6 files (incl. the comics
  subpackage); god role bypasses at `admin.py:107-108`. `require_any_permission` guards the CM SPA
  catchall. `require_server_download` guards 8 download endpoints.
- `spawn_task` is called from routers (16 call sites in 7 files) but almost always wraps a coroutine
  imported from `tasks/`; the local exceptions are `_run_both` (tagfetch_comics), `_regen_missing_thumbnails`
  (db_mgmt), `_auto_unlock`/`_auto_lock` (auth), `_broadcast_loop` (realtime). `content_search.py:30`
  imports `spawn_task` and never calls it (dead import).

## ANTI-PATTERNS

- **No per-route error rendering.** Never wrap handlers in try/except that returns HTML; the global
  handlers own that, and there is no `404.html`/`5xx.html` template to fall back to.
- **No new background coroutines in routers.** Background loops belong in `src/app/tasks/`; a router
  may only `spawn_task` one. Don't grow the 5 local `_bg`-style loops listed above.
- **No sync+async mixing in a new router.** Handlers stay `async def`; the sync auth helpers
  (`_admin_required`/`_auth_required`) are legacy, and new code should use `Depends`.
- **Don't add an endpoint without an auth dependency.** `GET /api/regenerate_thumbnails_status`
  (`db_mgmt.py:245`) is the existing unauthenticated leak — copy it only deliberately, and prefer
  fixing it over mirroring it.
- Business logic goes to `services/`, not into route bodies. Download + DB indexing live in
  `services/download_original.py` and `tasks/content_search_dl_*.py`.
- Never import `get_db()` here; it is DEPRECATED and has exactly one real caller
  (`app/auth.py:52`, inside `_has_users_sync`).
- Never mount static files or register middleware from a router. `init_plugins` is the only
  non-router thing the factory calls.
- **Never** add a gallery sort param without a `path` tiebreaker. `ORDER BY {name|mtime}` alone is
  non-unique, so `/api/gallery` paging can drop or repeat a row; the fix is in the shared sort table
  (`services/media_helpers.py:431-434`), not in the handler.
- **Never** build a filter the paginator cannot see. `fetched` is a server-computed per-row flag
  (`media_gallery.py:167`, `_has_non_meta_tags`); for filtering there are now real request params
  `tagged` / `untagged`, applied as SQL WHERE clauses before the `COUNT(DISTINCT path)` total
  (`media_gallery.py:135-142`, `:168`), so `total`/`pages` describe the FILTERED set. A client-side
  filter that leaves the COUNT untouched is what makes the paginator lie.
- **Never** treat a thumbnail response as aspect-faithful, and never hide the mismatch with CSS. When no
  thumb can be produced the handler serves the untouched original (`media.py:453-465`), so one URL
  returns either a `21/9`-cropped AVIF or a full-frame image; a blanket CSS aspect ratio on the card is
  wrong for some rows by construction, and a container `px` max-width on a full-bleed surface only hides it.
- The two `pages.py` gallery shells and `media.py:488` are UNCOMMITTED: a clean checkout has 21
  `pages.py` endpoints, no `fetch_file`, and neither shell. Navigation still links only the legacy gallery.
