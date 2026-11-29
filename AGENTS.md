# PROJECT KNOWLEDGE BASE

**Generated:** 2026-10-16 — full re-measure pass; every number below was re-read off the filesystem
on that date unless the line says otherwise. **Last KB-sync pass: 2026-11-29**, for the auth /
media-serving / SSRF / dedup / gallery commits of that day; the counts in the five KBs it touched
were re-read with `git ls-files` + `wc -l`. The rest of this file still carries the 2026-10-16 stamp.
**Commit:** `e7e60de` + the 13 commits that pass landed on top of. The previous pass cited `7704f5d`,
which was **22 commits behind** — and all 22 of them (2026-10-04..05) are gallery or
`show_gallery_tags` work. HEAD at the 2026-11-29 sync is `52e23cc`.
**Branch:** v1.4.7.2-vue-ts
**Working tree: CLEAN except `docs/` and an untracked `plugins/` directory.** `git status` returns
3 entries in `docs/` (`docs/AGENTS.md` modified, two untracked sweep notes) plus `?? plugins/` —
deliberately left for a separate pass. This tree has been committed since 2026-10-16, so
**`git ls-files` and `find` agree**: repo-wide **801 tracked code files** (`.py`/`.ts`/`.vue`/`.js`,
excluding `.omo/`) / **227755 LOC**, **0 tracked-but-deleted**. Per area: `src` 162 `.py` / 41926;
`tests` 152 `.py` / 38472; `static/vue` 471 code files / 141733. (An earlier revision quoted
**554 / 186278** — measured before the 2026-11 security, SFW and gallery work; the tree has grown
by roughly 45% in file count since, mostly tests.)

> ✅ **THE HAZARD THIS FILE USED TO OPEN WITH IS CLOSED — the tree is committed.** Until 2026-10-16 the
> live gallery — `static/vue/src/mediavault/views/gallery/`, **33 files** — was **UNTRACKED**
> (`git ls-files` = 0), while the gallery the previous 22 commits built, `views/gallery-v2/`
> (**46 tracked paths**), sat in the index with its files **deleted on disk**. `router.ts` imported the
> untracked tree (`:48`), so **a fresh clone could not build this SPA**, and one `git clean -fd` would
> have destroyed the gallery with no reflog entry. Both halves are now in `d24c926` (generation B added,
> generation A deleted). **What the same pass also swept up**, all of it invisible to `git ls-files`
> until then: `components/masonryWallLayout.ts`, `shared/galleryCardStyle.ts`, `shared/cdnProxy.ts`,
> `shared/fx/ripple.ts`, `settings/components/GalleryCardStyleToggle.vue`,
> `admin/composables/useDownloadMatrix.ts`, `mediavault/corners.css`, `mediavault/tile-shadow.css`,
> 5 nested KBs, and the Alembic head `9f2c4a1b7e3d`.
> **The caution survives in weaker form:** never `git clean -fd`, `git stash` or a blanket
> `git checkout` in this repo without reading `git status` first — this tree had 389 dirty entries once
> and will again.
> See the GALLERY section for the two generations this creates.

## OVERVIEW
Local single-user web tool (FastAPI + Starlette on Granian, Rust ASGI; SQLite via
aiosqlite; Vue 3.5.45 + TS + Vite 8.3.7, one build split into `apps` and `shell` steps) for collecting, tagging and viewing
media with Rule34/Danbooru tags, comics reader, gallery lightbox. The plugin system was **deleted in
pass 2c** (see the note below) and site identity now comes from a frozen registry in `src/sources/`.
Subapps: **MediaVault** (gallery/comics/search), **Content Mgmt** (tags/tagfetch/content-search),
**Admin** (access/DB/keys/metrics), portal (home/login/setup), settings. **801 tracked code files
(`.py`/`.ts`/`.vue`/`.js`) / 227755 LOC** — every one of them present on disk now that the tree is
committed; max dir depth **8**; **116 code files >500 lines**. _The old "599 files >500 lines" was a
dependency leak: it counted `.venv`._ Re-measured 2026-11-29 with `git ls-files` + `wc -l`, excluding
`.omo/`; the previous "554 / 186278" was the 2026-10-16 tree, before the auth-hardening, SFW and
gallery work that added most of the new tests.

## STRUCTURE
```
MediaVault/
├── src/                      # 162 tracked .py / 41926 LOC; NOT a package, package=false
│   ├── run.py                # Granian entry; workers FORCED=1 (:91-92), --workers discarded, docstring :5 STALE
│   ├── credential_store.py   # KeyringStore (optional OS keyring) + plaintext fallback
│   ├── alembic.ini + alembic/# schema owner, INSIDE src/ → CLI needs cwd=src/
│   ├── app/                  # 110 .py / 35878 — create_app + 21 routers + services/(44/15355) + tasks/(25/5497)
│   ├── backends/             # 29 .py / 4165 — ApiRawBackend + 2 JoyReactor clients on shared transport.py
│   └── sources/              # 2 .py / 260 — frozen source registry (replaced plugin discovery)
├── static/
│   ├── vue/                  # 471 tracked code files (.ts 358 / .vue 113) / 141733 LOC + 14 .css
│   │                         #   all present on disk: the 70 tracked-but-deleted and the 105 untracked
│   │                         #   were both swept up in d24c926/4cf8eb4/45f372c/4cc7bc5
│   ├── favicon/              # 4 .svg; the ONLY anonymous static prefix since 2026-11-15
│   ├── lib/                  # DEAD: three.module.js 53044 lines / 1.27 MiB — zero importers
│   └── dist/                 # BUILD OUTPUT, gitignored → fresh clone 404s every SPA
├── templates/                # 9 .html / 228 LOC; 7 shells + shared/{csrf,macros}.html.
│                             #   `base.html` DELETED 2026-11-15 with its 3 extender pages
├── tests/                    # 152 tracked .py / 38472 LOC (154 files incl. this KB + one .css fixture)
├── docs/                     # MkDocs Material, RU-first; docs_dir "." site_dir ../site → build from repo ROOT
├── packaging/aur/mediavault-bin/  # PKGBUILD pkgver=1.4.5 / pkgrel=3. Path is NOT `packaging/aur/PKGBUILD`
├── desing.md / desing-v2.md  # design system — deleted on disk AND in git (removed in the commit that
│                             #   dropped .omo/plans); the owner's deletion is deliberate, do not restore
├── .gitea/workflows/         # ★ THE CI LIVES HERE (ci.yml + docs.yml). There is NO `.github/` at all
└── .omo/                     # ⚠ gitignored yet 929 tracked files = 57.8% of 1606 tracked. Never source of truth
```

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| Bootstrap | `src/app/__init__.py` | `create_app` at :272; everything imported INSIDE the fn (circular imports, `:600-619`) |
| Lifespan | `src/app/__init__.py:140` | `_ensure_db_dir`→backup→alembic→seed→metrics task; shutdown :245-269 (vault teardown, cancel `_bg_tasks`, gather 5s, `engine.dispose()`) |
| HTTP | `src/app/routes/` | 20 top-level routers + `comics_router` (re-includes 3 sub-routers) = 24 `APIRouter()`, 171 endpoints. Only `realtime` has a prefix, added at the include site (`__init__.py:639`) |
| Comics | `src/app/routes/comics/` | SUBPACKAGE (5 modules, 849 LOC), not one file — and invisible to the parent router KB |
| Schema | `src/app/models.py` | 11 classes; live DB has a 12th table `metrics_history` with NO ORM model |
| DB access | `src/app/database.py` | engine built AT IMPORT (:57-61) → conftest import order is sacred. No `pool_pre_ping` |
| Auth | `src/app/auth.py` | async `Depends` / sync `_auth_required`; tri-state users gate; session cookie; god/admin/moderator/user + TOTP |
| Settings | `POST /api/settings` → `services/settings_ops.py` | `~/.config/MediaVault/settings.json`, 5s TTL |
| Path safety | `src/app/config.py:444` | `_safe_media_path` = path-containment boundary; `is_restricted_path` :439. OUTBOUND SSRF is separate: `blocked_address` :660 + `PinnedAsyncTransport` :701 |
| Media serving | `routes/media.py` → `services/media_serve.py` | SafeFileResponse + Range + `library_cache_control` (`private`, vault `no-store`); inline allow-list WITHOUT SVG; ↔ test_security_fixes.py |
| Downloads | `services/download_post.py:414` | target dir is the `downloads_dir` **setting** (default `Downloads`). `storage_empty` is NOT here — it belongs to content-search (`routes/content_search.py:272`, `services/content_search_download.py:94`, `tasks/content_search_dl_file.py:23`) |
| Gallery view | `views/gallery/GalleryView.vue` → `views/gallery/ui/GalleryView.vue` | 21-line re-export; the REAL seam is `ui/GalleryView.vue` (**642**). Tracked since `d24c926` — before that it existed only on disk |
| Gallery data | `src/app/services/media_gallery.py:25` | SELECTs 8 columns incl. `width`/`height` (`:149` paged, `:155` fetch-all) plus a per-row `fetched` (`:167`); `per_page` clamped to 200 (`media_helpers.py:593`); sort keys at `media_helpers.py:599-604`, NO tiebreaker. **The live gallery no longer uses this pagination** — see GALLERY |
| Frontend entry | `static/vue/src/{admin,mediavault,content-mgmt,settings,portal,lightbox}` | each has its own root component; no shared App shell |
| Lightbox | `static/vue/src/lightbox/mount.ts` | `window.Lb` singleton, double-mount guard |
| Tests | `tests/` + `static/vue/src/__tests__/` + `static/vue/tests/e2e/` | pytest / vitest / playwright; pytest admin/admin123, e2e hits the LIVE DB |

