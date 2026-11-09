# src/backends — клиенты внешних API

## ОБЗОР

12 `.py` в git (`git ls-files`), 2292 строки, или 2287 по `wc -l`: пять файлов (`client.py`, `graphql_no_login.py`, `html_extractor.py`, `parsers/post.py`, `transport.py`) оканчиваются без завершающего перевода строки,
ровно разница между двумя счётчиками. Только исходящие адаптеры сайтов: без БД, без роутов, без шаблонов. Два пути, никогда не импортирующие друг друга: `api_raw` (booru HTTP) и `joyreactor/` (GraphQL + HTML-скрейп).

`__init__.py` (40 строк) владеет диспетчеризацией. `BACKENDS` (`:5-7`) держит ОДИН синглтон-реестр, `{'api_raw': ApiRawBackend()}`; `_DEFAULT_BACKEND` (`:10-15`) маппит `rule34, danbooru, nhentai, ehentai` на `'api_raw'`,
переопределяется per site через `settings['fetch_backend']`. `fetch_tags` (`:20`) возвращает `{'tags': [], 'file_url': '', 'preview_url': ''}` для неизвестного бэкенда; `search_tags` (`:29`) дак-типит `hasattr(backend,
'search')` и инжектит `result['backend']`. `joyreactor` НЕ в `BACKENDS`: он доступен только через `get_joyreactor_client()` (6 мест импорта в 5 модулях `src/app`). 3 места вызова обходят даже этот
реестр и строят собственный `ApiRawBackend()` (`routes/misc.py:250`, `services/content_search_gallery.py:156`, `services/content_search_download.py:65`).

## ГДЕ ИСКАТЬ

| Путь | Строк | Содержит |
|---|---:|---|
| `api_raw.py` | 675 | `ApiRawBackend` (`:13`) для 4 booru. 11 мест `async with httpx.AsyncClient(...)` (`:76`, `:104`, `:132`, `:202`, `:255`, `:275`, `:398`, `:479`, `:529`, `:577`, `:613`), без разделяемой сессии |
| `joyreactor/transport.py` | 393 | Вся общая логика: `ENDPOINT` (`:33`), `MIN_INTERVAL = 0.5` (`:34`), `MAX_BACKOFF = 30` (`:35`), `DEFAULT_TIMEOUT = 30` (`:36`), `AuthError` (`:39`), `RateLimitError` (`:43`), `parse_node_common` (`:47`), `build_search_query` (`:96`), `JoyReactorTransport` (`:156`), `_SESSION_HEADERS` (`:168`), `_create_session` (`:183`), `_rate_limit` (`:198`) |
| `joyreactor/client.py` | 397 | `GraphQLClient(JoyReactorTransport)` (`:35`), AUTH-клиент: 6 попыток, бэккофф только на 429 (`:167`, `:171-177`). `login` (`:73`), `_ensure_auth` (`:117`), `_raw_query` (`:143`) |
| `joyreactor/graphql_no_login.py` | 195 | `JoyReactorGraphQLNoLogin` (`:17`), анонимный; NSFW-пост возвращает None (`:81`). `get_post` (`:32`), `search` (`:87`) |
| `joyreactor/html_extractor.py` | 196 | Только HTML-скрейпинг, UA JoyReactor (`:20`), 24-часовой per-post кэш URL (`:59`). Миксин; `session` инжектится транспортом (`:54`) |
| `joyreactor/parsers/post.py` / `image_url.py` | 165 / 132 | node/dict → дата-классы `models.py`, билдеры CDN URL (`image_url.py:77`, `:94`, `:111`). Ноль HTTP |
| `joyreactor/models.py` + `factory.py` | 64 / 29 | 6 дата-классов (`models.py:6`, `:14`, `:22`, `:33`, `:51`, `:58`); `get_joyreactor_client` (`factory.py:17`) — ЕДИНСТВЕННЫЙ санкционированный селектор клиента |

## ИСХОДЯЩИЙ HTTP, по замеру

- **Два User-Agent.** `api_raw` шлёт `app.config.UA` = `MediaVault/<version>` (`config.py:63`) на каждый запрос; JoyReactor шлёт жёстко-зашитую имперсонацию Chrome 125 (`html_extractor.py:20`).
  `tests/test_user_agent.py:45` обходит весь `src/` и падает на литерале `curl/`, значит эта строка — сознательная и тестом не накрыта.
