# src/app/routes/comics/ — comics catalog subpackage

## OVERVIEW
5 tracked `.py` / 885 LOC, 0 subdirs, 16 endpoint decorators (`git ls-files` + `grep -c`). SUBPACKAGE:
`__init__.py` builds one `comics_router` and re-includes three bare `router = APIRouter()` objects.
`src/app/routes/AGENTS.md` counts 17 top-level routers and never mentions these three.

```
src/app/routes/comics/            # 5 tracked .py / 885 LOC (git ls-files)
├── __init__.py                   # 153 — comics_router + upload-file + import-cbz
├── crud.py                       # 319 — 8 endpoints: search/list/add/delete/get/update/split/merge
├── tags.py                       # 217 — 4 endpoints: page tag/untag, comic tags, reorder
├── metadata.py                   # 148 — 2 endpoints: metadata-export / metadata-import
└── common.py                     #  48 — 0 endpoints: settings wrappers + filename/caps helpers
```

## WHERE TO LOOK

| Want | Where |
|---|---|
| Catalog: `search` · `list` · `get` · `add` · `delete` · `update` · `split` · `merge` | `crud.py:26`, `:53`, `:128`, `:77`, `:111`, `:161`, `:213`, `:269` |
| Page tag/untag · comic tags · page reorder | `tags.py:32`, `:120`, `:162`, `:183` |
| Router assembly + seams · `/upload-file` · `/import-cbz` · `_secure_write_bytes` | `__init__.py:42-45`, `:74`, `:102`, `:48-71` |
| Upload caps (20 MB/img · 500 entries · 200 MB · 20 MB/entry) · schemas · ORM paths | `config.py:152-155`, `schemas.py:90-124`, `models.py:218`, `:251` |

## ITS OWN TABLES, ITS OWN QUERY PATH

- The catalog uses `comics` + `comic_pages` and **never** goes through
  `services/media_gallery.query_gallery`: raw `sqlalchemy.text()` + explicit commit, no ORM query.
- `cover` is a PATH STRING, not a URL. `cover_path` is nullable, so `search` and `list` each run a
  correlated subquery for page 1 and fall back to it: `crud.py:36` → `:46`, `:60` → `:68`.
  `POST /api/comics/get` does NOT fall back — it returns `cover_path` verbatim (`crud.py:154`).
- **No width/height anywhere in the comics shape.** Neither table has a dimension column and no
  schema in `schemas.py:90-124` carries one. **BUT** comic pages are also ordinary `files` rows WITH
  real dimensions: tagging a page for the first time inserts one via `get_image_dimensions()`
  (`tags.py:79-88`). So `GET /api/gallery?folder=comics` IS dimension-aware; the comics API is not.
- `folder=comics` resolves by PATH LIKE, never by `folder_type` (`media_helpers.py:132-141`):
  `path LIKE '<comics_dir>/%' OR path LIKE '<downloads_dir>/nhentai/%'`.

- The reader pays for that: `static/vue/src/shared/viewer/ComicViewer.vue` (710 LOC, cross-build)
  has zero `aspect-ratio` and zero `naturalWidth`; pages are `max-width: 100%; height: auto`
  (`:371-378`, `:455-462`, `:544-551`), and `components/LightboxManga.vue` waits on `img.onload` for
  EVERY page of a spread before flipping it (`:160`, `:170`, `:175`, via
  `shared/viewer/spreadLayout.ts:30`). That CLS is what a dimension payload would remove.
  `window.innerWidth` is banned, so never "fix" it by sniffing widths.

## CONVENTIONS

- Sub-routers are named `router`; only `__init__.py` builds the public one, so a new endpoint means
  a decorator in a submodule, not a fourth `include_router`. All handlers are `async def`, session
  + `text(...)` + explicit commit.
- Auth is `Depends` only: `require_admin` (crud add/delete/update, all of tags, both metadata
  endpoints), `require_auth` (search/list/get), `require_permission('comics-edit')` (split, merge,
  both upload routes). No sync `_admin_required(request)` bodies here.
- Bodies are read raw (`await request.json()`) and hand-validated; `bool` is rejected where an `int`
  is required (`crud.py:224`, `:277`), since `isinstance(True, int)`. `common.py` and `__init__.py`
  hold module-top seams so tests can patch `_settings` and the `_CBZ_*` caps.

## ANTI-PATTERNS (THIS PROJECT)

- **Never route a comics query through `query_gallery`,** and never add a column to `comics` /
  `comic_pages` without an Alembic revision. Alembic is the only schema owner; never DDL by hand.
- **Never skip `_secure_write_bytes` for a new write.** It writes, proves containment via
  `_safe_media_path`, then DELETES the file if the proof fails (`__init__.py:66-70`).
- **Do not assume DB-stored page paths are safe.** `POST /api/comics/add` inserts `paths` from the
  body with no traversal or containment check (`crud.py:83`); only the upload routes sanitize.
  `metadata-export` then writes `metadata.json` into a folder derived from that path (`metadata.py:79-81`).
- **Never reuse `metadata.py:64-68`'s f-string SQL as a template:** it interpolates only generated
  `:t0…` placeholder NAMES, values stay bound, and a user-derived NAME would be injection.
- **Never add a `sync def` handler or a per-route try/except** that renders HTML; the two global
  handlers in `app/__init__.py` own error output. And `crud.py:89` is dead code — delete or use it.

## COMMANDS
```bash
uv run pytest tests/ -k comics -v   # 4 comics test files; ruff lints tests/ only, src/ is not gated
```

## NOTES

- `__init__.py:5-9`: the upload routes, `_secure_write_bytes` and the `_CBZ_*`/`_COMICS_IMAGE_EXTS`
  names must stay resolvable from `__init__` globals at request time — that is what tests patch.
- CBZ import rejects the WHOLE archive on one bad entry — absolute path, drive letter, `..` or a
  symlink entry (`__init__.py:135-140`). Partial extraction of a hostile archive is worse.
- `import-cbz` writes into `cbz-import/<stem>/` (`:148`), `upload-file` into `<comics_dir>/uploads/`
  (`:94`). `metadata-export` returns `{path}` or `{metadata}` (`metadata.py:83-84`); handle both.
- Measured 2026-10-03 on a dirty tree at `7704f5d`; counts are `git ls-files`-based.