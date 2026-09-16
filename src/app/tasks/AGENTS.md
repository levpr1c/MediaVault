# src/app/tasks — FastAPI background work

## OVERVIEW

- 19 modules: scan_*, content_search_*, tagfetch_*, metrics_snapshot, find_originals.
- All tasks run via `spawn_task(name, coro)` from `state.py`, tracked in `_bg_tasks` GC guard.
- `CancelledError` swallowed silently; other exceptions caught + logged per task.
- ZERO unit tests for individual task fns; only indirect route-level coverage.

## WHERE TO LOOK

| File | Covers |
|------|--------|
| `scan.py` (89-line facade) | re-exports over `scan_{helpers,markers,quick,full}` |
| `scan_quick.py` / `scan_full.py` | quick reconcile vs full hash walk |
| `scan_helpers.py` / `scan_markers.py` | FS walk + sidecar/marker utils |
| `content_search.py` (40-line facade) | re-exports over `content_search_dl_*` |
| `content_search_dl_file/manga/joyreactor/plugin.py` | 4 near-identical downloaders, DB-index block x6 |
| `content_search_helpers/jr/manager.py` | shared fetch + JR adapter + progress manager |
| `tagfetch_gallery.py` / `tagfetch_comics.py` / `tagfetch_comics_enrich.py` | hash lookup + batch SSE jobs |
| `metrics_snapshot.py` | infinite loop, shutdown-cancel target |
| `find_originals.py` | original-file resolution job |

## CONVENTIONS

- Facades stay thin: `scan.py`, `content_search.py` re-export only, no logic.
- Entry via `spawn_task(name, coro)`; never bare `asyncio.create_task`.
- Task body: `try/except CancelledError: pass`, `except Exception: log_error`.
- Progress jobs report via `content_search_manager`, tagfetch via SSE.
- DB-index-after-download lives in downloader, duplicated x6 pending merge.
- `scan_quick.py` stale-guard first: skip deletion when `media_dir` empty/unmounted.
- Tests first: no task fn has direct coverage, add unit test before touching logic.

## ANTI-PATTERNS

- Do NOT re-split `scan.py` / `content_search.py` facades; split already done.
- Never remove `scan_quick.py` stale-guard; empty dir = unmounted vault, not deletions.
- Don't dedupe `content_search_dl_*` ad hoc; shared DB-index block merges with services twins as one target.
- Don't convert `metrics_snapshot` loop to one-shot; needs shutdown-cancel handling instead.
- Don't cargo-cult task logic from route tests; route coverage hides task-branch gaps.
- Don't drop `_bg_tasks` reference; GC kills unguarded coros mid-run.
