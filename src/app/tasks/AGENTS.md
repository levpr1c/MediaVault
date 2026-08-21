# AGENTS.md — src/app/tasks (фоновые задачи)

## OVERVIEW
Изолированный слой фоновой работы: сканирование медиа, загрузка контента, снапшот метрик. Вся НОВАЯ async-работа живёт здесь, а не в роутерах.

## MODULE INDEX
| Файл | LOC | Экспорт | Роль |
|------|-----|---------|------|
| content_search.py | 1052 | bg_download_file/manga/joyreactor/plugin, dl_plugin_page, start_background_task, download_tasks(+lock) | Загрузка контента контент-поиска |
| scan.py | 661 | quick_scan, full_scan, compute_dhash, get_image_dimensions, video_has_audio, count_media_files, is_dir_empty, маркеры auto_scan/scan_results | Сканирование папок: авто-теги, прогресс |
| metrics_snapshot.py | 177 | metrics_snapshot_loop, stop | Снапшоты в metrics_history + retention |

## KEY MECHANISMS
- **scan.py:** мелкие `_*_sync` обёртки (to_thread) + async-фасады; оркестраторы `quick_scan` и `full_scan`; `_scan_lock` + `_scan_progress`; ensure_*_table создают таблицы маркеров.
- **content_search.py:** реестр `start_background_task` поверх `spawn_task` (из ..state); загрузчики по источникам: `bg_download_file`, `bg_download_manga` (nhentai), `bg_download_joyreactor`, `bg_download_plugin`. Глобальные `download_tasks` + lock в модуле.
- **metrics_snapshot.py:** цикл пишет `_write_snapshot` в metrics_history (интервал ≥30 c через `_clamp_interval`), retention-prune, `_check_source_availability`; стартует из lifespan create_app; связан с routes/metrics.py + services/metrics.py.

## ANTI-PATTERNS
- **content_search.py = монолит ~1050 LOC** — кандидат на разбиение по источникам.
- **Дублирование медиа-хелперов:** dhash/размеры/aspect-ratio/ffprobe-audio продублированы в scan.py, content_search.py, services/thumbnail.py, routes/media.py — править ВСЕ копии синхронно или выносить в общий модуль.
- **Правило направления:** routes/tagfetch.py держит ~700 строк `_*_bg` — так делать НЕЛЬЗЯ; новый async-код → только сюда.
