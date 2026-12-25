# src/backends — клиенты внешних API

- 28 `.py` / 4 100 LOC: `api_raw.py` (ApiRawBackend), `joyreactor/` (2 клиента/парсеры/транспорт), `yandere/`, `hentaichan/`, общий `transport.py`.
- `backends/http.py` удалён (2026-12-25): не импортировался; исходящий HTTP — `httpx.AsyncClient` через `transport.py` + `PinnedAsyncTransport`/`config.blocked_address` (SSRF).
- Все запросы — через `config.safe_http_url` (только http/https, blocked hosts/redirects), `User-Agent` — `config.UA`.
- Отмена/дисконнект клиента и таймауты — часть контракта; не глотать `CancelledError`/не ретраить бесконечно.
- Парсеры: `joyreactor/parsers/*`, `yandere/parsers/*`, `hentaichan/parsers/*`; HTML-парсинг — BeautifulSoup/lxml.
- Источники сайтов — `src/sources/registry.py` (frozen registry); плагинов больше нет.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Никаких прямых сетевых вызовов в обход transport/SSRF-гарда.
- Не логировать секреты/куки/полные URL с токенами (redaction в logging_setup).
- Не привязывать медиа-пути к локальным абсолютным путям — только относительные ключи.
- Удалённый `static/legacy` не упоминать как источник UI.