## CODE MAP
> Centrality UNMEASURED: no Python, TS or Vue LSP installed. Grounded in source reads only.

| Symbol | Location | Role |
|--------|----------|------|
| `create_app` | src/app/__init__.py:272 | bootstrap |
| `lifespan` | src/app/__init__.py:140 | startup chain + real shutdown section |
| `spawn_task` | src/app/state.py:82 | fire-and-forget + `_bg_tasks` strong-ref GC guard |
| `require_permission` | src/app/routes/admin.py:108 | security gate, 9-router blast radius |
| `_safe_media_path` | src/app/config.py:444 | path-containment boundary (SSRF lives in `PinnedAsyncTransport`) |
| `query_gallery` | src/app/services/media_gallery.py:25 | server pagination; 3 sort keys, no `ORDER BY path` |
| `GalleryView` | views/gallery/GalleryView.vue (21) → ui/GalleryView.vue (642) | the single gallery's real assembly seam; the outer file is a re-export |
| `masonry.ts` | static/vue/src/mediavault/views/gallery/core/layout/masonry.ts:268 | the LIVE wall packer: `index % columns` round-robin into absolute boxes → row-major |
| `use-grid-layout.ts` | .../views/gallery/core/layout/use-grid-layout.ts | measured track geometry + the `fixed` 4-track mode |
| `masonryWallLayout.ts` | static/vue/src/components/masonryWallLayout.ts | pure span arithmetic, used by `masonry-wall.vue`; `pitch` 32px, `MAX` `colWidth*1.8/pitch`. Its `grid-span` mode now has **0 production consumers** |
| `hasPerm` | static/vue/src/shared/perms.ts:84 | mirrors the backend gate; shellAuth fails OPEN by design |
| `mountLightbox` | static/vue/src/lightbox/mount.ts | `window.Lb` |
| `ComicViewer` | static/vue/src/shared/viewer/ComicViewer.vue | cross-build reader |

## ARCHITECTURAL FACTS THAT SURPRISE PEOPLE
- **The ORM is never queried.** `app.models` is imported by exactly one file, `src/alembic/env.py:8`,
  only for `target_metadata`. Zero `session.query()`; every statement is raw `sqlalchemy.text()` across
  45 `src/app` modules. So broken model config is latent, never fatal.
- **Schema = Alembic only.** 6 revisions, linear: `61d7cb7f61ee` baseline → `9129b98e22d4`
  metrics_history → `8ab4e405b4a9` roles/permissions (oldest user becomes `god`) → `c7e3a9f1b2d4` 6 perf
  indexes → `2b9efd46e0e3` TOTP 2FA → `9f2c4a1b7e3d` source_site (HEAD; it was UNTRACKED until this pass,
  so before that a clean checkout stopped at `2b9efd46e0e3`). Never `metadata.create_all()`.
- **Tags live in THREE places:** `files.tags` CSV, `tag_category_members` (`tag_name` sole PK → one
  category per tag globally), `file_tags` (written only by `services/db_index.py:177-180`, never read
  back). Only ONE statement syncs the first two: `services/tagfetch_ops.py:176-179`. **Tag aliases are
  gone** (2026-11-04): `services/tag_resolver.py` + `routes/tag_aliases.py` + `/api/tags/resolve` were
  deleted because nothing functional ever consumed them — the resolver read
  `~/.config/MediaVault/tag_aliases.json`, a file nothing creates, and the `tag_aliases` table had 0
  rows. The TABLE and the `models.py` `TagAlias` model stay (never DROP TABLE); both are now unread and
  unwritten.
- **`photo` is a META tag, not content.** In the live corpus 2728 of 2832 rows carry no real tag, so
  any UI that renders raw `files.tags` as a chip shows a useless `photo` pill on ~96% of cards.
  Exclude with the `META_TAGS` set (`src/app/config.py:44`) before rendering.
- **Middleware runs in REVERSE registration order** (Starlette `insert(0, ...)`). Actual outer→inner:
  ServerError → Session → metrics → `_SecurityHeadersMiddleware` → `auth_redirect` → ExceptionMiddleware
  → route. No CORS, no GZip. **CSRF is signed double-submit** (`src/app/csrf.py`): a
  non-HttpOnly `csrf` cookie signed with `session.key` must be mirrored into `X-CSRF-Token`
  on every POST/PUT/PATCH/DELETE under `/api/`; `GET`/`HEAD` are untouched. Exempt from the TOKEN are
  `/api/login`, `/api/auth/2fa/verify` and `/api/auth/2fa/recovery` — but `/api/login` is no longer
  exempt from EVIDENCE: it must pass the same `Origin` / `Sec-Fetch-Site` rule as `POST /setup`
  (`csrf.SAME_ORIGIN_PATHS`), so a foreign page cannot POST a login for the victim (login CSRF). A
  headerless client (curl, a setup script) still passes, because "no browser signal" is not
  "cross-site".
