# src/app/routes/ — HTTP-слой

**23 `.py` / 6353 LOC** (`find` + `wc -l`, перемерено 2026-11-04 после удаления фичи
tag-aliases: `tag_aliases.py` 209 LOC ушёл вместе с 4 эндпоинтами, `tags.py` потерял
`/api/tags/resolve` и 36 LOC, так что до прохода было 24 файла / 6549 LOC; затем +13 LOC в
`pages.py` — оболочка `/mediavault/new`).
Один модуль = один
`APIRouter()` с именем `{name}_router`; саб-роутеры `comics/` — голые
`router = APIRouter()`, ре-инклюжены 3× в `comics/__init__.py`.
21 инстанс `APIRouter()` = 18 верхнего уровня + 3 comics саб-роутера, несущие **167**
декораторов эндпоинтов (все 167 хендлеров — `async def`; ни одного sync-эндпоинта). Было 170:
три плагинных роута в `admin.py` удалены в pass 2c, а `samples.py` вернул три; затем 5 ушло с
tag-aliases (4 в `tag_aliases.py` + `/api/tags/resolve`), и ещё один — ручной
`POST /api/samples/{id}/manual` — удалён по решению владельца (ручной ввод ссылки заменён
обзором sample-превью в поиске).
Все 18 роутеров верхнего уровня импортируются и `include_router()`ятся ВНУТРИ `create_app()` —
гард от циклических импортов. Только `realtime_router` получает `prefix='/api'`
(`app/__init__.py`); всякий другой путь абсолютен в
декораторе. Ноль `@app.exception_handler` здесь — единственные обработчики `app/__init__.py:382` и `:399`.

## ИНВЕНТАРЬ РОУТЕРОВ (замер: `wc -l`, декораторы эндпоинтов)

