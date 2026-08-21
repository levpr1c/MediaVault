# AGENTS.md — src/app/services (бизнес-логика)

## OVERVIEW
Слой бизнес-логики: HTTP-клиенты внешних API, разбор тегов, тумбнейлы, метрики. Потребляется routes/ и tasks/. 8 модулей ~1650 LOC, все <400 — оверсайза нет.

## MODULE INDEX
| Модуль | LOC | Ответственность |
|--------|-----|-----------------|
| booru_client.py | 399 | HTTP-клиент Rule34/Danbooru/EHentai/NHentai: таймауты, ретраи, headers |
| tag_resolver.py | 320 | Разрешение алиасов тегов (синоним → канон); покрытие 13% |
| thumbnail.py | 293 | AVIF-тумбнейлы: Pillow (img), FFmpeg (video), dhash |
| metrics.py | 222 | Реестр метрик: читает routes/metrics.py, пишет tasks/metrics_snapshot.py; покрытие 99% |
| workers.py | 188 | Помощники фоновых задач; покрытие 0% |
| content_classifier.py | 125 | Классификация контента rating/class |
| backup.py | 91 | create_db_backup() на старте: to_thread, нефатально |
| tag_extractor.py | 49 | Извлечение тегов из ответов API; покрытие 0% |

## CONVENTIONS
- Импорты `from app.services.X import ...`.
- Сеть — только здесь; роутеры не ходят в сеть напрямую (клиенты источников — в backends/).
- booru_client: таймауты и ретраи обязательны; ошибки наружу — глобальными handler'ами create_app.
- Метрики: регистрировать в metrics.py, не плодить инлайн-подсчёты в роутах.
- backup.py: ошибки бэкапа не валят старт — только log_error().

## NOTES
- ⚠ Дублирование медиа-хелперов (dhash/dimensions/aspect-ratio/ffprobe-audio): здесь thumbnail.py + tasks/scan.py + tasks/content_search.py + routes/media.py — синхронизировать все копии.
- Связка «клиент → классификатор → тумбнейл» повторяется на каждый источник; новый источник = правки в 3+ местах.
- Покрытие тестами: workers.py и tag_extractor.py = 0% — при изменениях тестов ждать не от кого, проверять руками.
