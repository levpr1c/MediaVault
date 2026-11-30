# src/app/routes/ — HTTP-слой

**26 `.py` / 8791 LOC** (`git ls-files` + `wc -l`, перемерено 2026-11-29) = 21 файл верхнего
уровня (включая `__init__.py`-маркер) + 5 в `comics/`. Это на три файла больше замера 2026-11-04
(23/6353): добавились `trash.py`, а `content_search.py`/`media.py` выросли на security-работе.
Один модуль = один
`APIRouter()` с именем `{name}_router`; саб-роутеры `comics/` — голые
`router = APIRouter()`, ре-инклюжены 3× в `comics/__init__.py`.
**24 инстанса `APIRouter()`** — 20 именованных роутеров верхнего уровня + `comics_router` + 3
саб-роутера, несущие **171** декоратор эндпоинтов (все хендлеры — `async def`; ни одного
sync-эндпоинта). Было 167: `trash.py` вернул три, `media.py` прибавил `/api/media` через
`api_route(['GET','HEAD'])`, а `fetch_file` снова на месте.
Все роутеры верхнего уровня импортируются и `include_router()`ятся ВНУТРИ `create_app()`
(`app/__init__.py:621-642`) — гард от циклических импортов. Только `realtime_router` получает
`prefix='/api'`; всякий другой путь абсолютен в
декораторе. Ноль `@app.exception_handler` здесь — единственные обработчики `app/__init__.py:503` и `:520`.

## ИНВЕНТАРЬ РОУТЕРОВ (замер: `wc -l`, декораторы эндпоинтов)