- **Прокси-обвязка обязательна.** Все 12 конструкций клиентов разбрасывают `**proxy_client_kwargs()` (`config.py:118`), всегда `{'proxy': <resolved|None>, 'trust_env': True}`; приколото для `api_raw` тестом
  `tests/test_proxy_config.py:187`. **Ре-юза пула в `api_raw` отсутствует**: свежий клиент на вызов, значит каждый retry открывает своё соединение. JoyReactor — наоборот, одна сессия на инстанс (`transport.py:185`),
  инжекция через `session=`.
- **Таймауты per-запрос**, никогда на клиенте: `BACKEND_REQUEST_TIMEOUT = 15` для fetch, `HTTP_TIMEOUT_MEDIUM = 30` для поисков, `HTTP_TIMEOUT_SHORT = 10` для одиночного aux-вызова danbooru `/counts`
  (`api_raw.py:631`). JoyReactor вместо этого ставит `timeout=30` на сессию.
- **Ретраи ручные**, никогда httpx-транспортный retry: `range(3)` на `api_raw.py:77`, `:105`, `:133` со сном 1 с (`:94`, `:122`, `:183`), `range(2)` на `:611`, плюс один повторный запрос
  без кред на 401 (`:154-157`). JoyReactor ретраит только на 429, экспоненциально до 30 с. У `api_raw` rate limiting нет вовсе; `MIN_INTERVAL` — per-инстанс JoyReactor (`transport.py:198`), а его вызывающие темпируют себя
  через `app.config.API_DELAY`.

## Особенности api_raw.py

- `API_DELAY = 1.0` (`:11`) — МЁРТВЫЙ дубликат `app/config.py:46`; каждый импортёр берёт значение из `app.config`.
- `_parse_r34_tag_info` (`:16`, static) нормализует wire-форму rule34 `[{'tag','type','count'}]` в `{tag: type}`, типы дословно. Таблица «5 строк → категория» живёт вне этого каталога, на
  `app/database.py:215`; неизвестные типы проваливаются в `general`.
- `is_available` (`:40`) БЕЗ СЕТИ по построению (docstring `:41-46`): True если и только если у rule34 есть `uid`+`key` ИЛИ у danbooru есть `login`+`key`; nhentai/ehentai не нуждаются в кредах, так что достижимость заведомо не
  в сигнале. Его единственный вызывающий — ЖИВОЙ `GET /api/admin/backends/status` (`app/routes/admin.py:570`, вызов на `:579`), который отвечает `True` для бэкенда без метода. Фронтенд-вызывающего нет.
- `fetch` (`:57`) и `search` (`:497`) — цепочки `if/elif` по 4 сайтам. `_fetch_ehentai` (`:189`) POSTит JSON `gdata` API, порциями по 25 галерей на вызов (`:245`); nhentai id тегов разрешаются по 100 на вызов
  (`:471`, `:480`). `_search_rule34` (`:562`) сначала пробует keyed JSON с `tag_info` (`:517`), откатываясь к legacy XML-пути (`ET.fromstring`, `:580`).
- **Два побега диспетчеризации.** `_fetch_rule34_by_id` (`:98`) — единственный приватный метод, который вызывает `src/app` (`content_search_download.py:68`): загрузка знает свой `post_id`. Литераль `'source'` (`:153`, `:553`,
  `:665`) уже каноничны, а `canonical_source_site()` (`services/db_index.py:42`) ключует по коротким формам `'dan'`/`'r34'` (`db_index.py:34-39`), значит выживают эти литералы только через его regex-fallback (`:58`).

## Контракт CANCEL / DISCONNECT, который эти клиенты не должны ломать

Им владеют четыре сьюта, и прикалывают они awaits ЭТОГО каталога, поведение `src/app` — нет. Отменённый запрос должен ре-райзить `CancelledError` и никогда не становиться результатом или терминальным кадром;
`tests/test_source_stream_disconnect.py:83` утверждает на ТЕКСТЕ ИСТОЧНИКА (`'except asyncio.CancelledError'`), значит будущий `except BaseException` падает, даже если поведение не изменилось.
`tests/test_tagfetch_disconnect_midstream.py:157` добавляет `task.cancelled()`, каждый in-flight lookup, наблюдавший `CancelledError` (`:163`), `_DBGate._readers` обратно на базу (`:166`) и ноль `OperationalError` /
`Traceback` / `no active connection` на ERROR (`:171`). `tests/test_tagfetch_disconnect_cancel.py:141` покрывает обратное: `GeneratorExit` из `aclose()` (`:134`) в момент suspend закрывается чисто, без кадра `done`.

