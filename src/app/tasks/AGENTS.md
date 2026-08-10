# src/app/tasks — фоновые задачи MediaVault

## OVERVIEW
Изолированный слой фоновой работы: сканирование медиа, загрузка контента, снапшот метрик. Вся новая async-работа живёт здесь, а не в роутерах.

## MODULE INDEX
| Файл | LOC | Экспорт | Роль |
|------|-----|---------|------|
| scan.py | 661 | quick_scan, full_scan, compute_dhash, get_image_dimensions, video_has_audio, count_media_files, is_dir_empty, mark_*/has_*/was_* (теги, автоскан), ensure_*_table | Сканирование медиа-папок: авто-теги, прогресс, dhash/размеры/аудио |
| content_search.py | 1052 | bg_download_file/manga/joyreactor/plugin, dl_plugin_page, start_background_task, download_tasks, download_tasks_lock | Загрузка контента по контент-поиску |
| metrics_snapshot.py | 177 | metrics_snapshot_loop, stop | Снапшот метрик в metrics_history + retention-очистка |
| __init__.py | 66 B docstring | нет | маркер пакета (namespace) |

## KEY MECHANISMS
- **scan.py:** ~5 мелких `_*_sync` обёрток (`_video_has_audio_sync`, `_is_dir_empty_sync`, `_count_media_files_sync`, `_get_image_dimensions_sync`, `_compute_dhash_sync`) + async-фасады над ними; маркеры тегов/автоскана в БД (`ensure_auto_scan_table`, `ensure_scan_results_table`); 2 оркестратора: `quick_scan` (321-466, быстрый) и `full_scan` (467+, глубокий); `_scan_lock` + `_scan_progress`. Код переехал из web_app.py (см. шапку).
- **content_search.py:** реестр `start_background_task` (стр. 49) через `spawn_task` (из ..state); загрузчики: `bg_download_file` (170), `bg_download_manga` (261-491), `bg_download_joyreactor` (512-714), `bg_download_plugin` (714-1046), `dl_plugin_page` (1046); глобальные `download_tasks` + `download_tasks_lock` в модуле.
- **metrics_snapshot.py:** `metrics_snapshot_loop` (148) пишет `_write_snapshot` в metrics_history по интервалу (мин. 30 с, `_clamp_interval`), `_prune_history` по retention, `_check_source_availability` (113); стартует `spawn_task('metrics-snapshot', ...)` из lifespan `create_app`; связан с routes/metrics.py + services/metrics.py (gейджи REGISTRY).

## ANTI-PATTERNS
- **content_search.py = монолит (~1050 LOC)** — кандидат на разбиение (по источникам).
- **Дублирование медиа-хелперов:** dhash/размеры/aspect-ratio/ffprobe-аудио продублированы внутри tasks (scan.py и content_search.py) и вне (services/thumbnail.py, routes/media.py). Правка = синхронизация всех копий или вынос в общий модуль.
- **Фоновые корутины не в роутерах:** routes/tagfetch.py держит ~700 строк `_*_bg`; новый async-код идёт только в tasks/.
