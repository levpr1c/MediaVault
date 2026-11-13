# src/app/tasks — фоновая работа

## ОБЗОР

**18** `.py` в git, **2621 LOC по `wc -l`**, 0 подкаталогов (`git ls-files`; перемерено 2026-11-04 после
pass 2c). Ранняя ревизия этого файла заявляла 2888 с суммой `wc -l` 2876, ревизия 2026-10-16 — 19 файлов
/ 3008; 19-м был `content_search_dl_plugin.py`, удалённый в pass 2c. Вход всегда `state.spawn_task(name, coro)` (`state.py:82`), он держит
сильную ссылку в `_bg_tasks` (`state.py:79`) против GC. Запускатели живут в роутерах, не здесь: `__init__.py:186` (метрики),
`routes/admin.py:441`/`:461` и `routes/db_mgmt.py:476`/`:522` (сканы), 5 задач tagfetch на
`routes/tagfetch_comics.py:42`/`:59`/`:76`/`:95`/`:119`, `routes/misc.py:355` и один in-tree вызывающий
`content_search_manager.py:51`.

## ГДЕ ИСКАТЬ

| Файл | LOC | Роль |
|------|-----|------|
| `scan.py` | 86 | Фасад. Ре-экспортирует `scan_{helpers,markers,quick,full}` И владеет авторитетными синглтонами `_scan_lock` (`:27`), `_scan_in_progress` (`:28`), `_scan_progress_lock` (`:30`), `_scan_progress` (`:31-38`) |
| `scan_full.py` | 237 | Полный перескан: собрать → diff → phash-move → удалить → обновить → вставить. Гард размонтирования `:105-107`. Без миниатюр |
| `scan_quick.py` | 187 | Сверка с сохранённым счётчиком файлов. Ранний возврат, когда счётчик не изменился (`:73-77`); гард размонтирования `:149-152` |
| `scan_helpers.py` / `scan_markers.py` | 96 / 133 | Обход ФС + сайдкар-таблицы `auto_scan`/`scan_results` |
| `content_search*.py` | 34 / 83 / 212 / 195 / 51 / 24 / 47 (`content_search` / `dl_file` / `dl_manga` / `dl_joyreactor` / `manager` / `helpers` / `jr`; 7 файлов, восьмой — `dl_plugin` — удалён) | Фасад над ТРЕМЯ загрузчиками `content_search_dl_*` (`content_search_dl_plugin.py` удалён в pass 2c — он умел качать только через scraper плагина), `content_search_manager`, хелперы, адаптер JoyReactor. Двое из трёх веером через `asyncio.gather(..., return_exceptions=True)` (manga `:108`, joyreactor `:143`), всего одна задача (task) и один `httpx.AsyncClient` на страницу/ассет. Sync `start_background_task` (`:16`) возвращает id `secrets.token_hex(8)` |
| `tagfetch_gallery.py` / `tagfetch_comics.py` / `tagfetch_comics_enrich.py` | 253 / 351 / 291 | Задачи MD5→тег для галереи / комиксов / обогащения комиксов |
| `new_feed_download.py` | 66 | Кнопка «Что нового»: `bg_download_wall_post` — тонкая обёртка над `services.download_post.download_post_original` (вход `source/file_url/tags/post_id/post_date/page_url`), ставится через `start_background_task('wall', …)`, то есть прогресс идёт по СУЩЕСТВУЮЩЕМУ `GET /api/content-mgmt/search/task/{id}`. Падение загрузки → `ValueError`, поэтому задача честно `failed` с причиной в `message`. Пишет `source_site`+`post_id`, чем и переключает `already_local` у `services.artist_feed_posts` |
| `metrics_snapshot.py` / `find_originals.py` | 177 / 95 | метрики: бесконечный `while True`, пишущий `metrics_history` (живая таблица БЕЗ ORM-модели), `stop()` (`:175-177`) — намеренный no-op. find_originals: разрешает `sample_XXX` по MD5, троттлинг 1 с на итерацию (`:56-57`), проверка отмены (`:58-60`) |

## ПИСАЛЬЩИКИ `width`/`height` — ПОЧЕМУ БЕЗРАЗМЕРНОСТЬ НОРМАЛЬНА

