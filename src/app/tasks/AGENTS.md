# src/app/tasks — фоновая работа

- 25 `.py` / 5 608 LOC. Задачи запускаются через `state.spawn_task(name, coro)` (`_bg_tasks` в `state.py` держит strong-ref; shutdown отменяет и ждёт 5 c).
- `pipeline.py` — стартовая оркестрация (classify:sfw, classify:content_kind, tagfetch:manual_only, model_tags:manual_only); `scan_*`/`scan_markers.py` — автоскан и маркеры `tags_found=0` (negative verdict TTL); `tagfetch_*` — tagfetch и ретраи; `content_search*` — внешний поиск/загрузка; `metrics_*`; `sfw_classify.py` + `content_kind_job.py`; `artist_feeds.py`/`artist_feed_posts.py`.
- `content_search_helpers.py` — фасад, реэкспортирующий `_compute_dhash`, `_get_aspect_ratio_tag`, `_get_file_type`, `_get_image_dimensions` (импорты помечены `noqa: F401`); не удалять их как «неиспользуемые».
- `tagfetch_*` исторически содержат TODO(db_index) — не «унифицировать» попутно с другими изменениями.

## СОГЛАШЕНИЯ
- Прогресс/отмена — через модульные синглтоны; сбрасывать их в тестах. Не блокировать event loop: блокирующие вызовы (PIL/ffprobe/ffmpeg) — `asyncio.to_thread`.
- Обрыв соединения/отмена клиента обязательны для долгих потоковых задач (см. тесты `test_*_disconnect*`).
- Пишущие задачи — только с явным commit/rollback-политикой; SQLite single-writer, `busy_timeout=30000`.
- Модели (`_get_runtime`, ONNX) ленивые; `sfw_classify` не должен падать на слишком больших файлах (`_TooLarge` → `rating=None, reason='too_large'`).

## АНТИ-ПАТТЕРНЫ
- Не запускать задачи через голый `asyncio.create_task` (теряется GC-ref/отмена).
- Не менять порядок миграции/таблиц из задач; схема — только Alembic.
