# src/app/tasks — background work

## OVERVIEW

19 tracked `.py`, **3008 LOC by `wc -l`**, 0 subdirs (`git ls-files`; equal to `find` now that the tree is
committed). An earlier revision of this file claimed 2888 with `wc -l` summing to 2876 — both were wrong;
re-measured 2026-10-16 as `wc -l src/app/tasks/*.py` = 3008. Entry is ALWAYS `state.spawn_task(name, coro)` (`state.py:82`), which keeps a
strong ref in `_bg_tasks` (`state.py:79`) against GC. Launchers live in routers, never here: `__init__.py:186` (metrics),
`routes/admin.py:441`/`:461` and `routes/db_mgmt.py:476`/`:522` (scans), the 5 tagfetch jobs at
`routes/tagfetch_comics.py:42`/`:59`/`:76`/`:95`/`:119`, `routes/misc.py:355`, and the one in-tree caller
`content_search_manager.py:51`.

## WHERE TO LOOK

| File | LOC | Role |
|------|-----|------|
| `scan.py` | 86 | Facade. Re-exports `scan_{helpers,markers,quick,full}` AND owns the authoritative singletons `_scan_lock` (`:27`), `_scan_in_progress` (`:28`), `_scan_progress_lock` (`:30`), `_scan_progress` (`:31-38`) |
| `scan_full.py` | 237 | Full rescan: collect → diff → phash-move → delete → update → insert. Unmount guard `:105-107`. No thumbnails |
| `scan_quick.py` | 187 | Reconcile against a persisted file count. Early return when count unchanged (`:73-77`); unmount guard `:149-152` |
| `scan_helpers.py` / `scan_markers.py` | 96 / 133 | FS walk + `auto_scan`/`scan_results` sidecar tables |
| `content_search*.py` | 39 / 84 / 212 / 196 / 326 / 52 / 25 / 47 | Facade over the 4 `content_search_dl_*` downloaders, `content_search_manager`, helpers, JoyReactor adapter. Three of the four fan out via `asyncio.gather(..., return_exceptions=True)` (manga `:108`, joyreactor `:143`, plugin `:152`), one task and one `httpx.AsyncClient` per page/asset. Sync `start_background_task` (`:16`) returns a `secrets.token_hex(8)` id |
| `tagfetch_gallery.py` / `tagfetch_comics.py` / `tagfetch_comics_enrich.py` | 253 / 351 / 291 | MD5→tag jobs for gallery / comics / comic enrichment |
| `metrics_snapshot.py` / `find_originals.py` | 177 / 95 | metrics: infinite `while True` writing `metrics_history` (a live table with NO ORM model), `stop()` (`:175-177`) an intentional no-op. find_originals: resolves `sample_XXX` by MD5, 1s throttle per iteration (`:56-57`), cancel check (`:58-60`) |

## THE `width`/`height` WRITERS — WHY DIMENSIONLESS IS NORMAL

These four modules are the ONLY writers of `files.width`/`height`. `scan_full.py` has two paths (UPDATE `:177`, INSERT
`:212`); the other three only INSERT. Every gate is literally `... if ftype == 'image' else (0, 0)` — `scan_full.py:174` and
`:201`, `scan_quick.py:129`, `tagfetch_gallery.py:161`, `tagfetch_comics.py:171` — all PIL, never `Popen` or `subprocess`. That
gate is why every video and PIL-failure row keeps `width=0, height=0`: dimensionless is a NORMAL outcome, never an error, and
`aspect-ratio: 0/0` is invalid CSS, so consumers must branch on `0`. `compute_dhash` is gated the same way
(`scan_full.py:175`) and caps `Image.MAX_IMAGE_PIXELS` at `100_000_000`, restoring the prior value in a `finally`
(`services/media_helpers.py:212`, `:227`).

## THE FIVE `db_index` TODOs — WHAT ACTUALLY DIVERGES

The largest genuine unfinished work in this repo. Five identical `# TODO(db_index): unify with
services/db_index.index_downloaded_file (different column schema — out of P2 scope)` markers: `scan_full.py:212`,
`scan_quick.py:140`, `tagfetch_gallery.py:163`, `tagfetch_comics.py:173`, `services/download_original.py:123`. The target
`index_downloaded_file` (`services/db_index.py:63`) is a 12-column INSERT (`:130`) plus a tag-merging UPDATE (`:112`) that
`COALESCE`-backfills `source_site` (`:120`) and NEVER commits. The five diverge three ways: COLUMN SET — the scans INSERT 14
columns (12 + `content_rating` + `content_class`), the tagfetch jobs INSERT only 9, so a comic PAGE row inserted by tagfetch
takes the default `folder_type='gallery'` (`alembic/versions/61d7cb7f61ee:65`); SITE RESOLUTION — `db_index` canonicalises via
`canonical_source_site()`, the scans use `infer_site_from_path`; UPDATE SHAPE — only `scan_full.py:177` updates, replacing
`size/mtime/width/height/tags/phash` wholesale with no tag merge or site/rating backfill, `scan_quick.py:160` updates `path`
only.

## KNOWN DEFECTS (real, undocumented — don't "fix" one in passing)