| Файл | LOC | Роуты | Содержимое / подводные камни |
|---|---:|---:|---|
| `admin.py` | 922 | 24 | `/api/admin/access*`, dashboard, запуск сканов, роль/права/сессии. Определяет `require_permission:108`, `require_any_permission:149`, `require_server_download:207`. `/content-mgmnt:316` — ОПЕЧАТКА, мёртвый роут. Прежний `/api/admin/backends/status` и плагинные эндпоинты удалены |
| `auth.py` | 738 | 11 | login/logout, auth_status, set_password, change_username, TOTP 2FA (5 эндпоинтов). Константы троттлинга `:38-53` (5 логин / 30 на IP / **10** TOTP неудач, TTL 900 с, 10 recovery-кодов). Единственный файл, трогающий потребителя `get_db()` — `_has_users_sync`. С 2026-11-29: смена пароля ротирует токен, logout авторитетен, регистрация 2FA занимает шаг |
| `db_mgmt.py` | 1030 | 15 | export/import_db, clear_*, regenerate_thumbnails, `regenerate_thumbnails/start` (POST: чистит кэш + выдаёт одноразовый токен), `/stream` (SSE, только с `?token=`), cancel_regen. Единственное место `_db_gate.write()` — `:457`. **Экспорт и импорт только за `require_god`** (`:62`): `admin` получает `403 {'error':'forbidden'}`. `GET /api/regenerate_thumbnails_status` — за `require_admin` |
| `media.py` | 1028 | 8 | `/api/gallery:657`, browse, `GET|HEAD /api/media:758`, thumbnail:898, fileinfo:993, cdn, similar, `fetch_file:1016` (`require_admin`), pick_folder. **`/api/thumbnail` больше НЕ отдаёт оригинал**: только произведённый AVIF, иначе `415 {'error':'thumbnail_unavailable'}`; генерирует синхронно на холодном кэше (`:956` → PIL/ffmpeg). Граница SSRF через `_safe_media_path()` + `_relocated_within_roots()` ↔ `tests/test_security_fixes.py` |
| `misc.py` | 591 | 14 | `/setup`, `/settings`, `/api/settings`, theme/effects, nhentai+ehentai, credential backend (`POST /api/set_credential_backend:266` строит `KeyringStore()`), find-originals. `GET /setup` — гейт токена установки (`:140`); использует sync `_auth_required(request)` в 2 телах. **Проекция настроек ОДНА** (`_settings_for` → `_non_admin_settings`): `/api/settings` и HTML `/settings` спрашивают одну функцию, потому что раньше отвечали по-разному и только один ответ был безопасным. Не-админу вырезаются `secret_key`/`credentials`/`plugin_credentials`/`metrics_token`, а `proxy_url` отдаётся структурно (`scheme://host[:port]`) плюс флаг `proxy_configured` — в этом URL могут лежать логин и пароль прокси. `api_files_without_tags` (`:581`) стоит на `require_library_enumerate()`, а не на `require_auth`: иначе любой с сессией перечислял бы пути и теги всей библиотеки |
| `content_search.py` | 392 | 12 | `/api/content-mgmt/search*`, 8 download-эндпоинтов все за `Depends(require_server_download())`. Проверка vault-lock `'Cryptomator' in media_dir:350` только выбирает i18n-ключ; загрузки гейтятся отдельной проверкой истинности `os.listdir(media_dir)` |
| `tagfetch.py` | 522 | 13 | `/api/auto_*`, check_status, clear_cache, popular_tags, categories, save_file/save_all. Смешивает `Depends` с 5 sync-вызовами `_admin_required(request)` |
| `new_search.py` | 108 | 3 | `/api/new/{top-tags,tags,posts}` — поиск v2: локальный индекс тегов + «новое после самого свежего своего поста». Логика в `services/search_v2.py`, гейт `require_auth` |
| `new_feeds.py` | 189 | 4 | `/api/new/feeds` — список ЛЕНТ «Что нового» (лента = артист, т.е. тег категории `artist`). `GET` под `require_permission('search')` (право то же, что у страницы `/mediavault/new`), `POST {tag, action: add\|remove\|up\|down}` под `require_admin`, CSRF — общий мидлварь. `GET /api/new/feed/{tag}?sources=&limit=&cursor=` — сетевые посты одной ленты (то же право `search`), логика в `services/artist_feed_posts.py`; битый `cursor` — `{'error':'invalid_cursor'}` 400, остальное — `{'error': snake}`. Список лент по-прежнему без сети (`services/artist_feeds.py`) |
| `new_download.py` | 108 | 1 | `POST /api/new/download` — кнопка стены «Что нового». Тело `{source, file_url, page_url?, post_id?, post_date?, tags}` (`tags` — и массив, и пробело-разделённая строка: нормализуется в CSV), ответ `{task_id}` из `tasks.content_search_manager.start_background_task`; опрашивается СУЩЕСТВУЮЩИМ `GET /api/content-mgmt/search/task/{task_id}` — второго канала нет. Гейт `require_server_download()` (НЕ `search`: право искать не даёт права писать на диск; god обходит), CSRF — общий мидлварь. Фронтенд (`views/new/WallView.vue`) читает `canServerDownload` и не рисует действие тем, кому политика откажет; 403 остаётся авторитетным. Тело ответа ограничено `config.MAX_DOWNLOAD_BYTES` (1 ГиБ) — ОДНО число на оба писателя медиадиска, и `fetch_original` пишет во временный `.mvdl-*.part` с `os.replace` на финальное имя только после закрытия ответа. 400 `{'error': source_required\|file_url_required\|unknown_source\|invalid_url\|tags_too_long\|invalid_json\|invalid_data}`; `unknown_source` — id, которого нет в `services.content_search_download._SOURCE_FOLDER` (joyreactor сюда не входит: там единица — пост, а не файл) |
| `pages.py` | 379 | 21 | Роуты HTML-шеллов; `/content-mgmt/{path:path}` отдаёт SPA только для путей из whitelisted, иначе 404. 18 из 23 декораторов — `Depends(require_permission(...))`; 23 декоратора дают 21 УНИКАЛЬНЫЙ путь, потому что `/mediavault`, `/mediavault/`, `/mediavault/search` и `/mediavault/new` зарегистрированы ДВАЖДЫ (`:198` и `:242`, тела идентичны, побеждает первый — предсуществующая дупликация, не этот проход). `GET /mediavault/new` — оболочка поиска v2, то же право `search` и та же `mediavault.html`, что у `/mediavault/search`. `GET /mediavault/gallery` — ЕДИНСТВЕННЫЙ адрес галереи (Vue-SPA, `require_permission('view')`); алиасы `gallery-vue`/`gallery-v2` УДАЛЕНЫ, а не перенаправлены. **Три template-only страницы УДАЛЕНЫ 2026-11-15** (владелец: «популярные теги УДАЛЯЕМ, шаблона УДАЛЯЕМ -> портируем на ts vue»): `/popular-tags` (единственный роут в дереве БЕЗ auth-зависимости — отдавал теги библиотеки анонимам, и ни один шаблон/SPA/шелл на него не ссылался), `/content-mgmt/tags-auto` и `/content-mgmt/tags-manual` (легаси-tagfetch, полностью покрыты порталом SPA `/content-mgmt/tagfetch`). Все три — 404, не редирект, по тому же правилу, что снятые галерейные алиасы |
| `dedup.py` | 622 | 5 | deduplicate, rehash(+progress), find/remove-duplicates. **Подтверждение кандидатов по пикселям (2026-11-28/29)** живёт здесь, не в `services/`: потолок `_CONFIRM_MAX_PIXELS = 64 MP` читается из ЗАГОЛОВКА до декодирования, бюджет `_CONFIRM_TIME_BUDGET = 15 с` + `_CONFIRM_HARD_TIMEOUT = 20 с`, потолок бакета phash `32`, отдельный рабочий поток `_CONFIRM_POOL`. Ответ несёт блок `confirm` (`decodes` / `oversized` / `buckets_skipped` / `timed_out`), чтобы «не проверяли» никогда не читалось как «дубликатов нет» (`:57-132`, `:423`) |
| `samples.py` | 435 | 4 | Превью `sample_<hash>(N)` → оригинал с сайта. `GET /api/samples` — только локальный обход ФС + чтение БД, БЕЗ сети; отдаёт ВСЕ найденные превью с `state` (`ready` / `unindexed` / `unresolvable` для 40-hex SHA-1) и счётчики `unindexed` / `unresolvable` / `missing`; `GET /api/samples/{id}/original` — один удалённый lookup по `tags=md5:<hash>`, при промахе `{'error': 'original_not_found', 'reason': 'not_on_site'}`, остальные причины (`no_credentials` 409, `network_error` / `bad_payload` 502) идут как `error`; `POST /api/samples/{id}/replace` — единственный писатель байтов. Ручного ввода ссылки/id НЕТ (удалён вместе с `resolve_manual`): 40-hex строки честно показываются как незаменяемые. `{id}` = sha256 пути, НЕ путь: он же адресует неиндексированное превью. ФОРМА id проверяется ДО поиска (`replace_original.sample_id_well_formed` — ровно 16 hex, которые производит `sample_id_for`), иначе 400 `invalid_sample_id`; промах мемоизируется на 300 с (1024 записи, ключ — полный id), а обход файловой системы ограничен ведром токенов (всплеск 6, пополнение 10 с, попадание возвращает токен) — иначе уникальные несуществующие id гоняли бы полный обход на каждый запрос. Логика — `services/replace_original.py` |
| `realtime.py` | 174 | 1 | `/scan-progress` SSE (с `prefix='/api'`) + `/ws/scan` WS. НЕ auth-exempt: у SSE `Depends(require_auth)`, WS проверяет сессионную куку до `accept()` и закрывает 1008. Оба наследуют bootstrap-окно, но с 2026-11-29 синтетический админ выдаётся только доказавшему установку клиенту |
| `comics/` | 849 | 13 | сабпакет: `__init__` 101/1, `crud` 301/7, `tags` 188/3, `metadata` 217/2, `common` 42/0. `tags.py:79-88` пишет comic-СТРАНИЦЫ в `files` с реальными PIL-размерами (только изображения), так что `?folder=comics` учитывает размеры; у каталога `comics`/`comic_pages` размеров НЕТ, и до `/api/gallery` он не доходит |
| `tag_aliases.py` ~~209 / 4~~ | — | **УДАЛЁН** вместе с фичей tag-aliases: `GET/POST/DELETE /api/tag-aliases`, `POST /api/tag-aliases/fetch` (импорт с Danbooru), `_ALIAS_SOURCES`, `_MAX_FETCH_PAGES`. Таблица `tag_aliases` и ORM-модель `TagAlias` остались (никогда не DROP TABLE), но в 0 строк и без писателя/читателя |
| `metrics.py` | 173 | 3 | `/metrics`, `/api/admin/metrics`, history. Также экспортирует `register_metrics_middleware` (вызывается из `app/__init__.py`) | **Path-лейбл нормализуется (2026-11-30):** весь `/thumbs/…` → одно значение, hex-сегменты 16/40 → `{id}`, числовые → `{id}`, сверх `MAX_PATH_CHILDREN = 200` → `{other}`. Без этого `/thumbs/<путь файла>` давал по серии на каждый уникальный запрос.
| `admin_vue.py` | 189 | 5 | шелл `/admin`, `/api/admin-vue/{sources,source-test}`; тест источников — POST `.../source-test/start` (под CSRF) выдаёт одноразовый привязанный к юзеру токен, а SSE-GET `.../source-test?token=` без него 403 (кросс-сайтовый GET сеть не запускает); SSE-генераторы живут в `services/source_testing_streams.py` |
| `tagfetch_comics.py` | 98 | 4 | `/api/comics/enrich-metadata`, `/api/comics/auto-fetch`, `/api/auto-fetch-gallery`, `/api/auto-fetch-all`. 4 sync-вызова `_admin_required(request)` |
| `tags.py` | 81 | 2 | `/api/tags/autocomplete` (GET) + `/api/tags` bulk. `/api/tags/resolve` удалён вместе с `services/tag_resolver.py` |
| `trash.py` | 68 | 3 | `/api/trash` (список), `/api/trash/purge`, `/api/trash/{trash_id}/restore` — корзина `.mv-trash`; логика в `services/trash.py` |
| `vault.py` | 91 | 3 | Супервайзер Cryptomator: `/api/vault/{status,unlock,lock}` |
| `__init__.py` | 4 | 0 | только маркер пакета — без роутера, ничего не ре-экспортирует |

