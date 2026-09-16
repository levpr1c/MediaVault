# PROJECT KNOWLEDGE BASE

**Generated:** 2026-09-07
**Commit:** 5062201
**Branch:** v1.4.7.2-vue-ts

## OVERVIEW
Local web tool (FastAPI + SQLAlchemy 2.x async + Granian; Vue 3 + TS + Vite ×6; legacy vanilla JS) for collecting, tagging and viewing media with Rule34/Danbooru tags, comics reader, gallery lightbox, plugin system. Subapps: **MediaVault** (gallery/comics/search), **Content Mgmt** (tags/tagfetch/content-search), **Admin** (access/DB/keys/plugins/metrics), portal (login/home/setup), settings.

## STRUCTURE
```
MediaVault/
├── src/                 # ⚠ NOT a package: no src/__init__.py, [tool.uv] package=false
│   ├── run.py           # Granian entry: app:create_app; workers FORCED=1 (:48-49, --workers ignored)
│   ├── credential_store.py  # KeyringStore (get/set/delete/is_available) + env fallback
│   ├── alembic.ini + alembic/  # 5 revisions, INSIDE src/ → run from src/ cwd
│   ├── app/             # create_app() + 15 routers + services/ + tasks/ (→ its AGENTS.md)
│   ├── backends/        # ApiRawBackend + 2 JoyReactor clients sharing transport.py (→ own AGENTS.md)
│   └── plugins/         # BasePlugin ABC + PluginManager + AST-guard (mechanism only)
├── static/
│   ├── vue/             # 6 independent Vite builds → dist/ (→ own AGENTS.md); src/vue/ NOT mounted
│   ├── legacy/          # vanilla JS, load order = base.html contract (→ own AGENTS.md)
│   ├── css/ fonts/ favicon/   # served at /static/{css,fonts,favicon} (allow-list!)
│   ├── lib/             # ⚠ DEAD: three.module.js, zero refs
│   └── dist/            # ⚠ BUILD OUTPUT, gitignored — npm run build first
├── templates/           # base.html = legacy master; *_SPA shells standalone; gallery = legacy full-reload island
├── tests/               # pytest, sacred conftest order, admin/admin123 (→ own AGENTS.md)
├── docs/                # MkDocs RU, same-commit rule (→ own AGENTS.md)
└── packaging/aur/       # mediavault-bin; STALE pkgver 1.4.5 (no release workflow)
```

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| App bootstrap | `src/app/__init__.py` | create_app(): middleware→mounts→plugins→15 routers INSIDE fn; lifespan has NO shutdown section (port-hang) |
| HTTP endpoints | `src/app/routes/` | 15 routers; comics = SUBPACKAGE (crud/tags/metadata/common) |
| ORM models | `src/app/models.py` | 11 models; schema = Alembic ONLY, never raw DDL |
| DB access | `src/app/database.py` | engine created AT IMPORT; async session primary; sync get_db() DEPRECATED |
| Auth | `src/app/auth.py` | Depends() async / _check sync; session cookie; god/admin/moderator/user + TOTP |
| Settings | `POST /api/settings` → `services/settings_ops.py` | ~/.config/MediaVault/settings.json, 5s TTL |
| Vault hook (existing) | `routes/content_search.py:342` | `'Cryptomator' in media_dir` mount-check branch |
| Unmount guards (existing) | `tasks/scan_quick.py` stale-skip, `database.py` relocate-guard | empty media_dir ⇒ preserve DB rows |
| Media serving | `routes/media.py` → `services/media_serve.py` | SafeFileResponse + Range; ↔ test_security_fixes.py (42 tests) |
| Downloads | `services/download_original.py` | writes media_dir/Downloads (inside vault when mounted) |
| Realtime | `routes/realtime.py` | SSE scan-progress broadcast (vault state can ride it) |
| Lightbox | `static/vue/src/lightbox/mount.ts` | window.Lb singleton, double-mount guard |
| Gallery (legacy!) | `templates/shared/gallery.html` + `static/legacy/.../gallery.js` | ONLY major plain-JS component; full-reload island |
| Tests | `tests/` + `static/vue/src/__tests__/` + `static/vue/tests/e2e/` | pytest / vitest / playwright; e2e creds admin/admin (live DB) |