DB-половина — `tests/test_tagfetch_disconnect_db_session.py:46`: отмена распространяется, при этом узкий `OperationalError('no active connection')` от закрытия сессии подавляется, значит следующая сессия
ещё работает (`:49-50`). `api_raw` cancel-safe сегодня только потому, что все 12 его `except Exception` (`:91`, `:119`, `:180`, `:240`, `:266`, `:358`, `:467`, `:493`, `:558`, `:599`, `:639`, `:671`)
не могут проглотить отмену, `CancelledError` — это `BaseException`. Расширение любого из них ломает все четыре сьюта.

## ОТЗАЕРКАЛЕННО НА ФРОНТЕНДЕ (ни то ни другое не под `static/vue/`)

Бывшие клиентские близнецы (`static/legacy/shared/find-originals.ts` и `static/legacy/tagfetch/auto/auto.ts`) **удалены в `9a213de`**; живой аналог теперь один — `static/vue/src/shell/auto.ts`, перенесённый дословно, и ре-имплементируют они только половину с отменой: `auto.ts:33` держит `AbortController`,
созданный на `:273`, `.abort()` на `:366`, его сигнал запряжён в `fetch('/api/auto_scan')` (ныне `static/vue/src/shell/tagfetchApi.ts`). Удалённый `find-originals.ts` использовал другую модель — опрос плюс явный `POST /api/find-originals-cancel/{taskId}`; эту модель наследует `auth.ts`-эквивалент в `shell/`. Ни один не знает про proxy kwargs, ретрай-циклы или UA.

## СОГЛАШЕНИЯ

- Новый сайт типа booru: ветка `if/elif` в `api_raw.fetch` / `api_raw.search` плюс запись в `_DEFAULT_BACKEND` в `__init__.py`. `joyreactor/` не трогать.
- Общая логика JoyReactor — только в `transport.py`; оба клиента сабклассят его. Per-клиентские отличия — КЛАССОВЫЕ РУЧКИ (`transport.py:174-176` плюс переопределения клиентов), никогда ветки `if self.is_auth`.
- Держите `client.py` и `graphql_no_login.py` РАЗДЕЛЬНО: другая авторизация, rate-limit и NSFW-поведение. Парсеры остаются чистыми (node/dict на входе, дата-класс `models.py` на выходе), а `html_extractor.py` держит единственный HTML
  скрейпинг.
- Выбор клиента: звоните `get_joyreactor_client()`. Его импорты на `factory.py:23` и `:27` сидят ВНУТРИ функции, потому что тесты monkeypatch оба клиентских класса, значит имена должны разрешаться в момент вызова. Не поднимайте
  их на уровень модуля.

## АНТИ-ПАТТЕРНЫ

- НЕ добавляйте `joyreactor` в `BACKENDS`; реестр не понимает сплит auth/аноним, который реализует `factory.py`, значит регистрация полностью обойдёт выбор кред. НЕ сливайте двух клиентов,
  и НЕ пере-имплементируйте выбор локальным блоком `if username and password`; именно ради удаления таких вещей существует `factory.py`.
- НЕ поднимайте `httpx.AsyncClient` на уровень модуля или класса в `api_raw`. Тесты подменяют сам `httpx.AsyncClient` фабрикой `MockTransport` (`tests/test_user_agent.py:59`,
  `tests/test_proxy_config.py:135`), значит клиент, созданный при импорте, ускользает от патча и сьют долбит реальную сеть; все 11 per-call конструкций несущие.
- НЕ помещайте диспетчерские `if/elif`-цепочки сайтов в `services/` и не парсите ответы инлайн в `transport.py` / клиентах. Диспетчеризация живёт в `api_raw.py` / `__init__.py`, парсинг — в `parsers/` + `models.py`. НЕ
  делайте в тестах реальных сетевых вызовов.
- НЕ копируйте стиль stdlib-`logging`, используемый здесь. `joyreactor/` — единственное исключение проекта: `logger.*` срабатывает 14 раз (client.py 9, transport.py 4, graphql_no_login.py 1), а `html_extractor.py:18`
  строит `logger`, который никогда не использует. `src/app` всюду использует санкционированный фасад `log_*`. Legacy, а не прецедент.