- **Progress split-brain, and progress rides a POLLED dict, not a push channel.** A task mutates a module-level dict under a
  lock; the single poller (`routes/realtime.py:40`, spawned `:81`) diffs a snapshot every 0.5s into a per-client
  `asyncio.Queue(maxsize=50)`, with a 15s SSE heartbeat (`:135`). But `state.py:18-29` defines a SECOND `scan_lock` /
  `scan_in_progress` / `scan_progress_lock` / `scan_progress`. The scans write `tasks/scan.py._scan_progress`; the tagfetch jobs
  write `state.scan_progress` (`tagfetch_gallery.py:53`, `tagfetch_comics.py:62` and `:209`, `tagfetch_comics_enrich.py:28`).
  BOTH readers — the poller (`routes/realtime.py:48`) and `GET /api/admin/scan-progress` (`routes/admin.py:476`) — read ONLY
  `tasks/scan.py._scan_progress`, so tagfetch progress is never broadcast, and `state.scan_progress` has NO reader in `src/`.
- **`scan_markers.py` raises `NameError` instead of logging.** It imports only `log_debug, log_debug_green, log_debug_red,
  log_warning` at `:10` but calls `log_error(...)` at `:21, :32, :45, :70, :106`, so every `except` block there dies first.
- **Download progress is zero and scan concurrency is advisory.** `content_search_manager.py:27` initialises
  `progress`/`total`/`errors` to 0, no downloader writes them, `routes/content_search.py:325` reports those zeros back. Both
  scans test `_scan_lock.locked()` non-blockingly (`scan_quick.py:43`, `scan_full.py:42`) before awaiting it, so two
  near-simultaneous calls both pass and the second queues instead of returning early; the 5 launchers in
  `routes/tagfetch_comics.py` (`_scan_lock` at `:39`, `:56`, `:73`, `:92`, `:111`) read `_scan_in_progress`, but only
  `scan_quick.py:47` / `scan_full.py:46` SET it. Only `services/tagfetch_scan.py:153` caps anything, with a `Semaphore(4)`.

## DISCONNECT HANDLING IS NOT OPTIONAL, AND NOT COSMETIC

The aborted-request teardown traceback described in the root KB is NOT data loss, and the ONLY in-tree guard is
`get_async_session` (`database.py:165-179`): re-raise the cancel, suppress nothing but that one narrow `OperationalError`, and
only on the unwind path (`:177`). Nine test files pin the contract, so cleanup that swallows it is a regression, not a style
fix. `tests/test_tagfetch_disconnect_midstream.py:107` cancels `auto_scan_generator` mid-stream and asserts no terminal `done`
frame, ZERO `OperationalError`/`Traceback`/`no active connection` at ERROR in caplog, the `_DBGate` reader counter back at
baseline, and every in-flight lookup drained; `test_tagfetch_disconnect_cancel.py:88` and
`test_tagfetch_disconnect_db_session.py:19` pin the re-raise and the narrow suppression; `test_source_stream_disconnect.py:63`
and `test_regen_stream_disconnect.py:52` `inspect.getsource()` the generator to prove an explicit
`except asyncio.CancelledError: raise` envelope. Only the three `test_tagfetch_disconnect_*` files touch this dir.

## CONVENTIONS

- `spawn_task(name, coro)` is the only legal entry. It logs exceptions and ignores `CancelledError` for you. Facades stay thin:
  `scan.py` and `content_search.py` re-export and nothing else, so new scan logic goes in `scan_helpers.py` / `scan_markers.py` /
  a new `scan_*` module.
- `scan_quick.py`'s unmount guard comes before any stale-record deletion: an empty `media_dir` means unmounted vault, not
  "delete everything".
- Task bodies re-raise `CancelledError` BEFORE the broad `except Exception`; swallowing it breaks the `_bg_tasks` shutdown
  cancel AND the disconnect contract. Task modules own their own `await session.commit()`.

## ANTI-PATTERNS

- Never delete or weaken the unmount guards in `scan_quick.py:149-152` or `scan_full.py:105-107`, and never drop the
  `_bg_tasks` reference by holding the `Task` yourself and letting the set entry go.
- Never convert `metrics_snapshot_loop` to a one-shot: it sleeps in ≤5s slices and re-reads its interval each slice, so
  `settings_ops` changes apply immediately. Never re-split the facades, and never point a consumer at `state.scan_progress`
  without fixing both readers above.
- Never resolve one `TODO(db_index)` marker in isolation. Unifying means ALL FIVE land together, because the column set, the
  site resolution and the UPDATE shape all differ; a partial merge silently drops `content_rating`/`content_class` on
  download, or stamps `folder_type='gallery'` on a comic page.
- Never write a derived aspect ratio, a crop, or a sentinel dimension in a task: `files` stores raw `width`/`height` and `0`
  is the honest unknown (see `src/app/services/AGENTS.md` for the `21/9` crop). Never swallow a client disconnect either: an
  `except Exception` around an SSE frame loop that returns an `{'error': ...}` frame instead of re-raising turns an abort into
  a fake failure and leaks the `_DBGate` reader.