## CODE MAP
> Centrality unmeasured (no py/vue LSP server); grounded in source reads + 8 explore agents.

| Symbol | Type | Location | Role |
|--------|------|----------|------|
| `create_app` | factory | src/app/__init__.py:191 | bootstrap |
| `lifespan` | asyncctx | src/app/__init__.py:112 | backup→alembic→seed→metrics task |
| `spawn_task` | func | src/app/state.py | fire-and-forget + _bg_tasks guard |
| `require_permission` | dep | src/app/routes/admin.py | security gate, 6-router blast radius |
| `_safe_media_path` | func | src/app/config.py:186 | SSRF containment boundary |
| `query_gallery` | func | services/media_gallery.py:24 | server pagination (page/per_page≤200) |
| `mountLightbox` | func | static/vue/src/lightbox/mount.ts | window.Lb singleton |
| `ComicViewer` | SFC | static/vue/src/shared/viewer/ComicViewer.vue | cross-build reader (5+ importers) |

## CONVENTIONS
- Ruff CI = `tests/` ONLY; single quotes; line 120 (E501 off); B008 off (Depends pattern)
- pytest: `asyncio_mode=auto`, `pythonpath=["src"]`, coverage ALWAYS on, `from app import`
- Logging ONLY `log_*` (helpers.py); API errors `{'error': snake}` via global handlers; NEVER leak str(exc)
- DB: NEVER DROP TABLE (DELETE+VACUUM); raw text() + ORM coexist; tags dual-stored (files.tags CSV + tag_category_members)
- TS strict + verbatimModuleSyntax (`import type`); 6 builds (Tailwind ONLY lightbox+content-mgmt); motion-v + reduced-motion gate; phosphor icons
- Mobile: NO window.innerWidth (CSS/.desktop-only or composables)
- Docs updated SAME COMMIT; commit messages Russian; i18n dual-system (backend LOCALE ↔ vue-i18n) synced manually

## ANTI-PATTERNS (THIS PROJECT)
- Revert allow-list static mounts → re-opens source disclosure; `static/vue/`, `static/lib/` NEVER served
- Reorder conftest.py imports (engine-at-import breaks); confuse admin/admin123 (pytest) with admin/admin (e2e live)
- Touch `get_db()` (deprecated), `@api_error_handler` (dead), `backends/status` no-op, `static/lib/` corpse
- Rename CSS selectors freely (vitest cssBlock() asserts raw strings)
- `Image.MAX_IMAGE_PIXELS = None` (media_helpers.py:208) — decompression-bomb risk
- `except BaseException` (db_mgmt.py:142); 47× swallowed `except:pass` (scan_markers/media_helpers/tag_resolver)
- AUR pkgver bump without release tag (breaks source URL)

## COMMANDS
```bash
uv run python src/run.py                    # :5050 (workers=1 forced)
uv run pytest tests/ -v                     # backend, coverage always on
uv run ruff check tests/                    # lint scope = tests/ only
cd static/vue && npm run build              # vue-tsc + 6 Vite builds → ../dist/
cd static/vue && npm run test / test:e2e    # vitest / playwright (needs live :5050)
uv run mkdocs serve -f docs/mkdocs.yml      # docs preview (from root)
```

## NOTES
- Gotchas: SECRET `secret_key` persists in settings; `uv lock --check` gates CI; 4 pre-existing failures (test_tagfetch_check_status); e2e self-skip without server; `_LIVE_CM_SPA_PATHS` ↔ content-mgmt/router.ts sync; `src/`+`templates/` AGENTS.md gitignored (root-level only).
- Cleanup backlog (verified): config re-export shims; media-helper dupes (→media_helpers); DB-index block ×6 (→db_index); JR client-selection factory; shared Vue modules (color/tags/api/modal) under src/shared/; i18n LOCALE split; admin.py permissions.py extraction.
- Subdocs: src/app, routes, services, tasks, backends, static/vue (+admin, +content-mgmt), static/legacy, tests, docs.