- **Zero users is no longer OPEN ACCESS.** `auth.py` still has an F-22 bootstrap window, but the
  synthetic admin now goes only to a caller that PROVES it is the installer: the setup token, or a
  verified-DIRECT loopback socket (loopback peer, no `X-Forwarded-For`/`X-Real-IP`/`Forwarded`/
  `X-Forwarded-Host`, and a loopback `Host`). Every other client gets `503 {'error':'setup_required'}`
  on a `personal` deployment (`401` on `public`) from the `require_auth` gate. The legacy sync
  `_auth_required` helpers stay as they were — they never grant a role, only "no session", so the
  bootstrap window there is settings/cosmetic writes, not admin. The user lookup is tri-state
  (`present|absent|unknown`) and a database error FAILS CLOSED as `503 auth_unavailable` — the old
  "a DB failure looks like zero users" was a bug, and it was the bug that made this gate dangerous.
- **The plugin system is GONE (pass 2c, 2026-11-04).** `src/plugins/` (BasePlugin ABC +
  PluginManager + AST guard + SHA-256 manifest), `src/app/plugins.py`, the two `app.state` attributes
  they populated (plugin manager + loaded-plugins map, names recoverable from git history) and the
  `init_plugins()` call in `create_app()` were deleted. Nothing was ever installed, so the manager was
  always `None` and every consumer already skipped its plugin branch — the path was dead in production, and the admin Plugins View had gone with `ebfd80d`.
  Consequences to remember: the AST guard and the TOFU manifest no longer exist (nothing to guard —
  do NOT reintroduce a plugin exec path without them), and the plugin-only admin endpoints
  (`/api/admin/plugins`, `.../{name}/toggle`, `/api/admin/plugin-credentials`) are 404. The three
  SPA-facing refusal endpoints that survived the deletion are **gone too** (`d7430a1`):
  `/api/content-mgmt/plugin-sources`, `/api/content-mgmt/search/plugin-gallery` and
  `.../download-plugin-async` were cut together with every client branch that called them
  (`hooks/usePlugins.ts` → `hooks/sourceLabels.ts`, `fetchPluginGallery`, `downloadPlugin`), because
  their callers were as dead as the endpoints — `plugin-sources` always answered `{'sources': []}`,
  so the gallery branch never ran. Site identity is `src/sources/` (`get`, `is_comics`).
- **No credential encryption.** Optional OS keyring (`credential_store.py:18`) else plaintext in
  settings.json; `os.chmod 0600` at `config.py:255` wrapped in `contextlib.suppress(OSError)`.
- **DB path is hardcoded** `~/.local/share/MediaVault/MediaVaultDataBase.db` (`config.py:27-28`).
- **THREE app-owned env vars, not two**: `VAULT_PASSWORD` (`__init__.py:453`),
  `MEDIAVAULT_ALEMBIC_DB_PATH` (`alembic/env.py:23`, set/popped in `routes/db_mgmt.py:187`/`:194`) and
  `MEDIAVAULT_LOG_LEVEL` (`logging_setup.py:292` reads it, `:322` writes it back when a level is
  chosen — so it is both input and output). The old "exactly two" was wrong twice over in both
  directions: `config.py:132-134` sets `NO_PROXY`/`no_proxy` when absent, `config.py:117` lower-cases
  the whole environment for header lookups, `thumbnail.py:203` reads `FONTCONFIG_PATH`, and
  `config.py:83` does NOT copy `os.environ` (that line is `_read_app_version`). What IS true: no
  fourth variable configures the app.
- **API errors** are `{'error': snake}` via handlers at `__init__.py:382` / `:399`; `:402` never leaks
  `str(exc)`. Quirk: auth raises `HTTPException(401, detail={'error': ...})` and the handler does
  `str(exc.detail)`, so the real 401 body is a stringified dict. `RequestValidationError` is not
  overridden → 422s return FastAPI's `{'detail': [...]}`.
- **Logging**: ONE stack — `src/app/logging_setup.py` (
  one `dictConfig`, `get_logger(__name__)` + `log.info('event', key=value)`, secret redaction in a
  processor). 0 `print()` anywhere. The legacy `log_*` facade in `helpers.py` is a shim for the
  `tagfetch_*` family only (pinned in `tests/test_logging_migration.py::_DEFERRED`); the joyreactor
  stdlib `logger.*` calls were migrated in the same pass. `create_app` calls `configure_structlog()`
  — without it `get_logger` falls back to a stdout printer that bypasses redaction.
- **A cancelled request can raise a SQLAlchemy teardown traceback and it is NOT data loss.** When a
  client aborts a media request, the `BaseHTTPMiddleware` cancel scope kills the pool's
  `_close_connection`, whose `await asyncio.shield(...)` in `sqlalchemy/connectors/asyncio.py:402`
  cannot survive an already-cancelled scope → `OperationalError('no active connection')`. Verified:
  `PRAGMA quick_check` = ok, row count intact. `src/app/database.py:57` sets no `pool_pre_ping`.

## GALLERY — ONE Vue gallery; the legacy one is gone
This was the most-churned code in the repo. **Until 2026-10-16 the tree sat in a state no commit
described**: the live gallery was **untracked**, and the gallery the last 22 commits built was **deleted
on disk**. Measured 2026-10-16; both halves are committed now (`d24c926`), so the table below records
where each generation ended up rather than a live divergence.

| gen | artifact | in git | on disk | outcome |
|---|---|---|---|---|
| legacy | `static/legacy/shared/gallery/gallery.js` | **deleted `9a213de`** | **GONE** | vanilla JS. Served `/mediavault/gallery` until 2026-11-08, then became `/mediavault/gallery-legacy`; the owner then said «у нас уже галерея v2, так что очищай», so the gallery, its template, its route and all of `static/legacy/` were removed together. Nothing links it; the path 404s |
| **A — committed, then discarded** | `static/vue/src/mediavault/views/gallery-v2/` | **46 paths, deleted in `d24c926`** | **DELETED** | what all 22 commits (2026-10-04..05) built: `V2JustifiedWall` + `V2BentoGrid` + a pure packer under `rows/` (`packRows.ts` 217, `solveRow.ts` 78, `packGrid.ts` 121, `aspect.ts` 134, `constants.ts` 130, `radius.ts` 27). Its i18n keys `galleryV2.layout{Masonry,Rows,Bento}` are now **orphaned — 0 code reads** |
| **B — LIVE** | `static/vue/src/mediavault/views/gallery/` | **43 `.ts`/`.vue` + 6 `.css`, tracked since `d24c926`** (untracked before that) | **43 `.ts`/`.vue` + 6 `.css`** | the gallery actually on screen. Its suites live in `src/__tests__/` (`GalleryUi*`, `GalleryCore*`, `GalleryTile*`, `GalleryPort*`, `Gallery*` generally — **65 files**), committed in the same commit |
| earlier | gen1 `views/GalleryVueView.vue`, gen4 `71639c8` | — | — | gen4 was REVERTED 36 min later by `a91a036` («Визуальный слой не взлетел»). Recorded only by its deletion |

