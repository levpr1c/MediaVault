# src/app/services — business logic layer

## OVERVIEW

29 tracked `.py`, 6539 LOC (`git ls-files`; equal to `find` now that the tree is committed — measured as `wc -l`, which
matches the `src/app/` per-directory breakdown). No route decorators,
no templates, no ORM model imports (all DB access is raw `sqlalchemy.text()`). Called by `routes/` AND
`tasks/`; five modules are imported by both on purpose: `media_helpers`, `tagfetch_helpers`, `metrics`,
`content_search_download`, `content_search_gallery`. Sync PIL/ffmpeg helpers stay sync; the caller
does `asyncio.to_thread`.

## WHERE TO LOOK

| File | LOC | Role |
|------|-----|------|
| `media_helpers.py` | 490 | The hub. Owns `compute_dhash`, `compute_md5`, `get_image_dimensions` (`:231-245`, returns `(0, 0)` only on PIL failure; videos go through ffprobe), `get_file_type`, `get_aspect_ratio_tag`, `video_has_audio`, `file_info`, `pick_folder`, and the gallery pagination/sort contract (`:421-434`). 18 importing files. Holds the 600s negative memo for failed relocation walks (`:52`, `:56-63`) — do not walk `media_dir` without it |
| `booru_client.py` | 400 | Realbooru / Gelbooru / E621 clients with a token-bucket rate limiter. NOT rule34/danbooru — those live in `api_raw.py` |
| `content_search_search.py` / `content_search_gallery.py` / `content_search_download.py` | 385 / 371 / 367 | Multi-site search dispatch (rule34/danbooru/nhentai/ehentai + booru + plugin) · per-source gallery/media fetchers · single-file + nhentai-manga download, then indexes via `db_index` |
| `source_testing.py` / `source_testing_streams.py` | 344 / 279 | Admin source ping-test: step runners + strategy table, and its SSE generators |
| `tag_resolver.py` | 324 | Alias resolution from `~/.config/MediaVault/tag_aliases.json` (`:29`) and remote APIs. Not the DB alias path |
| `vault_manager.py` | 303 | Cryptomator supervisor: lock/unlock, idle auto-lock, `fusermount` teardown |
| `thumbnail.py` | 290 | `_make_thumbnail_bytes` (`:61`) is the only AVIF byte producer; applies the `21/9` AR crop via `_prepare_image_thumb` at `:34-58` and re-encodes at 600px instead of 360px |
| `tagfetch_scan.py` | 359 | `/api/auto_scan` SSE generator. Owns the only `Semaphore` in services (`:153`) and the only bare `asyncio.create_task` (`:160`) |
| `media_gallery.py` | 252 | `query_gallery` (`:25`) server pagination. 8-column `files` SELECT at `:149` (paged) / `:155` (fetch-all), row mapping `:167` (adds `fetched`), `total` `:168`, `pages` `:169`. `per_page` capped 200 (`media_helpers.py:430`, applied `:73`) |
| `metrics.py` / `tagfetch_save.py` / `tagfetch_ops.py` / `tagfetch_helpers.py` | 230 / 285 / 252 / 85 | Prometheus Counter/Gauge/Histogram on `prometheus_client.REGISTRY` + `collect_snapshot` / `render_prometheus` · tagfetch save / category+DB ops / pure helpers. The `tagfetch_*` split is done — don't remerge |
| `workers.py` | 102 | Lazy `ProcessPoolExecutor` (`:20`) for CPU-bound work. NO crop here any more: `_generate_thumbnail_sync` (`:41`) calls `thumbnail._prepare_image_thumb`; `rehash_file_async` (`:100`) is dHash |
| `content_classifier.py` / `media_serve.py` | 159 / 147 | `content_class` from site + rating + tag heuristics; label strings are UI contract · `SafeFileResponse` (`:20`), `SafeStreamingResponse` (`:33`), `serve_media_file` (`:46`) with HTTP Range. Security boundary, paired with `tests/test_security_fixes.py` (65 tests) |
| `db_index.py` / `media_fetch.py` | 183 / 175 | Canonical download indexer `index_downloaded_file` (`:63`), 6 call sites · `fetch_file_tags` (`:33`), MD5→tags for r34 + danbooru behind `GET /api/fetch_file`, using the `media_helpers` copies of `find_file_in_db` / `_get_tag_categories` |
| `download_original.py` / `settings_ops.py` / `cache.py` | 129 / 255 / 133 | Only writer of originals, own SSRF guard · sole settings mutation entry `apply_settings_update` (`:85`) · `TTLCache` (`:30`), `tag_read_cache` (`:122`), `invalidate_tag_read_caches` (`:125`) |
| `backup.py` / `content_search_manga.py` / `content_search_joyreactor.py` / `tag_extractor.py` | 91 / 50 / 49 / 49 | `VACUUM INTO` DB + settings backup · NHentai manga helpers · JoyReactor adapter · tag extraction (100% covered) |