Эти четыре модуля — ЕДИНСТВЕННЫЕ писатели `files.width`/`height`. У `scan_full.py` два пути (UPDATE `:177`, INSERT
`:212`); остальные три только INSERT. Каждый гард буквально `... if ftype == 'image' else (0, 0)` — `scan_full.py:174` и
`:201`, `scan_quick.py:129`, `tagfetch_gallery.py:161`, `tagfetch_comics.py:171` — всё PIL, никогда `Popen` или `subprocess`. Этот
гард и есть причина, по которой каждая видеострока и строка с отказом PIL сохраняет `width=0, height=0`: безразмерность — НОРМАЛЬНЫЙ исход, никогда не ошибка, и
`aspect-ratio: 0/0` — невалидный CSS, поэтому потребители ветвят на `0`. `compute_dhash` гардится так же
(`scan_full.py:175`) и клэмпит `Image.MAX_IMAGE_PIXELS` на `100_000_000`, восстанавливая прежнее значение в `finally`
(`services/media_helpers.py:212`, `:227`).

## ТРИ ОСТАВШИХСЯ TODO `db_index` — ЧТО РЕАЛЬНО РАСХОДИТСЯ

Крупнейшая настоящая незавершённая работа в этом репо. Три одинаковых маркера `# TODO(db_index): unify with
services/db_index.index_downloaded_file (different column schema — out of P2 scope)`: `scan_full.py:225`,
`scan_quick.py:142`, `tagfetch_gallery.py:190`. Маркер в `services/download_original.py` закрыт: этот путь теперь пишет строку через
`services.download_post.index_download` → `index_downloaded_file`, поэтому у оригинала
появились `source_site`, реальные `width`/`height` и `phash`, которых у него не было. Цель
`index_downloaded_file` (`services/db_index.py:63`) — INSERT на 12 колонок (`:130`) плюс UPDATE со слиянием тегов (`:112`), который
`COALESCE`-ом до-заполняет `source_site` (`:120`) и НИКОГДА не коммитит. Оставшиеся расходятся тремя путями: НАБОР КОЛОНОК — сканы INSERTят 14
колонок (12 + `content_rating` + `content_class`), задачи tagfetch INSERTят только 9, значит строка comic-СТРАНИЦЫ, вставленная tagfetch,
берёт дефолт `folder_type='gallery'` (`alembic/versions/61d7cb7f61ee:65`); РАЗРЕШЕНИЕ САЙТА — `db_index` канонизирует через
`canonical_source_site()`, сканы используют `infer_site_from_path`; ФОРМА UPDATE — обновляет только `scan_full.py:177`, заменяя целиком
`size/mtime/width/height/tags/phash` без слияния тегов или до-заполнения site/rating, `scan_quick.py:160` обновляет только
`path`.

## ИЗВЕСТНЫЕ ДЕФЕКТЫ (реальные, не задокументированы — не «чините» попутно)

- **Расщепление прогресса, и прогресс едет по ОПРАШИВАЕМУ dict, а не по push-каналу.** Задача мутирует module-level dict под
  локом; единственный поллер (`routes/realtime.py:40`, запуск на `:81`) каждые 0.5 с диффит снапшот в per-client
  `asyncio.Queue(maxsize=50)`, с 15-секундным SSE-сердцебиением (`:135`). Но `state.py:18-29` определяет ВТОРУЮ тройку `scan_lock` /
  `scan_in_progress` / `scan_progress_lock` / `scan_progress`. Сканы пишут `tasks/scan.py._scan_progress`; задачи tagfetch
  пишут `state.scan_progress` (`tagfetch_gallery.py:53`, `tagfetch_comics.py:62` и `:209`, `tagfetch_comics_enrich.py:28`).
  ОБА читателя — поллер (`routes/realtime.py:48`) и `GET /api/admin/scan-progress` (`routes/admin.py:476`) — читают ТОЛЬКО
  `tasks/scan.py._scan_progress`, значит tagfetch-прогресс никогда не бродкастится, а у `state.scan_progress` НЕТ читателя в `src/`.
- **`scan_markers.py` бросает `NameError` вместо логирования.** На `:10` импортирует только `log_debug, log_debug_green, log_debug_red,
  log_warning`, но зовёт `log_error(...)` на `:21, :32, :45, :70, :106`, значит каждый `except`-блок там умирает раньше.