**What is live now:** `views/gallery/GalleryView.vue` is **21 lines** — an import plus `<GalleryView/>`.
The real assembly seam is **`views/gallery/ui/GalleryView.vue` (642 lines)**, which mounts
`GalleryBackground`, `GalleryChrome`, `GallerySidebar`, `GalleryGrid`, `GalleryPagination`,
`GalleryEmptyState`, `SettingsToolbar`. **`GalleryToolbar` and `GalleryWall` do not exist anywhere in the
tree**: the 2026-10-08 revision of this file described a 147-line seam that mounted them, and that
revision was refactored on disk (last write 2026-10-14) into the `core/` + `ui/` layout above.
`router.ts` has **one** gallery route: `/gallery` → `./views/gallery/GalleryView.vue`. The migration-era `/gallery-v2` and gen1's `/gallery-vue` were DELETED (not redirected) in `98e786b` / `aa8661b`, and `routes/pages.py` serves exactly one gallery shell at `/mediavault/gallery` (`require_permission('view')`). A stale bookmark is a 404 by design — the owner asked for one address and no compatibility aliases.

- **ROW-MAJOR IS DELIVERED, and it is delivered by ABSOLUTE BOXES, not by a CSS grid.** `core/layout/masonry.ts:268` does `const column = index % columns` and pushes placements **in index order** (`:273`); `ui/GalleryGrid.vue` renders `v-for="entry in tiles"` straight off that array, each tile absolutely positioned. So DOM order == items order == left-to-right visual order, with no per-column wrappers to re-create a stride. The owner declared row-major sacred on 2026-09-19 («ROW-MAJOR sacred, самая важная часть»); the failure it guards against was MEASURED on the old gen2 wall at 1440px — 2832 cards across 5 columns, the first card of each column at DOM index 0 / 567 / 1134 / 1700 / 2266, a **567-node stride** that walked Tab and screen readers 567 cards down column 1 before reaching column 2. **Do not reintroduce a column-dealing packer.**
- **The wall is `views/gallery/core/layout/` plus `ui/GalleryGrid.vue` for the boxes.** The live modes are **`masonry` and `fixed`** — `GridMode = 'masonry' | 'fixed'` (`core/types.ts:28`), `GRID_MODES` with default `gridMode: 'masonry'` (`core/store/prefs.ts:102`, `:120`), picked in `ui/SettingsToolbar.vue:196-201`. There is **no Bento and no «Ряды» in the live gallery**; those exist only in the discarded generation A.
- **The live gallery fetches the WHOLE collection and paginates client-side.** `core/data/media.ts:14-21` records the decision and its reason: the server caps `per_page` at 200 (`media_helpers.py:593`), so the 2832 rows arrive as **15 sequential requests**, and every downstream computed (`filtered` → `sorted` → `paged`, `pageCount`, and both `GalleryEmptyState` and `GalleryPagination`) keeps its meaning only because it sees the entire collection. This is a deliberate reversal of the old "server pagination, fetch-all forbidden" rule — read that file before "fixing" it back.
- **The wall's tag field answers the five `META_TAGS`.** `video`, `photo`, `gif`, `animated`, `sound` are pseudo-tags in `core/meta-tags.ts`; a pick goes through the SAME `store.toggleTag` a real chip uses, so it becomes a chip with its own glyph and a «not a tag» label. `photo` means "image with no non-meta tag" (the inverse of the server's `fetched`), `gif` is the `.gif` extension, and the other two are whole CSV elements — never substrings. This lives on the WALL, not on content-search: that page deliberately does not search the local library, and the `library` bucket plus its idle plate were removed the same day they were added (`048c774`).
- **Pagination on a phone is a real page picker.** The bar carries a VISIBLE numeric field (`p. [2] / 46`) and ten-page double chevrons; the desktop pager grows the same field at `--gv-pager-wide`. A phone also gets a pager ABOVE the wall (`ui/GalleryView.vue:233`), because the sticky chrome owns the bottom of the screen.
- **Comics own the phone viewport.** The catalog has title search, period and order filters and the same pager over the FILTERED set; the reader is `100dvh` with no app header, its bottom bar is retractable by swipe, and it carries its own chevron-down «hide» tab (`4b9122e`, `7d810f2`, `b699644`).
- **SFW reveal is ONE set per file.** Tile and viewer (desktop and phone) share it, so revealing either reveals both; `holdViewerReveal` keeps the term alive while the viewer is open and `releaseViewerReveal` replays the deferral when it closes. This reverses the old "revealing one surface never reveals the other" rule (`f3643cc`).
- **Every header control is a 44×44 plate on a phone.** `shared/AppHeader.vue` uses one `hdr-plate` recipe; mediavault has eight controls at 390px and collapses its four actions behind a single `⋯` plate (`f6c660c`). ≥600px is unchanged (`display: contents`).
- **`static/vue/src/components/masonry-wall.vue` is now a content-mgmt component.** Its legacy `column` mode is pinned to **5 production files / 6 mount sites** (`content-mgmt/components/tabs/ComicsTaggerTab.vue`, `.../tabs/FilesTab.vue`, `.../tagfetch/AutoResultsGrid.vue`, `content-mgmt/views/ComicsEditorView.vue`, `mediavault/components/ContentSearchResults.vue`) — untouched, do not refactor. Its `grid-span` mode has **0 production consumers**: the gallery stopped using `masonry-wall.vue` entirely. The comments claiming «grid-span exists for the gallery wall only» (`masonry-wall.vue`, `composables/useMasonry.ts:17`) are **stale**.
- **`components/masonryWallLayout.ts` (264 lines — an earlier revision of this file said 191, which was
  measured before the in-flow caption band landed: see `captionSpanFor` `:132` and `planGrid`'s
  `extraSpan` `:207-217`) is still pure and total**, but it now serves `masonry-wall.vue` only: `pitch = rowUnit + rowGap = 20 + 12 = 32px`; `MAX = floor(resolvedColWidth * 1.8 / pitch)`; aspect clamp `[0.55, 2.3333]`; an explicit `Number.isFinite` guard; `resolvedColWidth` measures the real track, never the density target. Whatever the wall, it stays full-bleed — **no `max-width` cap**, because `width: min(1060px, …)` is what killed gen4 and what gen1 fought.
- **`grid-auto-flow: dense` stays OFF.** It reorders visual vs DOM order; the reason is recorded in
  `planGrid`'s own docstring (`masonryWallLayout.ts:194-199`) and restated at `:234`, and it still
  governs `masonry-wall.vue`'s `grid-span` path.
- **`grid-auto-rows` is `var(--row-unit, 20px)` with `--row-unit` emitted from JS** (`gridWallStyle`), so the JS pitch and the real track cannot disagree (the bare-var form overflowed tall tiles in gen1). This applies to `masonry-wall.vue`; the live gallery positions absolutely and uses no row tracks.
- **Resolve a tile by `data-path`, never by sibling index** — masonry column grouping destroyed index identity.
- `stores/useGallery.ts` (**825 lines**, committed in `d24c926`) is the single Pinia store and is READ-ONLY to view code; differing behaviour goes in a view-local hook under `views/gallery/`. A whole-store spread drags selection state back.
- **VERIFICATION STATUS — scoped, and not as green as it reads.** The gallery HAS been seen in a browser: a Chromium session at **1440x900** against the live server on `:5050`, on **2026-10-12**. It found and fixed real defects (header occlusion, form-control font inheritance) and confirmed notch collapse with no pagination, the sidebar toggle, three card styles including hover AND keyboard reveal, `below` caption legibility, video preview `object-fit`, and — on the portal — the hover animation and i18n. **But the verified bytes were the Oct 11-12 revision of the tree, and the tree has moved since** (and has since been committed): `ui/GalleryTile.vue` was last written 2026-10-14 17:51 and `ui/GalleryGrid.vue` 2026-10-14 18:32. **NOT verified at all:** any other viewport width (the `599.98px` breakpoint, `360px`); the `below`-mode plate against the animated background was confirmed by screenshot only, at one size. **Task 34 (live performance measurement) is still open.** happy-dom has no layout engine, so no suite proves geometry, overflow or paint — never quote a green vitest run as visual proof, and quote the viewport with any visual claim. **The 2026-11-29 phone work (meta-tag chips, numeric pager, retractable comics bar, 44×44 header plates, shared SFW reveal) has NO recorded browser pass** — its suites are source-level only. Full detail and the whole known-gap list: `static/vue/src/mediavault/AGENTS.md`.

