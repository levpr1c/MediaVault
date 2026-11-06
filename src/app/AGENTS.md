# src/app — сборка приложения

Фабрика приложения, жизненный цикл (lifespan), синглтоны, обвязка БД/сессий, гейты авторизации.
HTTP живёт в `routes/`, бизнес-логика в `services/`, фоновые задачи (task) в `tasks/`. Схемой
владеет ТОЛЬКО `src/alembic/`. **84 `.py` / 20436 LOC** (`find` + `wc -l`, перемерено 2026-11-04
после удаления фичи tag-aliases: `routes/tag_aliases.py` 209 + `services/tag_resolver.py` 324 ушли) —
routes 23/6340, services 30/6953, tasks 18/2621, верхний уровень 13/4522. Все счётчики — по файлам
на диске; слагаемые сходятся в точности в 20436. До удаления было 86/20969, до pass 2c — 80/19274
(`plugins.py` и `tasks/content_search_dl_plugin.py` удалены там).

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
| `create_app()` — единственная точка входа; импорты роутеров ВНУТРИ неё | `__init__.py:215`, `:452-467` |
| `include_router` × 18; префикс `prefix='/api'` получает только `realtime` | `__init__.py:473-491` |
| Старт жизненного цикла (lifespan): каталог БД → бэкап → alembic → seed → задача (task) метрик | `__init__.py:113-187` |
| Останов lifespan: разбор vault → отмена фона → gather(5 с) → `engine.dispose()` | `__init__.py:188-212` |
| Мидлварь `auth_redirect` · набор security-заголовков | `__init__.py:233`, `:268-273` |
| Глобальные обработчики исключений, `/api/*` → `{'error': snake}` | `__init__.py:382`, `:399` |
| Статический mount из allow-list `/static/{css,dist,favicon,fonts,legacy}` · `/thumbs/{path}` (выход за контейнер → 404 → auth 401) | `__init__.py:420-423`, `:430` |
| `session.secret_key` генерация + сохранение · `render_template()` | `__init__.py:317-323`, `:48` |
| `spawn_task()`, GC-гард `_bg_tasks`, прогресс scan/thumb/download, счётчики неудачных логинов | `state.py:82`, `:79` |
| `_safe_media_path()` граница SSRF · `is_restricted_path` · `_norm_path` | `config.py:291`, `:286`, `:279` |
| Хардкод пути к БД · файл настроек · дефолты · кэш настроек 5 с | `config.py:28`, `:39`, `:167`, `:198` |
| Async-движок (создан ПРИ ИМПОРТЕ) · фабрика сессий · `_DBGate` · `get_async_session()` | `database.py:57`, `:63`, `:70`, `:147` |
| `get_db()` УСТАРЕЛ (deprecated); единственный реальный вызывающий — `_has_users_sync` | `database.py:35`, `auth.py:52` |
| Открытый доступ при нуле пользователей · `require_auth`/`require_admin` · sync `_admin_required` | `auth.py:25`, `:65`, `:128` |
| 11 ORM-моделей (импортирует ровно ОДИН файл: `alembic/env.py:8`) | `models.py` |
| ~~Загрузка плагинов: opt-in + TOFU SHA-256~~ **УДАЛЕНО в pass 2c**: нет `plugins.py`, нет `init_plugins()`, в `app.state` больше нет ни менеджера плагинов, ни карты загруженных; идентичность сайта — `sources/` | `__init__.py` (места вызова больше нет) |
| Логирование: `configure_structlog()` + `get_logger(__name__)`; в `create_app` — вызов конфигуратора процессоров · `LOCALE` en/ru 376+376 · 71 класс `BaseModel` (`grep -c 'class .*BaseModel'`; `TagAlias`, `FetchAliasesResult`, `TagsResolveResult` удалены вместе с фичей алиасов — было 74) | `logging_setup.py:230`, `__init__.py:337`, `i18n.py:16`, `schemas.py` |
| `GET /api/gallery` — ЕДИНСТВЕННЫЙ галерейный контракт; SPA-оболочки `gallery-vue`/`gallery-v2` (обе теперь в git; `gallery-vue` — надгробный redirect) | `routes/media.py:224`, `routes/pages.py:180-188`, `:191-199` |
| 8-колоночный SELECT из `files` (paged `:149` / fetch-all `:155`) → маппинг строк, построчный `fetched` `:167` · `COUNT(DISTINCT path)` `:168` · лимит 200 (`media_helpers.py:430`) · 3 ключа сортировки, БЕЗ `path`-тайбрейкера | `services/media_gallery.py:149`, `schemas.py:11-20`, `services/media_helpers.py:431-434` (применены `media_gallery.py:143-144`) |
| Обрезка AR миниатюр `_THUMB_RATIO_LIMIT = 21/9` (`config.py:157`, обоснование `:148-156`) · место обрезки `thumbnail.py:34-58` · `get_image_dimensions` → `(0, 0)` только при отказе PIL (`media_helpers.py:245`; 1 живая строка) | `services/thumbnail.py:34-58`, `services/media_helpers.py:231-245` |
| `GET /api/fetch_file` MD5→теги r34+danbooru, `require_admin` (НЕ ЗАКОММИЧЕНО) | `routes/media.py:488` → `services/media_fetch.py:33` |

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
  `config.py:157` и место обрезки (`services/thumbnail.py:34-58`).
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
- Ноль пользователей = ОТКРЫТЫЙ ДОСТУП (F-22): `require_auth` возвращает синтетического админа
  (`auth.py:79`). Гейт — пустота таблицы `users`, никогда конфиг-флаг. `_has_users`/`_has_users_sync`
  деградируют до `False` при ошибке БД (`auth.py:38`, `:57`), так что отказ БД выглядит как
  «нет пользователей».
