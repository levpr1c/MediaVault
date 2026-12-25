# src/app/services — слой бизнес-логики

- 45 `.py` / 16 325 LOC. Роутеры и задачи вызывают сервисы; прямые SQL-запросы живут в сервисах/`database.py`.
- Ключевые зоны: `media_gallery.py` (выборка 8 колонок для галереи, `per_page` ≤ 200, sort keys без tiebreaker), `media_helpers.py` (размеры, типы, dhash, video/ffprobe), `media_serve.py` (SafeFileResponse/Range), `thumbnail.py` (AVIF, crop 21:9 вне AR), `download_post.py`/`download_original.py` (загрузки), `content_search_*` (внешний поиск/загрузка), `tagfetch_*` (теги и кэши), `db_index.py` (индекс файлов), `settings_ops.py`, `setup_ops.py`, `sfw_classify.py` + `nsfw_tags.py` + `rating_model.py`, `vault*`/Cryptomator.
- Удалённые модули, которые НЕ возвращать: `tag_resolver.py`, `scan.py` (старый), `content_search_dl_plugin.py`; плагинные ветки вырезаны.
- `tagfetch_ops.py` — синхронизация `files.tags` CSV ↔ `tag_category_members`; это единственное место, которое должно это делать.

## СОГЛАШЕНИЯ
- DB: `async with get_async_session() as session: ... await session.commit()`; без ORM, запросы через `text()`; параметры только bind-параметрами.
- Файловые пути — только через `_safe_media_path`/containment; внешние запросы — через `config.safe_http_url`/`PinnedAsyncTransport` (SSRF).
- Ошибки логировать через structlog (`log.warning('event', ...)`); не глотать `Exception` молча (в старом коде есть legacy-`suppress`, новые так не писать).
- `tagChipWash`/`tagChipStyle` — общий рецепт чипов; не дублировать формулы цвета в сервисах.
- `sfw_classify`: `classify_file` не бросает исключений; `too_large` — `rating=None, reason='too_large'`; реестр тегов проверяется до модели.

## АНТИ-ПАТТЕРНЫ
- Не менять `media_gallery.py` контракт полей без синхронной правки фронта/тестов.
- Не писать в `file_tags` как в источник истины (его никто не читает).
- Не обходить `PinnedAsyncTransport`/SSRF-гард «временно».