## GALLERY KNOWN GAPS — recorded, not fixed

- ~~**Hover overlay is keyboard-inaccessible.** `GalleryHoverOverlay.vue` reveals on `:hover` / `:focus-within` (`:68`) but the chips are non-focusable spans, so `:focus-within` never fires for a keyboard user. In the DEFAULT `simple` style a tile's tags are hover-only and no screen-reader path exists.~~ **RESOLVED 2026-10-12**, and the mechanism was replaced, not patched: `GalleryHoverOverlay.vue` no longer exists. The `simple` reveal now hangs off the tile ITSELF, which is a `<button>`, so `:focus-visible` matches (`views/gallery/ui/GalleryTile.vue:711-713`, rationale at `:674-691`). The hidden strip is deliberately NOT `display: none` / `visibility: hidden`, so it stays in the accessibility tree (`:682-686`). Confirmed in-browser at 1440x900: keyboard reveal works in all three card styles.
- **At 360px with the sidebar open the wall is unusable.** The sidebar card is pinned at 260px (`views/gallery/ui/GallerySidebar.css:71` `--gsb-column: calc(260px + var(--gsb-inset))`, `:228` `--gsb-panel-width: 260px`) with `flex-shrink: 0`, so the wall is whatever is left of 360px. The fix belongs in `GallerySidebar.css`, not in JS width sniffing. **Still arithmetic, not observation**: 360px has never been one of the widths checked, and the `8px 12px 24px` column padding the previous entry leaned on now appears nowhere under `views/gallery/`.
- **`--primary` / `--primary-alpha` / `--primary-hover` are read 21 times in the mediavault bundle and defined nowhere.** All reads are in the five `components/ContentSearch*.vue` files.
- **`--shadow` / `--overlay` are undefined in mediavault** (content-mgmt does define them, at `style.css:38` / `:39`). No space ladder, no shadow scale, no z-ladder; **18** `:root` tokens have no light override — measured, not counted by hand: 51 in `:root` vs 33 in `[data-theme="light"]` (`mediavault/style.css:42-131` / `:137-194`).
- ~~**The missing `portal` i18n namespace** is the cause of all 27 vitest failures.~~ **RESOLVED 2026-10-12.** The `portal` namespace was absent from `static/vue/src/i18n/locales/{en,ru}.json` while present in HEAD; restored by merging HEAD's namespace into both files at its original position (between `mv` and `auth`). That single gap WAS all 27 failures. Suite status moved on with the gallery: **measured 2026-10-16 at 132 passed files / 1649 passed tests / 0 failed, 2 expected-fail (1651 collected)** — the growth over the 2026-10-12 figure of 116 / 1269 is the untracked `GalleryUi*` / `GalleryCore*` suites. HEAD's namespace covered all 73 `portal.*` keys the code uses; `settings.showGalleryTags` in HEAD is a SUPERSEDED key, not a loss — the live one is `settings.galleryCardStyle.*`.
- **`sort` has no `ORDER BY path` tiebreaker** (`media_helpers.py:599-604`) → forward pagination duplicates and skips on ties. Backend, off-limits. Now moot for the LIVE gallery, which fetches the whole collection once — see GALLERY.
- ~~**Client-side `fetched` filter never reaches the server** (`useGallery.ts:190` vs `:374-383`), so `total` / `pages` describe the unfiltered set and the paginator misreports while the filter is active.~~ **RESOLVED in the live tree (measured 2026-10-16).** The rewritten store reads `fetched` as the **per-row payload flag the endpoint already computes** (`media_gallery.py:167`, `_has_non_meta_tags`) rather than re-deriving it client-side, and it exposes a `GalleryFeed` whose `total` is exactly `filtered.length` and `loaded` exactly `paged.length` — "a readout that cannot diverge from the array it summarises" (`stores/useGallery.ts:125-150`, rationale at `:216-240`). The old line refs point into a file that has since grown to 825 lines.
- **`uv run ruff check tests/` is GREEN as of 2026-10-16.** The CI lint gate had been red for an owner decision; the owner took it and both errors were fixed with `uv run ruff check tests/ --fix` (`Found 2 errors (2 fixed, 0 remaining)` → `All checks passed!`): `F401` unused `import json` at `tests/test_vault.py:7` (every other `json` in that file is a `json=` kwarg or `.json()`, never the module) and `W292` no newline at EOF at `tests/test_auto_scanned_paths.py:105`. The two touched files re-run as 11 passed / 1 failed, and the one failure is the pre-existing isolation case `test_vault_settings_keys_accepted` (it asserts cryptomator-cli is absent; `/usr/bin/cryptomator-cli` exists on this machine). `src/` is still NOT linted (127 errors, not a gate).

## DATA FACTS THAT CONSTRAIN ANY GALLERY UI
Measured from the live DB on 2026-10-16 (`~/.local/share/MediaVault/MediaVaultDataBase.db`, read with
`sqlite3 -readonly`): **2832 files — 2747 image, 85 video, and no other type.**
- `files.width`/`height` exist since the baseline migration (`61d7cb7f61ee:62-63`) and the endpoint
  SELECTs them (`media_gallery.py:149` paged, `:155` fetch-all). **2746 of the 2747 images have real
  values**; exactly 1 image is `0/0`. The live packers consume them in `core/layout/masonry.ts` and
  `core/preview/thumb-ratio.ts` (which returns `DEFAULT_RATIO` for a non-positive pair).
- **`0/0` is NORMAL**, not an error: the column default is 0, `get_image_dimensions` returns `(0, 0)`
  when PIL fails (`media_helpers.py:245`), and `aspect-ratio: 0/0` is invalid CSS. ⚠ **All 85 videos
  now carry REAL dimensions** — the old "all 85 videos are 0/0" is stale; the video branch probes them
  through `_video_dimensions_sync` (ffprobe) instead of returning `(0, 0)`.
- **Aspect distribution, images only — re-measured and it still matches the old figures exactly:**
  `<0.6` = 100, `0.6–0.95` = 2265 (**80% portrait**), square = 74, `1.05–1.6` = 268, `>1.6` = 39;
  Σ = 2746. Max AR 2.3897, min 0.0334. Counted over `type='image'`: including the 85 videos shifts
  every bucket (128 / 2280 / 78 / 274 / 71), so **say which population a number describes.**
