# src/app — сборка приложения

Фабрика приложения, жизненный цикл (lifespan), синглтоны, обвязка БД/сессий, гейты авторизации.
HTTP живёт в `routes/`, бизнес-логика в `services/`, фоновые задачи (task) в `tasks/`. Схемой
владеет ТОЛЬКО `src/alembic/`. **110 `.py` / 35878 LOC** (перемерено 2026-11-29 по `git ls-files` +
`wc -l`) — routes 26/8791, services 44/15355, tasks 25/5497, верхний уровень 15/6235; слагаемые
сходятся в 35878. Прошлый замер KB (2026-11-04) — 84/20436: после него прибавились
`services/{setup_ops,totp_replay,sfw_classify,content_kind,rating_model,model_tagger,iqdb,trash}.py`,
`routes/trash.py` и пакет `tasks/` для классификации, то есть рост числа файлов почти весь пришёлся
на 2026-11-безопасность и SFW-работы.

> **Плагинная система УДАЛЕНА (pass 2c, 2026-11-04), и вот почему.** `plugins.py`, `src/plugins/`
> (BasePlugin ABC + PluginManager + AST-guard + SHA-256 TOFU) и два атрибута состояния приложения —
> менеджер плагинов и карта загруженных (оба жили в `app.state`, имена легко найти в истории git) —
> существовали, но ни один плагин никогда не был установлен, поэтому менеджер всегда был `None`:
> каждый потребитель уже читал его через `getattr(..., None)` и пропускал плагинную ветку, а
> админский Plugins View удалён из фронтенда ещё в `ebfd80d`. То есть
> путь был мёртв в продакшене. Что осталось от плагинного слоя намеренно: ключи настроек
> `plugins_enabled` / `plugins_hashes` / `plugin_credentials` (удаление персистентного ключа — решение
> о данных, не этот проход; первые два теперь НЕ читаются, третий пишется и редактируется).
> Три эндпоинта-отказника, которые дольше всех жили после плагинов, **вырезаны** в `d7430a1`:
> `/api/content-mgmt/plugin-sources` (всегда `{'sources': []}`),
> `/api/content-mgmt/search/plugin-gallery` и `.../download-plugin-async` (всегда 503) — вместе со
> всеми ветками фронтенда, которые их звали. Причина: их вызовы были мертвы ровно настолько же,
> насколько сами эндпоинты — `plugin-sources` всегда отдавал `[]`, поэтому «плагинная галерея» не
> срабатывала никогда, а `download-plugin-async` был fallback'ом для источника без клиента.

## ГДЕ ИСКАТЬ

