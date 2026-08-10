# AGENTS.md — services (бизнес-логика)

## OVERVIEW
Слой бизнес-логики MediaVault: HTTP-клиенты внешних API, разбор тегов, тумбнейлы, метрики, фоновая работа. Потребляется роутерами `src/app/routes/` и задачами `src/app/tasks/`. 9 модулей, ~1655 LOC, все < 400 LOC — без оверсайза.

## MODULE INDEX
| Модуль | LOC | Ответственность |
|--------|-----|-----------------|
| `booru_client.py` | 399 | HTTP-клиент к Rule34/Danbooru/EHentai/NHentai: таймауты, ретраи, headers |
| `tag_resolver.py` | 320 | Разрешение алиасов тегов (синонимы → канон) |
| `thumbnail.py` | 293 | Тумбнейлы AVIF: Pillow (картинки), FFmpeg (видео), dhash |
| `metrics.py` | 222 | Реестр метрик: читается `routes/metrics.py` + пишется `tasks/metrics_snapshot.py` |
| `workers.py` | 188 | Помощники фоновых задач (async-обёртки, запуск) |
| `content_classifier.py` | 125 | Классификация контента: rating / class |
| `backup.py` | 58 | `create_db_backup()` на старте приложения: `asyncio.to_thread`, нефатально |
| `tag_extractor.py` | 49 | Извлечение тегов из ответов API |
| `__init__.py` | 1 | Маркер namespace, без ре-экспортов |

## CONVENTIONS
- Импорты `from app.services.X import ...` — через `sys.path` (см. корневой AGENTS.md).
- HTTP-слой: только здесь, роутеры не ходят в сеть напрямую; см. `backends/` для клиентов API-источников.
- `booru_client`: таймауты и ретраи обязательны; ошибки наружу отдаются глобальными exception handler'ами в `create_app` (см. src/app/AGENTS.md).
- Метрики: регистрировать счётчики в `metrics.py`, не плодить инлайн-подсчёты в роутах.
- `backup.py`: ошибки бэкапа не валят старт — только `log_error()`.

## NOTES
- ⚠ Дублирование медиа-хелперов: dhash / dimensions / aspect-ratio / ffprobe-audio продублированы в `services/thumbnail.py`, `tasks/scan.py`, `tasks/content_search.py`, `routes/media.py` — при правках синхронизировать везде.
- Связка «клиент → классификатор → тумбнейл» повторяется для каждого источника контента; добавление источника = правка в 3+ местах (см. анти-паттерн if/elif в корневом AGENTS.md).