## CONVENTIONS

- Canonical helper ownership is `media_helpers.py`. Import, never copy.
- `db_index.index_downloaded_file` NEVER commits (caller owns the session), never writes
  `content_rating`/`content_class` (not known at download time), and backfills `source_site` via
  `COALESCE` so it cannot clobber. Don't "fix" those. Thumbnail bytes flow only through
  `thumbnail._make_thumbnail_bytes` and `workers.py` owns the process-pool fanout; both are
  load-bearing, and the AR crop now lives in ONE place (`thumbnail.py:34-58`, which
  `workers._generate_thumbnail_sync` calls), so there is no second copy to keep in sync.
- `services.metrics` is imported lazily INSIDE function bodies at 15 call sites; only
  `routes/metrics.py:25` imports it at module scope. Keep new call sites lazy.
- `settings_ops.apply_settings_update` is the only mutation path. Non-admin payloads are filtered to
  `_USER_EDITABLE_SETTINGS_KEYS` (`:22`); it clamps `metrics_snapshot_interval_sec >= 30`,
  `metrics_retention_days >= 1`, and forces `deployment` to `'personal'` when it isn't `'personal'`/`'public'`.
- **In-place refresh, never rebind.** `settings_ops.py:127-128` does `_state.settings.clear()` +
  `.update(load_settings())`; `api_cache`/`md5_cache` are cleared the same way. Many modules hold
  `from ..state import settings`, so rebinding leaves every holder on a stale dict (symptom:
  `'no media_dir'` right after setup). Regression test: `tests/test_misc_remediation.py:124-140`.
- `download_original.py` reads `_state.settings` for `media_dir` / `downloads_dir` (`:75`, `:96`) and
  gates every URL through `_validate_download_url` (`:59`) plus a post-redirect re-check (`:85`).

### THE GALLERY CONTRACT (`media_gallery.py` + `media_helpers.py:421-434`)

- `query_gallery` returns 8 `files` columns (`path,name,tags,type,width,height,mtime,source_site`),
  frozen in `schemas.py:11-20`. Comic PAGES are `files` rows too — `routes/comics/tags.py:79-88`
  writes real PIL dimensions for images — so `?folder=comics` is dimension-aware; the
  `comics`/`comic_pages` catalog has no dimensions and never reaches this function.
- `0/0` is a normal value, not an error: the column default is 0 and `get_image_dimensions` returns
  `(0, 0)` only when PIL fails (exactly **1** live row). All **85** videos now carry REAL dimensions —
  the video branch probes them with ffprobe instead of returning `(0, 0)`. `aspect-ratio: 0/0` is
  invalid CSS, so consumers must branch on `0` instead of propagating the division.
- `fetched` is a SERVER-computed per-row field (`media_gallery.py:167`, `_has_non_meta_tags` imported
  from `app/database.py:187`), and `tagged` / `untagged` are now real REQUEST params applied as SQL
  WHERE clauses (`media_gallery.py:135-142`) before the `COUNT(DISTINCT path)` total (`:168`), so
  `total` / `pages` describe the FILTERED set, not the unfiltered one. `source_site`
  arrived in Alembic head `9f2c4a1b7e3d`, which was UNTRACKED until 2026-10-16 — so before that commit a
  clean checkout stopped at `2b9efd46e0e3` and the column did not exist there. It is committed now.