| Ищем | Где |
|---|---|
| `create_app()` — единственная точка входа; импорты роутеров ВНУТРИ неё | `__init__.py:272`, `:600-619` |
| `include_router` × 20 + `comics_router` (сам ре-инклюдит 3 саб-роутера); префикс `prefix='/api'` получает только `realtime` | `__init__.py:621-642` |
| Старт жизненного цикла (lifespan): каталог БД → бэкап → alembic → seed → задача (task) метрик | `__init__.py:140-244` |
| Останов lifespan: разбор vault → отмена фона → gather(5 с) → `engine.dispose()` | `__init__.py:245-269` |
| Мидлварь `auth_redirect` · набор security-заголовков | `__init__.py:291`, `:498` |
| Глобальные обработчики исключений, `/api/*` → `{'error': snake}` | `__init__.py:503`, `:520` |
| Статический mount из allow-list `/static/{css,dist,favicon,fonts,legacy}` · `/thumbs/{path}` (выход за контейнер → 404 → auth 401) | `__init__.py:568` |
| `session.secret_key` генерация + сохранение · `render_template()` | `config.py:399`, `__init__.py:75` |
| `spawn_task()`, GC-гард `_bg_tasks`, прогресс scan/thumb/download, счётчики неудачных логинов | `state.py:82`, `:79` |
| `_safe_media_path()` граница SSRF · `is_restricted_path` · `_norm_path` | `config.py:444`, `:439`, `:432` |
| Исходящие соединения: `PinnedAsyncTransport` (резолв ОДИН раз, адрес в URL, `Host:`/SNI сохранены) · классы прокси · `blocked_address` | `config.py:701`, `:585`, `:660` |
| Хардкод пути к БД · файл настроек · дефолты · кэш настроек 5 с | `config.py:40`, `:51`, `:230`, `:311` |
| Async-движок (создан ПРИ ИМПОРТЕ) · фабрика сессий · `_DBGate` · `get_async_session()` | `database.py:57`, `:63`, `:72`, `:150` |
| `get_db()` УСТАРЕЛ (deprecated); единственный реальный вызывающий — `_has_users_sync` | `database.py:37`, `auth.py:118` |
| Bootstrap-гейт: три состояния `users` + `_installer_proven` (токен / прямой loopback) · `require_auth`/`require_admin` · sync `_admin_required` | `auth.py:40-172`, `:178`, `:244`, `:292` |
| Токен первого запуска: 24 байта → 0600-файл рядом с БД + одна строка `setup_token=` · `client_is_direct_local` | `services/setup_ops.py:113`, `:246` |
| Серверные сессии: `rotate()` на смене пароля · `invalidate_user_sessions` (в т.ч. pending-2FA по `json_extract`) · durable-бюджет `attempts:2fa:<uid>` | `session_server.py:204`, `:282`, `:331` |
| 11 ORM-моделей (импортирует ровно ОДИН файл: `alembic/env.py:8`) | `models.py` |
| ~~Загрузка плагинов: opt-in + TOFU SHA-256~~ **УДАЛЕНО в pass 2c**: нет `plugins.py`, нет `init_plugins()`, в `app.state` больше нет ни менеджера плагинов, ни карты загруженных; идентичность сайта — `sources/` | `__init__.py` (места вызова больше нет) |
| Логирование: `configure_structlog()` + `get_logger(__name__)`; в `create_app` — вызов конфигуратора процессоров · `LOCALE` en/ru 376+376 · 71 класс `BaseModel` (`grep -c 'class .*BaseModel'`; `TagAlias`, `FetchAliasesResult`, `TagsResolveResult` удалены вместе с фичей алиасов — было 74) | `logging_setup.py:230`, `__init__.py:337`, `i18n.py:16`, `schemas.py` |
| `GET /api/gallery` — ЕДИНСТВЕННЫЙ галерейный контракт; SPA-оболочка одна, `/mediavault/gallery` (алиасы `gallery-vue`/`gallery-v2` удалены) | `routes/media.py:658`, `routes/pages.py:168`, `:228` |
| 8-колоночный SELECT из `files` (paged `:149` / fetch-all `:155`) → маппинг строк, построчный `fetched` `:167` · `COUNT(DISTINCT path)` `:168` · лимит 200 (`media_helpers.py:593`) · 3 ключа сортировки, БЕЗ `path`-тайбрейкера | `services/media_gallery.py:149`, `schemas.py:11-20`, `services/media_helpers.py:599-604` (применены `media_gallery.py:143-144`) |
| Обрезка AR миниатюр `_THUMB_RATIO_LIMIT = 21/9` (`config.py:191`, обоснование `:182-190`) · место обрезки `thumbnail.py:34-58` · `get_image_dimensions` → `(0, 0)` только при отказе PIL (`media_helpers.py:389`; 1 живая строка) | `services/thumbnail.py:34-58`, `services/media_helpers.py:389` |
| `GET /api/fetch_file` MD5→теги r34+danbooru, `require_admin` (закоммичен 2026-11-29) | `routes/media.py:1016` → `services/media_fetch.py:33` |

## СОГЛАШЕНИЯ

- **Импорты внутри фабрики.** Каждый импорт роутера сидит в теле `create_app()`; импорты на уровне
  модуля возвращают цикл циклических импортов. То же для стартовых вызовов `asyncio.to_thread`.
- **Порядок мидлварей ОБРАТЕН регистрации** (Starlette `add_middleware` делает `insert(0,…)`).
  Снаружи→внутрь: ServerError → Session → metrics → `_SecurityHeaders` → `auth_redirect` →
  ExceptionMiddleware → роут. Значит, `auth_redirect` выполняется ПОСЛЕДНИМ. НЕТ CORS / GZip /
  лимита размера тела (`max_body_size` не передаётся в `FastAPI()`). CSRF **есть** —
  подписанный double-submit (`src/app/csrf.py`), регистрируется ПЕРЕД `ServerSessionMiddleware`,
  поэтому идёт внутри неё и уже видит `scope['session']`; мутирующие `/api/*` требуют
  `X-CSRF-Token`, зеркалящий `csrf`-cookie.