## СОГЛАШЕНИЯ

- `{name}_router = APIRouter()`, без `tags=`. `app.include_router()` внутри `create_app()`.
- **Идиома авторизации A** — async: `user: dict = Depends(require_auth | require_admin | require_permission('x'))`.
- **Идиома авторизации B** — проверка в теле: `err = _admin_required(request); if err: return err`. Всего 10 таких вызовов
  (`tagfetch.py` 6, `tagfetch_comics.py` 4) плюс 2 `_auth_required` в `misc.py`.
- **БД**: `async with get_async_session() as session:` + `text(...)` + явный `await session.commit()`.
  Ноль `session.query()`, ноль ORM-запросов сущностей.
- Гейты прав: `require_permission` = **34** места `Depends(...)` в **9** файлах (включая сабпакет
  comics); роль god обходит на `admin.py:107-108`. `require_any_permission` охраняет catchall CM SPA
  и три библиотечных набора. `require_server_download` охраняет 8 download-эндпоинтов.
- **Три библиотечных набора — разные вопросы, не три копии одного.** `media.py:141`
  `require_library_enumerate()` = `view|tag|comics-edit|admin` (`/api/gallery`: список ВСЕХ строк);
  `media.py:153` `require_library_read()` = `view|comics|search|tag|comics-edit|admin`
  (`/api/thumbnail`, `/api/fileinfo`: ОДИН известный путь); `media.py:166`
  `require_library_original()` = тот же набор БЕЗ `search` (`/api/media`: оригинал, а не превью).
  Restricted-путь (`Comics/`, `nhentai/`) в `/api/media` дополнительно требует `comics` или
  `comics-edit`; 403 выравнивается до `{'error':'forbidden'}` через `_forbidden_to_detail`.
