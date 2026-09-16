# src/app/services AGENTS.md

## OVERVIEW

FastAPI business logic layer. 27 modules, no routes, no DB models.
Pure functions + async service ops called by `src/app/routes/` and `src/app/tasks/`.
Sync PIL/ffmpeg helpers stay sync. Route/task boundary does `to_thread`.
Coverage always-on via pytest addopts, check `pyproject.toml` before judging cov numbers.

## WHERE TO LOOK

| File | What's inside |
|---|---|
| `media_helpers.py` | CANONICAL `compute_dhash`, `get_image_dimensions`, `get_aspect_ratio_tag`, `get_file_type`, `compute_md5`. Sync PIL |
| `thumbnail.py` | AVIF canonical `_make_thumbnail_bytes`. All thumb bytes flow through it |
| `workers.py` | Pool wrapper around thumbnail + tag ops. 173 lines, ZERO coverage |
| `booru_client.py` | Shared Rule34/Danbooru HTTP client, 399 lines |
| `content_search_search.py` / `content_search_gallery.py` / `content_search_download.py` / `content_search_manga.py` / `content_search_joyreactor.py` | Parallel cluster, one concern per file. Each has async twin in `tasks/content_search_dl_*` |
| `media_serve.py` / `media_gallery.py` / `media_fetch.py` | Serve single file, list/filter gallery, fetch remote bytes |
| `download_original.py` | Writes `media_dir/Downloads`. Only writer path for originals |
| `tagfetch_scan.py` / `tagfetch_ops.py` / `tagfetch_helpers.py` / `tagfetch_save.py` | Already split pipeline. Don't remerge |
| `tag_resolver.py` | Tag alias/category resolution, 320 lines, ~13% cov. Remote loaders untested |
| `tag_extractor.py` | 49 lines, ZERO coverage |
| `content_classifier.py` | 125 lines, untested. Photo/video/animated/sound + aspect tags |
| `settings_ops.py` | `apply_settings_update` lives here, not in routes |
| `cache.py` | TTL cache for search/tagfetch results |
| `source_testing.py` / `source_testing_streams.py` | Source health checks, stream variant split out |
| `metrics.py` | Metrics registry, counters only |
| `backup.py` | DB + settings backup/restore |

## CONVENTIONS

- Import canonicals from `media_helpers.py`. It's sync, wrap with `to_thread` at call site.
- `scan_helpers` re-exports are thin async `to_thread` wrappers. Prefer direct `media_helpers` + own `to_thread`.
- Thumbnail flow: `thumbnail._make_thumbnail_bytes` does bytes, `workers.py` does pool fanout. Don't inline either.
- `content_search_*` files mirror `tasks/content_search_dl_*` twins. Fix logic in services file, keep task file to queueing + progress.
- DB-index block repeats x6 across content_search cluster. Extract to new `services/db_index.py` when touching it.
- `download_original` takes resolved `media_dir`, never reads settings directly.
- `settings_ops.apply_settings_update` is sole mutation entry. Routes validate, this writes.
- `cache.py` TTLs are per call site args, no global default bump without test.
- `metrics.py` registry: add counter + increment in same commit, else dead key.
- `content_classifier.py` output feeds auto-tags. Keep label strings stable, UI depends on them.

## ANTI-PATTERNS

- Don't copy `compute_dhash` / `get_image_dimensions` / `get_aspect_ratio_tag` / `get_file_type` / `compute_md5` into new files. Import from `media_helpers`.
- Don't touch `tag_extractor.py` or `workers.py` without writing tests first. Both sit at zero coverage.
- Don't fix `_video_has_audio` in one place. Duplicated at `scan_helpers:44` vs `content_search_helpers:20`. Merge target is `media_helpers`, then re-export.
- Don't add a sixth content_search variant by copy paste. Dedupe shared fetch + DB-index first.
- Don't bypass `_make_thumbnail_bytes` with ad hoc PIL saves. You'll break AVIF output.
- Don't call `tag_resolver` remote loaders synchronously in routes. They're untested and slow, keep behind workers/tasks.
- Don't write outside `media_dir/Downloads` from `download_original`. No absolute paths, no `..`.