- **Отказы lifespan не фатальны.** Бэкап и `alembic upgrade head` идут в воркер-потоке (env.py зовёт
  `asyncio.run()`, что незаконно внутри цикла) и только логируют; сначала `cfg.config_file_name = None`,
  поэтому `fileConfig(disable_existing_loggers=True)` в env.py не может убить логирование приложения.
- **Статические mount'ы берутся только из цикла по allow-list.** `static/vue` (TS-исходники) и
  `static/lib` (мёртвый вендоренный three.js) намеренно не раздаются; mount вне tuple заново
  открывает disclosure.
- **Форма ошибки — `{'error': snake_string}`**, никогда `{'detail': ...}`. `RequestValidationError`
  не переопределён, так что 422 по-прежнему возвращают FastAPI-овский `{'detail': [...]}`.
- **БД**: движок создан при импорте (`database.py:57-61`), поэтому порядок импортов в
  `tests/conftest.py` священен. `get_async_session()` не коммитит и не делает rollback — каждый
  пишущий зовёт `await session.commit()`; `session.rollback()` в `src/app` не встречается. `_DBGate`
  сериализует только подмену файла БД (единственное место `_db_gate.write()` — `routes/db_mgmt.py:127`);
  каждая сессия берёт `read()`.
- **Фоновая работа только через `state.spawn_task(name, coro)`** — сильная ссылка в `_bg_tasks`,
  чтобы ожидающие корутины не собирались GC; исключения глотаются+логируются, ретраев нет.
- **Авторизация — двойная идиома**: async `Depends(require_auth/require_admin)` в сигнатурах, или
  sync `_auth_required/_admin_required(request)`, возвращающий `JSONResponse` для возврата из тела.

## АНТИ-ПАТТЕРНЫ

- **Никогда** не делайте `metadata.create_all()` или какой-либо DDL в `models.py`/`database.py`.
  Схема = только Alembic.
- **Никогда** не импортируйте роутер на уровне модуля в `__init__.py`; **никогда** не добавляйте
  статический mount вне allow-list `('css','dist','favicon','fonts','legacy')`; **никогда** не
  возвращайте `{'detail': ...}` и не добавляйте per-route обработчик исключений — `__init__.py:382` /
  `:399` — единственные.
- **Никогда** не используйте `get_db()` в новом коде: `async with get_async_session() as session:` + `text()`.
- **Никогда** не дублируйте хелперы поиска файла / категорий тегов. `find_file_in_db`,
  `_relocate_or_clean`, `_get_tag_categories` существуют И в `database.py` (старее, без кэша), И в
  `services/media_helpers.py` (канонические: параметр `settings` + негативный кэш) — чините
  media_helpers и удалите копии из `database.py`. То же для `META_TAGS` / `_norm_path` /
  `is_restricted_path` (канонический дом — `config.py`).
- **Никогда** не используйте `print()` и не заводите второй стек логирования: единственный вход —
  `from .logging_setup import get_logger` + `log = get_logger(__name__)` + `log.info('event', k=v)`;
  `logging.config.dictConfig` вызывает только `logging_setup.py`. `helpers.py` держит мост уровня
  (`_set_log_level`/`LOG`) и ВРЕМЕННЫЙ shim `log_*` для `tagfetch_*` — shim удаляется вместе с
  последним таким модулем (`tests/test_logging_migration.py`).
- **Никогда** не считайте ORM путём данных: ноль `session.query()`, все 45 модулей используют сырой
  `sqlalchemy.text()`. Единственный в дереве `select(File)` — пример в docstring на `database.py:153`.
- **Никогда** не берите аспект из безликого CSS-значения и никогда не зажимайте полно-bleed
  поверхность контейнерным `px` max-width, чтобы спрятать несовпадение. Серверная обрезка — жёсткий
  клэмп `21/9`, так что миниатюра файла вне `[0.4286, 2.3333]` НЕ совпадает по аспекту с пейлоадом
  (16 из 2832 живых строк). Выводите аспект из `width/height`; чтобы убрать обрезку, меняйте
  `config.py:191` и место обрезки (`services/thumbnail.py:34-58`).
- **Никогда** не полагайтесь на стабильность `ORDER BY`, которой нет. Все три ключа сортировки
  (`services/media_helpers.py:431-434`) неуникальны без `path`-тайбрейкера, поэтому страницы
  `LIMIT/OFFSET` могут повторять или пропускать строки. Зато счётчики `total`/`pages` ОТСЛЕЖИВАЮТ
  серверные фильтры `tagged`/`untagged` (SQL-предикаты на `media_gallery.py:135-142`, питают
  `COUNT(DISTINCT path)` на `:168`), и SPA читает построчный флаг `fetched` из пейлоада, а не
  пере-выводит его — так что старая ловушка «оба счётчика описывают НЕФИЛЬТРОВАННОЕ множество» к
  этим двум параметрам больше не применяется.