- **Экспорт/импорт БД — операция над доступом, поэтому только `god`.** `db_mgmt.py:62`
  `require_god` (роль ровно `'god'`, не `admin`/`moderator`); `admin` получает
  `403 {'error':'forbidden'}`. Импорт независимо от гейта отказывает файлу, который добавляет
  аккаунты, меняет множество богов или несёт сессию с чужой ролью `god` (`:336-413`), а после
  свопа возвращает живые `users`/`sessions` в файл БД (`_restore_auth_state` `:417`), так что
  привезённые хеши/секреты/сессии не становятся авторитетными никогда.
- **Токен установки обслуживает `GET /setup` и `POST /setup`.** `GET /setup?token=…` проверяет
  токен и ставит HttpOnly-cookie `setup_token` с `path=/setup`, чтобы мастер POST-ил без правок
  фронтенда; `POST` принимает cookie, поле тела, `X-Setup-Token` или `?token=`. Прямой локальный
  клиент (`setup_ops.client_is_direct_local`) проходит без токена, LAN/прокси — нет; файл
  `<DB_DIR>/setup_token` (0600) удаляется, как только первый пользователь создан.
- `spawn_task` вызывается из роутеров (16 мест вызова в 7 файлах), но почти всегда оборачивает корутину,
  импортированную из `tasks/`; локальные исключения — `_run_both` (tagfetch_comics),
  `_regen_missing_thumbnails` (db_mgmt), `_auto_unlock`/`_auto_lock` (auth), `_broadcast_loop` (realtime).
  `content_search.py:30` импортирует `spawn_task` и никогда не зовёт (мёртвый импорт).