## DUPLICATED NAMES (both sides live, neither is "the" one)

| Name | services copy | database.py copy |
|------|---------------|------------------|
| `find_file_in_db` | `media_helpers.py:160`, takes `settings`, **11 call sites** (the widely used one: `media_helpers.py:407`, `tagfetch_save` ×3, `content_search_download` ×2, `media_fetch`, `tagfetch_scan`, `tagfetch`, `tagfetch_comics`, `tagfetch_gallery`) | `database.py:400`, reads the module-global settings singleton, **3 call sites** (all in `tasks/content_search_dl_{file,joyreactor,manga}.py`) |
| `_relocate_or_clean` | `media_helpers.py:56`, has the negative memo, 2 sites (`routes/media.py:319`, `:432`) | `database.py:443`, no memo, 1 site (`routes/dedup.py:159`) |
| `_get_tag_categories` | `media_helpers.py:111`, no cache, 4 sites | `database.py:493`, memoises in `tag_read_cache`, 0 callers in `src/` |
| `21/9` aspect crop | `thumbnail.py:34-58` (`_prepare_image_thumb`), the ONLY implementation | — `workers._generate_thumbnail_sync` now CALLS it; there is no second copy (`workers.py:100` is `rehash_file_async`, not a crop) |

If you unify one, you must move every call site in the same commit. `_is_private_ip` is likewise
duplicated (`routes/media.py:99`, `download_original.py:23`).

## ANTI-PATTERNS

- Never copy `compute_dhash` / `compute_md5` / `get_image_dimensions` / `get_file_type` /
  `get_aspect_ratio_tag` / `video_has_audio` into a new module, and never bypass
  `_make_thumbnail_bytes` with ad-hoc PIL saves — AVIF encoding breaks. Don't touch `tag_resolver.py`
  remote loaders, `thumbnail.py`, `tagfetch_save.py` or `download_original.py` without a test first;
  measured coverage is 13%, 35%, 9%, 20% (`tag_extractor.py` is 100% and `workers.py` 47%).
- Never add a sixth `content_search_*` variant by copy-paste; route the DB insert through
  `db_index.index_downloaded_file`. Never re-merge the `tagfetch_{helpers,save,scan,ops}.py` split.
  Never write outside `media_dir/<downloads_dir>/<Source>/` from `download_original`, and never relax
  its SSRF guard to make a test pass.
- Never add a sort key without a `path` tiebreaker, and never claim paging is stable. The three keys
  at `media_helpers.py:431-434` are `name COLLATE NOCASE ASC` / `mtime DESC` / `mtime ASC`, all
  non-unique, so `LIMIT/OFFSET` (`media_gallery.py:149`) can repeat or skip a row when a sort key
  changes mid-scroll. Add `, path ASC` in that key table.
- Never take an aspect ratio that was not read from `files.width/height`, and never let a blanket CSS
  value stand in for one. The crop bound `_THUMB_RATIO_LIMIT = 21/9` (`config.py:157`, rationale
  `:148-156`) with the crop at `thumbnail.py:34-58` makes the SERVED thumb aspect diverge from the
  payload aspect outside `[0.4286, 2.3333]` (16 of 2832 live rows), and `/api/thumbnail` falls back to
  the untouched original, so one URL returns two framings. A container `px` cap on a full-bleed
  surface hides that instead of fixing it.
- Never count rows the client filtered out, and never widen the SELECT: `schemas.py` strips extras but a
  missing key 500s, so the 8 columns and `fetched` are the contract. `fetched` is computed server-side
  per row (`media_gallery.py:167`, `_has_non_meta_tags`), and `tagged` / `untagged` are real request
  params, so `total` / `pages` describe the FILTERED set.