## ФАКТЫ, КОТОРЫЕ УДИВЛЯЮТ

- `models.py:1-7` заявляет, что модели «synced with the raw-SQL schema in database.py». Ложь:
  `database.py` не держит никакого DDL, а docstring опускает `TagAlias`. `TagCategory.members`
  (`:118-120`) не имеет ни ForeignKey, ни `primaryjoin`, поэтому `configure_mappers()` бросает
  `NoForeignKeysError` — латентно, потому что ORM никто не запрашивает.
- **Ноль пользователей — уже НЕ «открытый доступ» (с 2026-11-29).** Окно F-22 осталось, но
  синтетического админа получает только доказавший установку звонящий: токен установки
  (`?token=`, `X-Setup-Token`, поле тела или cookie) ИЛИ ПРЯМОЕ локальное соединение — сокет на
  loopback, ни одного заголовка прокси (`X-Forwarded-For` / `X-Real-IP` / `Forwarded` /
  `X-Forwarded-Host`) и `Host` — loopback-литерал (`auth.py:154-218`, `setup_ops.client_is_direct_local`).
  Простой «пир 127.0.0.1» больше не годится: прокси на той же машине приводит любого клиента как
  loopback. Остальные получают `503 {'error':'setup_required'}` на `personal`-развёртывании и `401`
  на `public`; `GET /setup` остаётся достижимой, иначе мастер не завершить. Поиск пользователей
  ТРЁХЗНАЧНЫЙ (`present|absent|unknown`) и `unknown` ПАДАЕТ ЗАКРЫТО — `503 auth_unavailable`
  (`auth.py:40-59`). Старое «отказ БД выглядит как ноль пользователей» было ошибкой, а не
  свойством: именно она превращала недоступность базы в приглашение стать админом. Синхронный
  `_auth_required` (`:292`) сохраняет прежнее поведение — при пустой таблице он возвращает `None`,
  но НИКОГДА не выдаёт роль, так что это чтение настроек/косметическая запись, а не админ.
- Авторизация бросает `HTTPException(401, detail={'error': 'auth_required'})`, а обработчик делает
  `str(exc.detail)`, так что реальное тело 401 — `{"error": "{'error': 'auth_required'}"}`.
  Шаблонов `404.html`/`5xx.html` нет, поэтому fallback на `__init__.py:393-397` рендерит ошибки страниц.
- Логин-троттлинг: 5 неудач на `username|ip` → 429, плюс 30 неудач на один IP по любым именам,
  TTL 900 с (`routes/auth.py:41`, `:53`, `state.py:116`); TOTP/2FA: **10** неудач / 900 с,
  `valid_window=1`, 10 хэшированных recovery-кодов (`routes/auth.py:38-41`). Прежние «20 неудач TOTP»
  устарели: бюджет стал `VERIFY_MAX_ATTEMPTS = 10` и живёт в durable-строке `attempts:2fa:<uid>`,
  поэтому перезапуск челленджа не выдаёт свежие попытки.
  `init_plugins()` (`__init__.py:448-449`) не добавляет ни мидлварей, ни mount'ов, ни роутов — и с
  pass 2c его нет вовсе.
- **Токен первого запуска — единственный секрет, который клиент не может получить по сети.** 24
  случайных байта (`secrets.token_urlsafe` → 32 символа, 192 бита), генерируются на первом
  `GET /setup`, пишутся `0600` в `<DB_DIR>/setup_token` и ОДИН раз логируются как
  `setup_token=` (ключ намеренно не входит в редактируемый набор `redact_secrets`). `POST /setup`
  принимает его из тела (`setup_token`), заголовка `X-Setup-Token`, query `?token=` или cookie;
  `GET /setup?token=…` ставит HttpOnly-cookie с `path=/setup`, чтобы мастер POST-ил без правок
  фронтенда. Файл удаляется, как только первый пользователь создан. Владение —
  `services/setup_ops.py` (`ensure_setup_token` `:113`, `supplied_setup_token` `:271`,
  `clear_setup_token` `:292`); гейт `GET /setup` — `routes/misc.py:140`.