- **Прогресс загрузок нулевой, а параллельность скана — advisory.** `content_search_manager.py:27` инициализирует
  `progress`/`total`/`errors` в 0, ни один загрузчик их не пишет, `routes/content_search.py:325` рапортует эти нули обратно. Оба
  скана проверяют `_scan_lock.locked()` неблокирующе (`scan_quick.py:43`, `scan_full.py:42`) перед await, значит два
  почти одновременных вызова оба проходят и второй встаёт в очередь вместо раннего возврата; 5 запускателей в
  `routes/tagfetch_comics.py` (`_scan_lock` на `:39`, `:56`, `:73`, `:92`, `:111`) читают `_scan_in_progress`, но устанавливают
  его только `scan_quick.py:47` / `scan_full.py:46`. Единственное, что что-то ограничивает, — `services/tagfetch_scan.py:153`, с `Semaphore(4)`.

## ОБРЫВ СВЯЗИ НЕ ОПЦИОНАЛЕН И НЕ КОСМЕТИКА

Traceback teardown при оборванных запросах, описанный в корневой базе знаний, НЕ потеря данных, и единственный in-tree гард —
`get_async_session` (`database.py:165-179`): ре-райз отмены, подавляется только этот узкий `OperationalError` и
только на пути раскрутки (`:177`). Девять тест-файлов прикалывают контракт, значит cleanup, глотающий его, — регрессия, а не стилевая
поправка. `tests/test_tagfetch_disconnect_midstream.py:107` отменяет `auto_scan_generator` посреди потока и утверждает отсутствие терминального кадра `done`, НУЛЬ
`OperationalError`/`Traceback`/`no active connection` на ERROR в caplog, счётчик читателей `_DBGate` обратно на базу
и опорожнение каждого in-flight lookup; `test_tagfetch_disconnect_cancel.py:88` и
`test_tagfetch_disconnect_db_session.py:19` прикалывают ре-райз и узкое подавление; `test_source_stream_disconnect.py:63`
и `test_regen_stream_disconnect.py:52` прогоняют `inspect.getsource()` по генератору, доказывая явный
конверт `except asyncio.CancelledError: raise`. Директорию трогают только три файла `test_tagfetch_disconnect_*`.

## СОГЛАШЕНИЯ

- `spawn_task(name, coro)` — единственный легальный вход. Он логирует исключения и игнорирует `CancelledError` за вас. Фасады остаются тонкими:
  `scan.py` и `content_search.py` только ре-экспортируют, значит новая логика скана идёт в `scan_helpers.py` / `scan_markers.py` /
  новый модуль `scan_*`.
- Гард размонтирования `scan_quick.py` стоит до любого удаления протухших записей: пустой `media_dir` — это незамонтированный vault, а не
  «удалить всё».
- Тела задач ре-райзят `CancelledError` ДО широкого `except Exception`; проглотить его — значит сломать и отмену при выключении
  `_bg_tasks`, и контракт обрыва. Модули задач владеют собственным `await session.commit()`.

## АНТИ-ПАТТЕРНЫ

- Никогда не удаляйте и не ослабляйте гарды размонтирования в `scan_quick.py:149-152` или `scan_full.py:105-107`, и никогда не роняйте
  ссылку `_bg_tasks`, держа `Task` самостоятельно и отпуская запись множества.
- Никогда не превращайте `metrics_snapshot_loop` в one-shot: он спит дольками ≤5 с и перечитывает интервал на каждой дольке, значит
  правки `settings_ops` применяются сразу. Никогда не пере-разбивайте фасады и никогда не направляйте потребителя на `state.scan_progress`,
  не починив обоих читателей выше.
- Никогда не закрывайте один маркер `TODO(db_index)` изолированно. Унификация означает, что ВСЕ ТРИ приземляются вместе, потому что набор
  колонок, разрешение сайта и форма UPDATE все расходятся; частичное слияние тихо теряет `content_rating`/`content_class` на
  загрузке или штампует `folder_type='gallery'` на comic-странице.
- Никогда не пишите выведенный аспект, обрезку или сентинель-размер в задаче: `files` хранит сырые `width`/`height`, а `0` —
  честное «неизвестно» (про обрезку `21/9` см. `src/app/services/AGENTS.md`). И никогда не глотайте обрыв клиента: `except Exception`
  вокруг цикла SSE-кадров, возвращающий кадр `{'error': ...}` вместо ре-райза, превращает abort в фальшивую ошибку и течёт читателем `_DBGate`.