- **Thumbnails are centre-cropped to 21:9** outside AR [0.4286, 2.3333] —
  `services/thumbnail.py:34-58` (`_prepare_image_thumb`), with the bound declared as
  `_THUMB_RATIO_LIMIT = 21/9` at `config.py:157` (rationale comment `:148-156`). `config.py:45` is a
  DIFFERENT thing — `ASPECT_RATIO_RE`, which parses `"16:9"` strings. The served aspect
  can therefore DIFFER from the payload aspect → `object-fit: cover` is mandatory. **16 rows sit
  outside the bound.** `/api/thumbnail` (`routes/media.py:899`) NEVER serves the original: it answers
  only the AVIF it produced, or `415 {'error':'thumbnail_unavailable'}`. That is a security fix, not a
  simplification — the old fallback handed an untouched `.svg`/`.html`/`.js` from the library inline,
  typed from its extension, so a link to the endpoint ran attacker script on the app origin. SVG is
  also absent from `media_serve.py`'s inline allow-list, so a non-image leaves as
  `application/octet-stream` + attachment + `nosniff`, and `_relocated_within_roots()` re-runs
  containment on the `realpath` after relocation. The endpoint still blocks a worker thread on a cold
  cache (`:956`).
- **`sort` has no `ORDER BY path` tiebreaker** (`media_helpers.py:431-434`) → forward pagination
  duplicates and skips on ties.
- ~~**`fetched` is client-side only** (`useGallery.ts:80,162-163,415`) → `total`/`pages` reflect the
  UNFILTERED set, so the paginator lies while it is active.~~ **RESOLVED** in the live tree — see
  GALLERY KNOWN GAPS.
- **Columns nothing documents, all measured:** `folder_type` = `downloads` 2222 / `gallery` 610;
  `source_site` = NULL 1810, `nhentai` 488, `rule34` 411, `danbooru` 71, `joyreactor` 52;
  `content_class` is filled on all 2832 rows while `content_rating` is filled on **0** — a column that
  exists and is never written; `phash` is filled on 2745. **There is no `kind` column**: the
  image/video discriminator is `type`.
- Comic PAGES are also `files` rows WITH dimensions (`routes/comics/tags.py:79-88`), so
  `?folder=comics` is dimension-aware; the comics catalog itself has no dimensions at all.

## FRONTEND FACTS
- **ONE build (2026-11-09), TWO steps since 2026-11-15**: a single `vite.config.ts` with
  `BUILD_STEP` in {`apps`, `shell`} — `apps` (the five SPA entries, one shared module graph),
  `shell` (`dist/shell/boot.js`, the pre-paint boot). `bun run build` =
  `vue-tsc --noEmit && vite build && BUILD_STEP=shell vite build`.
  **The third step, `BUILD_STEP=lightbox` (`index.html`/`src/main.ts` → `dist/lightbox.js` +
  `dist/mediavault-vue.css`), is DELETED** with `templates/base.html` — the only page that ever
  loaded it (every SPA mounts `mountLightbox()` from its own entry). The five `vite.*.config.ts`
  files and `concurrently` are gone; `cssCodeSplit` is `true`
  (with `false` all five apps collapsed into one 376 KB stylesheet). dist: 10 MB → **4.3 MB**,
  JS 4426 → 2210 KB; 16 chunks shared by ≥2 apps.
- **The frontend package manager is BUN (1.4.4), not npm.** `static/vue/bun.lock` (text format,
  `lockfileVersion: 2`) is the lockfile of record; `bun install` migrated it from npm's
  `package-lock.json` with an IDENTICAL resolution — 294/294 `name@version` specs, zero drift. Bumped 2026-11-09
to vue 3.5.45 / vue-router 5.4 / pinia 4.1 / vue-i18n 11.4.18 / motion-v 2.11.1 / vite 8.3.7 / vitest 5.1.
  `package-lock.json` is still committed on purpose: `src/__tests__/motionPluginSources.ts:88` reads
  its bytes (`LOCK_PATH`), and deleting it fails 4 assertions in `MotionPluginWiring.test.ts`. Nothing
  installs from it any more; remove only together with that guard.
- Tailwind v4 ONLY in lightbox and content-mgmt. **No `tailwind.config.*`, no `postcss.config.*`, no
  `@theme` anywhere.** The other four builds use hand-rolled `:root` blocks.
- **Token dialects DIVERGE and are not portable.** `--accent`: portal `#6366f1`, mediavault/admin/
  settings `#64b5f6`, content-mgmt `#f59e0b`. `--radius`: portal `20px`, mediavault `8px`. Portal uses
  `--fg`/`--fg-dim` where others use `--text`/`--text2`.
- `--v2c-*` (10 tokens) is PROTECTED. **Re-measured: 189 live `var(--v2c-…)` reads, 73 of them inside
  `src/portal/style.css`** — the old "76 / 62" was an undercount. `GalleryV2Chrome.test.ts` and
  `GalleryV2Motion.test.ts`, previously cited as pinning them by raw string, are **deleted** (their
  paths still sit in the index as `D`); today's pin is `__tests__/MediaVaultTokens.test.ts`. ADD
  tokens, never rename or delete.
- **Measured defects in the gallery token layer:** `--shadow` and `--overlay` are NOT DEFINED so they
  resolve to nothing; so are `--primary` / `--primary-alpha` / `--primary-hover` (21 reads, 0 defs);
  there is no space ladder, no shadow scale, no z-ladder; and **18** tokens have NO light-theme
  override (51 in `:root` vs 33 in `[data-theme="light"]`), all 5 `--pt-*` status colours and `--font`
  / `--font-display` among them. `--v2c-primary`
  now DOES have a light override, so the old "including `--v2c-primary`" line is stale.
- **Fonts (owner decision 2026-10-08): IBM Plex Sans for body, Unbounded for headings.**
  `mediavault/style.css:7` / `:15-17` import them; `--font` = IBM, `--font-display` = Unbounded
  **first**, IBM as fallback. Pinned by `static/vue/src/__tests__/MediaVaultFonts.test.ts`.
- TS `strict` + `verbatimModuleSyntax` (so `import type` is mandatory) + `@/*` → `src/*`.
  Icons: `@phosphor-icons/vue` only.
- `window.innerWidth` is banned; **12 suites** assert its absence and there are ZERO code reads (every
  occurrence under `src/` is a comment saying it is banned). The one real read in the repo is legacy:
  `static/legacy/shared/gallery/gallery.js:285` — a file that no longer exists (`9a213de`); it is kept here only as the record of the one real `innerWidth` read the repo ever had. `.desktop-only` exists only in legacy CSS, never in Vue.
- Portal serves 3 pages from ONE bundle via mount-id sniffing (`src/portal/portal.ts:4`).
  `static/vue/*.html` are build inputs only; production serves `templates/`.

## ONE ERROR IN THE PREVIOUS KB — corrected here
1. **`static/vue/style.css` is NOT a live design-token source and no longer exists.** The
   `src/style.css` that used to be cited here was **one line**, `@import "tailwindcss";`, the deleted
   lightbox build's stylesheet, containing zero `:root` tokens; it went with `src/main.ts` on
   2026-11-15. The live hand-rolled layer for galleries is `static/vue/src/mediavault/style.css`; each
   other build has its own (`admin`, `content-mgmt`, `settings`, `portal`). Per-build `style.css` files
   hold the blocks.