- **Сессия и 2FA: смена пароля РОТИРУЕТ токен, а не только чистит чужие строки.** `set_password`
  делает `invalidate_user_sessions(..., keep_row_id=…)`, затем `request.session.rotate()` —
  старая cookie умирает, новая приходит в ТОМ ЖЕ ответе. Включение 2FA удаляет прочие сессии
  (`keep_row_id` — текущая, она только что доказала пароль и код). Регистрация TOTP ЗАНИМАЕТ шаг
  через `CLAIM_TOTP_STEP_SQL`, поэтому код подтверждения нельзя повторить на входе. `invalidate_user_sessions`
  удаляет и pending-2FA строки по `json_extract(data,'$.pending_2fa_user_id')` — у них `user_id`
  NULL, — но durable-бюджет `attempts:2fa:<uid>` переживает вызов. Logout авторитетен: если строку
  удалить не удалось, ответ `500 {'error':'logout_failed'}`, хотя cookie гасится всё равно.
- **`/api/login` больше не «освобождён без доказательств».** Как и `POST /setup`, он входит в
  `csrf.SAME_ORIGIN_PATHS`: токена там быть не может, поэтому решение принимается по
  `Origin` / `Sec-Fetch-Site`. Клиент без этих заголовков (curl, скрипт) по-прежнему проходит —
  «браузер ничего не сообщил» не равно «инициатор чужой». Иначе чужая страница могла бы залогинить
  жертву в аккаунт атакующего (login CSRF).
- **Исходящее соединение пиннится к адресу, который проверили.** `config.PinnedAsyncTransport`
  резолвит имя ОДИН раз, отказывает, если хоть один ответ не глобально маршрутизируем
  (`blocked_address` через `is_global`, плюс multicast), и подставляет проверенный IP в URL,
  сохраняя `Host:` и TLS SNI. Классы прокси различаются: direct и `socks5`/`socks5h` получают
  АДРЕС (`socks5h` принудительно работает в клиентском режиме — имя резолвим мы); http(s)-прокси с
  `http://`-origin получает адрес в absolute-form URI; http(s)-прокси с `https://`-origin пиннить
  нельзя (CONNECT и SNI — это имя), поэтому проходят только хосты из `TRUSTED_PROXY_HOSTS` +
  суффиксов, а всё остальное отклоняется `blocked_url` ДО DNS и до сокета.
- **Чтение библиотеки разделено на три набора прав, и это не косметика.** `/api/gallery` —
  ПЕРЕЧИСЛЕНИЕ (`view|tag|comics-edit|admin`); `/api/thumbnail` и `/api/fileinfo` — ЧТЕНИЕ
  известного пути (`view|comics|search|tag|comics-edit|admin`); `/api/media` отдаёт ОРИГИНАЛ,
  поэтому `search` не принимает (`view|comics|tag|comics-edit|admin`), а для `Comics/`/`nhentai/`
  дополнительно требует `comics` или `comics-edit`. Раньше «объединение шести прав» стояло на всех
  трёх эндпоинтах, и аккаунт только с `search` получал всю библиотеку из `/api/gallery`; это
  состояние прожило один день (`d95733d`, `a3034d4`).
- У `GET /api/gallery` ОДИН бэкенд-контракт, но история Vue-галереи — минное поле: ЖИВАЯ Vue-галерея —
  `static/vue/src/mediavault/views/gallery/` (**43 `.ts`/`.vue` + 6 `.css`** — **в git с 2026-10-16**;
  до того существовала только на диске), поколение `static/vue/src/mediavault/views/gallery-v2/`,
  которое построили 22 коммита (**46 путей**), **УДАЛЕНО** — тогда с диска, само удаление в git с
  `d24c926`. Legacy vanilla-JS галерея и весь `static/legacy/` удалены в `9a213de`; единственный
  адрес — `/mediavault/gallery`. Более ранний v4 (`71639c8`) был полностью откачен в `a91a036`. Поток
  row-major объявлен владельцем священным (2026-09-19) и теперь доставляется АБСОЛЮТНЫМИ БОКСАМИ —
  `views/gallery/core/layout/masonry.ts` раздаёт `index % columns` по кругу и эмитит размещения в
  порядке индекса; то, от чего это страхует, — старый flex-column пэкер `i % _cols` (`gallery.js:348`,
  чей собственный комментарий на `:339` верно диагностировал, что CSS-колонки не могут гарантировать
  row-major при карточках переменной высоты).