| Файл | LOC | Роуты | Содержимое / подводные камни |
|---|---:|---:|---|
| `admin.py` | 639 | 15 | `/api/admin/access*`, dashboard, запуск сканов (плагинные эндпоинты удалены в pass 2c). Определяет `require_permission:96`, `require_any_permission:133`, `require_server_download:187`. `/api/admin/backends/status:570` ЖИВОЙ (реальный `ApiRawBackend.is_available`, `backends/api_raw.py:40`; откат к `True`, когда у бэкенда нет метода). `/content-mgmnt:271` — ОПЕЧАТКА, мёртвый роут |
| `auth.py` | 530 | 11 | login/logout, auth_status, set_password, change_username, TOTP 2FA (5 эндпоинтов). Константы троттлинга `:30-36` (5 логин / 20 TOTP неудач, TTL 900 с, 10 recovery-кодов). Единственный файл, трогающий потребителя `get_db()` — `_has_users_sync` |
| `db_mgmt.py` | 806 | 17 | export/import_db, clear_*, regenerate_thumbnails, `regenerate_thumbnails/start` (POST: чистит кэш + выдаёт одноразовый токен), `/stream` (SSE, только с `?token=`), cancel_regen. Единственное место `_db_gate.write()` — `:127`. `GET /api/regenerate_thumbnails_status` теперь ЗА `require_admin`, утечки без auth нет |
| `media.py` | 504 | 9 | `/api/gallery:224`, browse, thumbnail:421, fileinfo, cdn, similar, `fetch_file:488` (НЕ ЗАКОММИЧЕНО, `require_admin`, а не `require_auth`), pick_folder. `/api/thumbnail` откатывается к раздаче ОРИГИНАЛА ПОЛНОГО РАЗМЕРА для изображений (`media.py:453-465`; для видео 404 на `:455`) и генерирует СИНХРОННО на холодном кэше (`media.py:440` → PIL/ffmpeg). Граница SSRF через `_safe_media_path()` ↔ `tests/test_security_fixes.py` |
| `misc.py` | 416 | 17 | `/setup`, `/settings`, `/api/settings`, theme/effects, nhentai+ehentai, credential backend (`POST /api/set_credential_backend:266` строит `KeyringStore()`), find-originals. Использует sync `_auth_required(request)` в 2 телах |
| `content_search.py` | 366 | 17 | `/api/content-mgmt/search*`, 8 download-эндпоинтов все за `Depends(require_server_download())`. Проверка vault-lock `'Cryptomator' in media_dir:350` только выбирает i18n-ключ; загрузки гейтятся отдельной проверкой истинности `os.listdir(media_dir)` |
| `tagfetch.py` | 380 | 10 | `/api/auto_*`, check_status, clear_cache, popular_tags, categories, save_file/save_all. Смешивает `Depends` с 5 sync-вызовами `_admin_required(request)` |
| `new_search.py` | 135 | 3 | `/api/new/{top-tags,tags,posts}` — поиск v2: локальный индекс тегов + «новое после самого свежего своего поста». Логика в `services/search_v2.py`, гейт `require_auth` |
| `new_feeds.py` | 121 | 3 | `/api/new/feeds` — список ЛЕНТ «Что нового» (лента = артист, т.е. тег категории `artist`). `GET` под `require_permission('search')` (право то же, что у страницы `/mediavault/new`), `POST {tag, action: add\|remove\|up\|down}` под `require_admin`, CSRF — общий мидлварь. `GET /api/new/feed/{tag}?sources=&limit=&cursor=` — сетевые посты одной ленты (то же право `search`), логика в `services/artist_feed_posts.py`; битый `cursor` — `{'error':'invalid_cursor'}` 400, остальное — `{'error': snake}`. Список лент по-прежнему без сети (`services/artist_feeds.py`) |
| `new_download.py` | 115 | 1 | `POST /api/new/download` — кнопка стены «Что нового». Тело `{source, file_url, page_url?, post_id?, post_date?, tags}` (`tags` — и массив, и пробело-разделённая строка: нормализуется в CSV), ответ `{task_id}` из `tasks.content_search_manager.start_background_task`; опрашивается СУЩЕСТВУЮЩИМ `GET /api/content-mgmt/search/task/{task_id}` — второго канала нет. Гейт `require_permission('search')`, CSRF — общий мидлварь. 400 `{'error': source_required\|file_url_required\|unknown_source\|invalid_url\|tags_too_long\|invalid_json\|invalid_data}`; `unknown_source` — id, которого нет в `services.content_search_download._SOURCE_FOLDER` (joyreactor сюда не входит: там единица — пост, а не файл) |
| `pages.py` | 379 | 21 | Роуты HTML-шеллов; `/content-mgmt/{path:path}` отдаёт SPA только для путей из whitelisted, иначе 404. 18 из 23 декораторов — `Depends(require_permission(...))`; 23 декоратора дают 21 УНИКАЛЬНЫЙ путь, потому что `/mediavault`, `/mediavault/`, `/mediavault/search` и `/mediavault/new` зарегистрированы ДВАЖДЫ (блоки `:191-232` и `:235-276`, тела идентичны, побеждает первый — предсуществующая дупликация, не этот проход). `GET /mediavault/new` — оболочка поиска v2, то же право `search` и та же `mediavault.html`, что у `/mediavault/search`. `GET /mediavault/gallery` — ЕДИНСТВЕННЫЙ адрес галереи (Vue-SPA, `require_permission('view')`); алиасы `gallery-vue`/`gallery-v2` УДАЛЕНЫ, а не перенаправлены. **Три template-only страницы УДАЛЕНЫ 2026-11-15** (владелец: «популярные теги УДАЛЯЕМ, шаблона УДАЛЯЕМ -> портируем на ts vue»): `/popular-tags` (единственный роут в дереве БЕЗ auth-зависимости — отдавал теги библиотеки анонимам, и ни один шаблон/SPA/шелл на него не ссылался), `/content-mgmt/tags-auto` и `/content-mgmt/tags-manual` (легаси-tagfetch, полностью покрыты порталом SPA `/content-mgmt/tagfetch`). Все три — 404, не редирект, по тому же правилу, что снятые галерейные алиасы |
| `dedup.py` | 249 | 5 | deduplicate, rehash(+progress), find/remove-duplicates |
| `samples.py` | 365 | 3 | Превью `sample_<hash>(N)` → оригинал с сайта. `GET /api/samples` — только локальный обход ФС + чтение БД, БЕЗ сети; отдаёт ВСЕ найденные превью с `state` (`ready` / `unindexed` / `unresolvable` для 40-hex SHA-1) и счётчики `unindexed` / `unresolvable` / `missing`; `GET /api/samples/{id}/original` — один удалённый lookup по `tags=md5:<hash>`, при промахе `{'error': 'original_not_found', 'reason': 'not_on_site'}`, остальные причины (`no_credentials` 409, `network_error` / `bad_payload` 502) идут как `error`; `POST /api/samples/{id}/replace` — единственный писатель байтов. Ручного ввода ссылки/id НЕТ (удалён вместе с `resolve_manual`): 40-hex строки честно показываются как незаменяемые. `{id}` = sha256 пути, НЕ путь: он же адресует неиндексированное превью (walk на промахе БД). Логика — `services/replace_original.py` |
| `realtime.py` | 224 | 2 | `/scan-progress` SSE (с `prefix='/api'`) + `/ws/scan` WS. НЕ auth-exempt: у SSE `Depends(require_auth):150`, WS проверяет сессионную куку до `accept()` и закрывает 1008 (`:196-201`). Оба всё ещё наследуют окно открытого доступа при нуле пользователей |
| `comics/` | 888 | 16 | сабпакет: `__init__` 153/2, `crud` 319/8, `tags` 220/4, `metadata` 148/2, `common` 48/0. `tags.py:79-88` пишет comic-СТРАНИЦЫ в `files` с реальными PIL-размерами (только изображения), так что `?folder=comics` учитывает размеры; у каталога `comics`/`comic_pages` размеров НЕТ, и до `/api/gallery` он не доходит |
| `tag_aliases.py` ~~209 / 4~~ | — | **УДАЛЁН** вместе с фичей tag-aliases: `GET/POST/DELETE /api/tag-aliases`, `POST /api/tag-aliases/fetch` (импорт с Danbooru), `_ALIAS_SOURCES`, `_MAX_FETCH_PAGES`. Таблица `tag_aliases` и ORM-модель `TagAlias` остались (никогда не DROP TABLE), но в 0 строк и без писателя/читателя |
| `metrics.py` | 171 | 3 | `/metrics`, `/api/admin/metrics`, history. Также экспортирует `register_metrics_middleware` (вызывается из `app/__init__.py:300-301`) |
| `admin_vue.py` | 189 | 5 | шелл `/admin`, `/api/admin-vue/{sources,source-test}`; тест источников — POST `.../source-test/start` (под CSRF) выдаёт одноразовый привязанный к юзеру токен, а SSE-GET `.../source-test?token=` без него 403 (кросс-сайтовый GET сеть не запускает); SSE-генераторы живут в `services/source_testing_streams.py` |
| `tagfetch_comics.py` | 120 | 5 | `/api/comics/auto-tagfetch`, enrich-metadata, auto-fetch, auto-fetch-gallery, auto-fetch-all. 5 sync-вызовов `_admin_required(request)` |
| `tags.py` | 108 | 3 | `/api/tags`, bulk, autocomplete. `/api/tags/resolve` удалён вместе с `services/tag_resolver.py` |
| `vault.py` | 73 | 3 | Супервайзер Cryptomator: `/api/vault/{status,unlock,lock}` |
| `__init__.py` | 4 | 0 | только маркер пакета — без роутера, ничего не ре-экспортирует |