_(A second item here used to correct the plugin block-set line numbers in `src/plugins/security.py`.
That file was deleted in pass 2c, so there is nothing left to correct.)_

## CONVENTIONS
- **CI lives in `.gitea/workflows/` — there is no `.github/` at all.** `ci.yml` triggers only on the
  `v1.4.7.2-vue-ts` branch: backend = `uv sync` → `uv lock --check` → `uv run ruff check tests/` →
  `uv run pytest tests/ -v`; frontend = `bun install --frozen-lockfile` → `bun audit --audit-level=high` →
  `bunx vitest run` → `bun run build`. **Playwright e2e is NOT run in CI.** `docs.yml` rebuilds MkDocs on
  `docs/**`. The frontend audit gate is RED as of 2026-11-04 (vite 8.2.2, vue-i18n 11.4.10) under BOTH
  `bun audit` and the `npm audit` it replaced — pre-existing, not a migration regression.
- Ruff scope is `tests/` ONLY (`src/` is not linted): line-length 120, `select = E,F,W,I,UP,B,SIM`,
  `ignore = E501,B008,SIM108`, `per-file-ignores {"tests/conftest.py"=["E402"]}`. Single quotes come
  from the FORMATTER (`quote-style = "single"`), not the linter.
- pytest: `testpaths=["tests"]`, `pythonpath=["src"]`, `asyncio_mode="auto"`,
  `addopts="-v --tb=short --cov=src --cov-report=term-missing"` → coverage is ON by default. The
  "`--no-cov` is forbidden" rule is CONVENTION — nothing in config enforces it. Imports read
  `from app import ...`.
- DB work: `async with get_async_session()` + explicit `await session.commit()`. No unit of work,
  no implicit commit, `session.rollback()` appears nowhere in `src/app`.
- Background work only via `state.spawn_task(name, coro)`.
- Never DROP TABLE; DELETE + VACUUM. Tags dual-written (see above).
- i18n is dual and hand-synced: backend `src/app/i18n.py` LOCALE ↔ `static/vue/src/i18n/`.
- Commit messages Russian; `docs/` updated in the SAME commit.
- Mobile/responsive: CSS media queries or the composables, never width sniffing in JS.
- Dark is the base `:root`; light is a COLOURS-ONLY `[data-theme="light"]` override AFTER it. Never
  `prefers-color-scheme`. Accent is never a small-text colour (`#6366f1` on `#121212` = 4.19:1).
  Spacing ladder 4,8,12,16,20,24,32,40,48 (+6) is unbreakable — grid gap is 12; 14/18/28/34 are not
  on it. Never `backdrop-filter` on a repeating grid element.

## ANTI-PATTERNS (THIS PROJECT)
- Widening the static allow-list (`__init__.py:419-423` serves only `css,dist,favicon,fonts,legacy`)
  re-opens source disclosure; enforced by `tests/test_unauthorized_access.py:166-174`.
- Reordering `tests/conftest.py` imports (engine-at-import breaks). Confusing pytest `admin/admin123`
  with e2e credentials against the live DB.
- Touching `get_db()` (deprecated, 2 call sites) or expecting a CORS/GZip layer that does not exist
  — and remember the CSRF middleware now sits between the session and the request context, so a new
  mutating endpoint needs no change but a new **fetch** call site must send `X-CSRF-Token`.
- Renaming CSS selectors freely (vitest `cssBlock()` asserts raw strings).
- `except BaseException` at `routes/db_mgmt.py:148`; ~39 multiline `except → pass/continue` swallows.
- AUR `pkgver` bump with no release tag (breaks the source URL).
- Assuming the ORM is the runtime data path, or that `metrics_history` has a model.
- **Forking the gallery into yet another generation.** Four have shipped and three were discarded; the
  newest one (`views/gallery/`) was untracked until `d24c926` and is in git now, so there is no excuse
  left to start fresh. The packing rule is settled — row-major, absolute boxes — so change
  `core/layout/masonry.ts` and let `GalleryGrid` keep using it instead of forking the chrome again.
- ~~**Touching `views/gallery/` before it is committed.**~~ **RESOLVED 2026-10-16** — the gallery is
  committed (`d24c926`), so `git clean -fd` no longer destroys it. The general form still holds for
  whatever is dirty next: read `git status` before any `git clean`/`git stash`/blanket `git checkout`.
- ~~**Reporting the gallery as visually verified.** It has not been seen in a browser; see the
  VERIFICATION STATUS bullet.~~ **RESOLVED 2026-10-12**: it HAS been seen, in Chromium at 1440x900.
  The live anti-pattern is the mirror of the old one: **one width is not coverage**, and never quote
  a green vitest/happy-dom run as visual proof. Quote the viewport; see the VERIFICATION STATUS bullet.

## COMMANDS
```bash
uv run python src/run.py                    # :5050, exclusive flock on {DB_DIR}/.mediavault.lock, SystemExit(2) on contention
uv run pytest tests/ -v                     # sequential = truth; coverage always on
uv run pytest tests/ -q -n 8 -p xdist       # ~69s parallel, order-dependent failures appear
uv run ruff check tests/                    # CI lint scope — GREEN as of 2026-10-16; src/ is not linted at all (127 errors if you try)
cd static/vue && bun run build              # vue-tsc + 6 Vite builds → ../dist/ (lightbox first, then the 5 in parallel)
cd static/vue && bun run test / test:e2e    # vitest / playwright (e2e needs a live :5050, and is NOT run in CI)
uv run mkdocs serve -f docs/mkdocs.yml      # docs_dir: ".", site_dir: ../site → build from repo ROOT only
```

> ⚠ **`docs/visions/` DOES NOT EXIST in this tree** — not on disk, not in the index, and not in the
> history of any branch (`git log --all -- docs/visions` is empty). The previous revision of this file
> documented a 13-gate `gates.mjs` harness there and called three probes under it permanent regression
> guards (`negative-control`, `ramp-negative-probe`, `objectfit-negative-probe`). **None of them is
> present, so none of those commands can run.** The harness's central lesson is kept because it was
> earned and is still true: gates that measure *geometry and colour* are **silent on layout and
> typography defects inside the chrome** — one recorded run had every gate pass while
> `.panel{overflow:hidden}` shaved the first and last characters off a readout that had no horizontal
> padding. **A green harness is a necessary condition, never a sufficient one. Look at the artifact.**
> Whether the harness comes back or is dropped for good is the owner's call, deliberately left open here.

## NOTES
- **Test baseline re-MEASURED 2026-10-16: 1116 passed / 12 failed / 1128 collected** (`uv run pytest
  tests/ -q`, sequential, 418 s, coverage TOTAL 63%). The previously documented "789 / 15 / 804" is
  stale — the suite has grown by a third since. **Only 2 of the 12 reproduce in isolation**
  (`test_vault.py::test_vault_settings_keys_accepted`, which asserts cryptomator-cli is absent, and
  `test_w5_7_download_matrix.py::test_device_pipe_open_for_user`); re-running just those six files gives
  **2 failed / 99 passed**. The other 10 are order-dependent and appear only in a full sequential run:
  `test_auto_scan_excludes_managed_galleries.py` (3), `test_auto_scan_folders.py` (3),
  `test_metrics_endpoint.py` (1), `test_security_fixes.py` (3). The old "4 failures in
  `test_tagfetch_check_status.py`" no longer reproduce at all. Sequential is truth.