## АНТИ-ПАТТЕРНЫ

- **Никакого per-route рендеринга ошибок.** Никогда не оборачивайте хендлеры в try/except,
  возвращающий HTML; этим владеют глобальные обработчики, и шаблонов `404.html`/`5xx.html` для
  fallback нет.
- **Никаких новых фоновых корутин в роутерах.** Фоновые циклы живут в `src/app/tasks/`; роутер
  может только `spawn_task` одну. Не разращивайте 5 локальных `_bg`-подобных циклов, перечисленных выше.
- **Не смешивать sync+async в новом роутере.** Хендлеры остаются `async def`; sync auth-хелперы
  (`_admin_required`/`_auth_required`) — legacy, и новый код должен использовать `Depends`.
- **Не добавляйте эндпоинт без auth-зависимости.** `GET /api/regenerate_thumbnails_status` был такой
  течью, теперь он за `require_admin`. И **не вешайте запись на GET**: `GET /api/auth/2fa/setup` писал
  `users.totp_secret`, а `GET /api/regenerate_thumbnails/stream` чистил `thumbnail_cache` — оба были
  достижимы кросс-сайтовой навигацией, поскольку кука сессии едет на GET. Писатель остаётся POST; если
  источник не умеет POST (`EventSource`), POST выдаёт одноразовый токен, а GET его требует.
- Бизнес-логика идёт в `services/`, не в тела роутов. Загрузка + DB-индексация живут в
  `services/download_original.py` и `tasks/content_search_dl_*.py`.
- Никогда не импортируйте здесь `get_db()`; он УСТАРЕВШИЙ (deprecated) и имеет ровно одного
  реального вызывающего (`app/auth.py:118`, внутри `_has_users_sync`).
- Никогда не монтируйте статику и не регистрируйте мидлвари из роутера. `init_plugins` был
  единственным не-роутерным вызовом фабрики и удалён в pass 2c вместе с плагинным слоем.
- **Никогда** не добавляйте галерейный параметр сортировки без `path`-тайбрейкера. Один
  `ORDER BY {name|mtime}` неуникален, поэтому пейджинг `/api/gallery` может потерять или повторить
  строку; фикс — в общей таблице сортировки (`services/media_helpers.py:431-434`), не в хендлере.
- **Никогда** не стройте фильтр, которого пейджинатор не видит. `fetched` — считаемый на сервере
  построчный флаг (`media_gallery.py:167`, `_has_non_meta_tags`); для фильтрации теперь есть
  настоящие параметры запроса `tagged` / `untagged`, применяемые как SQL WHERE до итогового
  `COUNT(DISTINCT path)` (`media_gallery.py:135-142`, `:168`), так что `total`/`pages` описывают
  ФИЛЬТРОВАННОЕ множество. Клиентский фильтр, не трогающий COUNT, — вот что заставляет пейджинатор лгать.
- **Никогда** не считайте ответ миниатюры верным по аспекту и никогда не прячьте несовпадение CSS.
  ОРИГИНАЛА ЗДЕСЬ БОЛЬШЕ НЕТ (2026-11-28, находка codex-security HIGH): `/api/thumbnail` отдаёт
  ТОЛЬКО AVIF, который произвёл сам, а когда произвести нельзя — `415 {'error':
  'thumbnail_unavailable'}`. Прежний фолбэк отдавал нетронутый файл, и `.svg`/`.html`/`.js` из
  библиотеки исполнялись в origin приложения. Механика: `media_serve.py` держит inline-allow-list
  без SVG (не-image → `application/octet-stream` + attachment + nosniff), а `_relocated_within_roots()`
  в `media.py` перепроверяет containment по `realpath` после relocation, поэтому симлинк больше не
  читает файл вне media_dir. Аспект миниатюры по-прежнему обрезан к `21/9`.
- Галерейные оболочки и `fetch_file` **закоммичены** (2026-11-29): `pages.py` держит `/mediavault/gallery`
  и `/mediavault/new`, `media.py:1016` — `/api/fetch_file`, а навигация ведёт на `/mediavault/gallery`
  (Vue). Старое «чистый чекаут без них» и «навигация на legacy» больше не верны.