## СОГЛАШЕНИЯ

- `{name}_router = APIRouter()`, без `tags=`. `app.include_router()` внутри `create_app()`.
- **Идиома авторизации A** — async: `user: dict = Depends(require_auth | require_admin | require_permission('x'))`.
- **Идиома авторизации B** — проверка в теле: `err = _admin_required(request); if err: return err`. Всего 10 мест
  (`tagfetch.py` 5, `tagfetch_comics.py` 5) плюс 2 `_auth_required` в `misc.py`.
- **БД**: `async with get_async_session() as session:` + `text(...)` + явный `await session.commit()`.
  Ноль `session.query()`, ноль ORM-запросов сущностей.
- Гейты прав: `require_permission` = 27 мест `Depends(...)` в 6 файлах (включая сабпакет comics);
  роль god обходит на `admin.py:107-108`. `require_any_permission` охраняет catchall CM SPA.
  `require_server_download` охраняет 8 download-эндпоинтов.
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
  реального вызывающего (`app/auth.py:52`, внутри `_has_users_sync`).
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
- Две галерейные оболочки `pages.py` и `media.py:488` НЕ ЗАКОММИЧЕНЫ: чистый чекаут имеет 21
  эндпоинт `pages.py`, без `fetch_file` и без обеих оболочек. Навигация всё ещё ссылается только
  на legacy-галерею.