- Авторизация бросает `HTTPException(401, detail={'error': 'auth_required'})`, а обработчик делает
  `str(exc.detail)`, так что реальное тело 401 — `{"error": "{'error': 'auth_required'}"}`.
  Шаблонов `404.html`/`5xx.html` нет, поэтому fallback на `__init__.py:393-397` рендерит ошибки страниц.
- Логин-троттлинг: 5 неудач на `username|ip` → 429, TTL 900 с (`routes/auth.py:34`, `state.py:116`);
  TOTP: 20 неудач / 900 с, `valid_window=1`, 10 хэшированных recovery-кодов (`routes/auth.py:30-36`).
  `init_plugins()` (`__init__.py:448-449`) не добавляет ни мидлварей, ни mount'ов, ни роутов — и с
  pass 2c его нет вовсе.
- У `GET /api/gallery` ОДИН бэкенд-контракт, но история Vue-галереи — минное поле: ЖИВАЯ Vue-галерея —
  `static/vue/src/mediavault/views/gallery/` (33 файла — **в git с 2026-10-16**; до того существовала
  только на диске), поколение `static/vue/src/mediavault/views/gallery-v2/`, которое построили
  22 коммита (**46 путей**), **УДАЛЕНО** — тогда с диска, само удаление в git с `d24c926` — а legacy
  vanilla-JS галерея всё ещё единственная, на которую ссылается навигация (владелец постановил, что
  удалять её нельзя). Более ранний v4 (`71639c8`) был полностью откачен в `a91a036`. Поток row-major
  объявлен владельцем священным (2026-09-19) и теперь доставляется АБСОЛЮТНЫМИ БОКСАМИ —
  `views/gallery/core/layout/masonry.ts` раздаёт `index % columns` по кругу и эмитит размещения в
  порядке индекса; то, от чего это страхует, — старый flex-column пэкер `i % _cols` (`gallery.js:348`,
  чей собственный комментарий на `:339` верно диагностировал, что CSS-колонки не могут гарантировать
  row-major при карточках переменной высоты).