- Frontend baseline **RE-MEASURED 2026-11-04 under bun 1.4.4: `bunx vitest run` = 133 passed files /
  1662 passed tests / 1 failed, 2 expected-fail (134 files, 1665 collected)**; `bun run type-check`
  exit 0; `bun run build` exit 0, all six bundles emitted. The one red suite is
  `ComicViewerSpread.test.ts` and it is a SOURCE/test mismatch, not a toolchain one: `ComicViewer.vue`
  gained a `Full screen` button inside `.cv-tool-group` (`:304-305`) and the test at `:104-107` still
  expects exactly three labels. It fails identically under `npx vitest run`. The 2026-10-16 figure
  (`132 passed files / 1649 passed tests / 0 failed`, `npx vitest run`) predates that button and the
  two suites that arrived with it — still green — and bigger:
  the 2026-10-12 figure was 116 files / 1269 tests, and the whole growth is the `GalleryUi*` /
  `GalleryCore*` / `GalleryTile*` suites that arrived with the current gallery (untracked until
  `d24c926`, tracked since). There is
  **no red baseline any more**. The 2026-10-08 figure (`3 failed files / 27 failed tests` against 137
  passed files / 1305 passed tests) is **obsolete** and kept only as a record: every one of those 27
  failures traced to the missing `portal` i18n namespace, restored 2026-10-12 (see GALLERY KNOWN GAPS).
- **Counts here drift with every pass, and `git ls-files` was unreliable in BOTH directions until the
  tree was committed.** Post-commit measurement, 2026-10-16: `static/vue` = **325 tracked code files /
  83734 LOC** (243 `.ts` / 82 `.vue` + 14 `.css`); `tests` = **106 tracked `.py` / 21380 LOC**; `src` =
  **104 `.py` / 23114**; repo-wide **554 code files / 186278 LOC** and **0 tracked-but-deleted**. The
  pre-commit tree reported 290 tracked / 70 deleted / 325 on disk and 60 / 106 for `tests`, and the pass
  before that 306 / 72 / 365 and 59 / 83 — different numbers for a tree that had one generation added
  and another discarded in between. **Do not quote a count without saying which tool produced it** (and
  after any large commit, re-measure: `git ls-files` and `find` agree only while the tree is clean).
- **Largest genuine unfinished work:** FIVE identical `# TODO(db_index): unify with
  services/db_index.index_downloaded_file` markers (`tasks/scan_full.py:212`, `tasks/scan_quick.py:140`,
  `tasks/tagfetch_gallery.py:183`, `tasks/tagfetch_comics.py:191`,
  `services/download_original.py:123`). Zero FIXME, zero HACK anywhere.
- Alembic programmatic call is cwd-independent (absolute ini path + `%(here)s`), runs in a thread
  because `env.py` calls `asyncio.run()`, is non-fatal on failure, and sets
  `cfg.config_file_name = None` first so `fileConfig(disable_existing_loggers=True)` does not disable
  app loggers. The `alembic` CLI still needs `cwd=src/`.
- DB pragmas WAL + `busy_timeout=30000` + `synchronous=NORMAL` are set by an event listener
  (`database.py:137-144`), not by aiosqlite.
- **`desing.md` / `desing-v2.md` are IN GIT but DELETED ON DISK**, and the owner states the deletion is
  deliberate ("я удалил эти файлы специально, так как они не выполняли нужную мне функцию"). Do **NOT**
  restore them with `git show`, which is what a previous pass did on 2026-10-02 — a KB that restores
  files the owner deleted is fighting its own repo. `DESIGN.md`, the original gallery design doc, is
  **PERMANENTLY LOST** — no file, no git history — yet `docs/gallery-vue-qa-sweep.md:11` still cites
  its sections, and **every live file that used to cite it is gone**: `FlowGrid.vue`,
  `V2MasonryGrid.vue`, `V2BentoGrid.vue`, `views/GalleryVueView.vue` and
  `__tests__/{FlowGrid,SearchBar,TagSidebar}.test.ts` were all deleted with the dead generations.
- **LIVE vs DEAD visual direction** — recorded from the now-deleted `desing-v2.md:3-7` and kept because
  the code still obeys it: the PORTAL is live (gradient, glass, tonal M3, 20/12px radii, indigo
  `#6366f1`); the SETTINGS page is explicitly dead (flat monochrome, Material blue `#64b5f6`, 8px, no
  glass). The `--gv4-*` namespace is an orphan from that doc (68 mentions in it, 0 in `src/`).
- `.gitignore:49-52` — **RESOLVED 2026-10-03.** It listed `src/AGENTS.md` under
  `# AGENTS.md copies (root only)` (added 2026-07-25 in a commit about moving `web_app.py`). It
  targeted duplicate copies, but the repo has since grown 17 nested knowledge bases under `src/`, so
  the rule silently dropped one maintained KB from every clone. `src/AGENTS.md` was removed from the
  list; only `templates/AGENTS.md` remains. **Measured after the fix, and re-confirmed post-commit:
  18 real KBs (root + 17 nested, one fewer after pass 2c deleted `src/plugins/AGENTS.md`) and all 18
  are tracked — the 7 that were "awaiting `git add`" were committed in the KB commit.** The 12 `.omo/agents-baseline-*/` snapshots are also ignored, correctly:
  they are backups, not source.
  Counting lesson: `git ls-files -co --exclude-standard` **cannot** find ignored files — it filters them
  out by design, so any KB census built on it undercounts (it reported 19 instead of 31 on disk).
- Dead weight to ignore: `static/lib/three.module.js` (25% of repo LOC; its only two references are
  a "dead, no runtime consumers" comment at `__init__.py:418` and the security test that asserts it is
  NOT served), `static/vue/src/App.vue` (zero importers — all `App*.vue` grep hits are other files),
  `scripts/i18n-check.py` (standalone, not in CI). `static/css/` (incl. `mediavault-vue.css`, the
  committed duplicate of a Vite OUTPUT name) and `static/fonts/` were DELETED 2026-11-15 — their only
  reader was `templates/base.html`, also deleted; every SPA bundles its own CSS and woff2. The "Three.js BG" README claim was
  **RESOLVED 2026-10-03** — re-verified dead first (zero imports across `src/`, `templates/`,
  `static/vue/src`; only the "no runtime consumers" comment and the security test
  that asserts it is NOT served), then the false row was removed from BOTH `README.md` and
  `README.ru.md`. `static/lib/three.module.js` itself is still on disk, so the security test that
  references it still has a subject; deleting the file would break that test.
- `.omo/` is gitignored yet ~958 files are tracked there = **62.0% of the 1544 tracked files in the
  repo**. Never source of truth.
- **Subdirectory knowledge bases (17):** `src`, `src/alembic`, `src/app`, `src/app/routes`,
  `src/app/routes/comics`, `src/app/services`, `src/app/tasks`, `src/backends`,
  `static/vue` (+`src/admin`, +`src/content-mgmt`), `static/vue/src/mediavault`,
  `static/vue/src/portal`, `static/vue/src/shared`, `tests`, `docs`.
  `src/plugins/AGENTS.md` went with its directory in pass 2c (18 → 17), so `git ls-files | grep -c
  'AGENTS.md$'` is 18 now (root + 17 nested). No KB covers `src/sources/` yet.