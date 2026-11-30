# src/app/services — слой бизнес-логики

## ОБЗОР

44 `.py`, **15355 LOC** (`git ls-files` + `wc -l`; перемерено 2026-11-29). Прошлый замер
(2026-11-04) — 30/6953; рост почти весь — SFW/классификация (`sfw_classify`, `content_kind`,
`rating_model`, `model_tagger`, `iqdb`, `iqdb_replace`, `trash`) и security-сервисы
(`setup_ops`, `totp_replay`). Нет декораторов роутов,
нет шаблонов, нет импортов ORM-моделей (весь доступ к БД — сырой `sqlalchemy.text()`). Вызывается
из `routes/` И `tasks/`; пять модулей намеренно импортируются обоими: `media_helpers`, `tagfetch_helpers`, `metrics`,
`content_search_download`, `content_search_gallery`. Синхронные PIL/ffmpeg-хелперы остаются синхронными;
вызывающий делает `asyncio.to_thread`.

`tag_resolver.py` (324, `TagAliasResolver` — чтение `~/.config/MediaVault/tag_aliases.json` и удалённых
E621/Danbooru/DeepGHS) **УДАЛЁН**: файл конфига никто никогда не создавал, единственным потребителем был
`/api/tags/resolve`, который не звал ни один UI, а ни один search/filter/tagfetch путь алиасы не читал.

## ГДЕ ИСКАТЬ

| Файл | LOC | Роль |
|------|-----|------|
| `media_helpers.py` | 658 | Узел. Владеет `compute_dhash`, `compute_md5`, `get_image_dimensions` (`:389`, возвращает `(0, 0)` только при отказе PIL; видео идут через ffprobe), `get_file_type`, `get_aspect_ratio_tag`, `video_has_audio`, `file_info`, `pick_folder` и контрактом пейджинга/сортировки галереи (`:593-604`). 18 импортёров. Держит 600-секундную негативную мемоизацию неудачных обходов при релокации (`:54`, `:57-70`) — не ходите по `media_dir` без неё |
| `booru_client.py` | 368 | Клиенты Realbooru / Gelbooru / E621 с токен-вёдровым rate limiter. НЕ rule34/danbooru — те живут в `api_raw.py`. `get_tag_aliases()` (E621 `/tag_aliases.json`) удалён вместе с фичей алиасов: вызывающих было ноль |
| `content_search_search.py` / `content_search_gallery.py` / `content_search_download.py` | 426 / 279 / 200 | Диспетчер мульти-сайтного поиска (rule34/danbooru/nhentai/ehentai + booru; плагинная ветка удалена в pass 2c, `fetch_plugin_gallery` остался отказником) · геттеры галерей/медиа по источникам · загрузка одиночного файла + nhentai-манги, затем DB-индексация через `db_index`. Кеши префетча JoyReactor (`_jr_prefetch_cache`/`_jr_prefetch_cache_ts`) — это `TTLCache` на 64 записи и 300 с с подметанием при записи, а галерея с сериализованным JSON больше 256 КиБ не кладётся вовсе: ключ выбирает клиент, поэтому без границ словарь рос бы вечно |
| `source_testing.py` / `source_testing_streams.py` | 290 / 246 | Админский source ping-test: степперы + таблица стратегий и их SSE-генераторы |
| ~~`tag_resolver.py`~~ | — | **УДАЛЁН**: резолвер алиасов поверх несуществующего `~/.config/MediaVault/tag_aliases.json` и удалённых API. Таблица `tag_aliases` осталась (0 строк, ни писателя, ни читателя) |
| `vault_manager.py` | 305 | Супервайзер Cryptomator: lock/unlock, auto-lock по простою, teardown через `fusermount` |
| `thumbnail.py` | 633 | `_make_thumbnail_bytes` (`:244`) — единственный производитель AVIF-байтов; применяет `21/9` AR-обрезку через `_prepare_image_thumb` на `:34-58` и перекодирует в 600px вместо 360px. **Две границы (codex-security MEDIUM, 2026-11-29):** `_THUMB_MAX_SOURCE_PIXELS = 150 MP` проверяется из ЗАГОЛОВКА до `load()` (`:96-104`), а `_THUMB_GENERATION_CONCURRENCY = 3` ограничивает одновременные генерации через `_GEN_SEM` (`:61`). Видеоветка сначала проверяет `shutil.which('ffmpeg')`, убирает temp в `finally`, а неудачу кэширует на 300 с по path+mtime ТОЛЬКО если путь удалось `stat`-нуть (отсутствующий путь не кэшируется — это и поймал `test_ffmpeg_dash_separator`) |
| `setup_ops.py` | 407 | Первый запуск: токен установки (24 байта → `<DB_DIR>/setup_token`, 0600, одна строка лога `setup_token=`) · `client_is_direct_local` (loopback + без прокси-заголовков + loopback `Host`) · `create_first_god` с 3 попытками по 20 с и атомарным `INSERT … WHERE NOT EXISTS` |
| `totp_replay.py` | 71 | `CLAIM_TOTP_STEP_SQL` + `matched_step`: шаг TOTP занимается атомарно, поэтому код подтверждения регистрации нельзя повторить на входе |
| `tagfetch_scan.py` | 360 | SSE-генератор `/api/auto_scan`. Владеет единственным в services `Semaphore` (`:153`) и единственным голым `asyncio.create_task` (`:160`) |
| `artist_feeds.py` | 459 | Ленты «Что нового»: лента = АРТИСТ = тег категории `artist` (`tag_category_members`), поэтому лент не надо создавать/бэкфиллить. Ручные строки `artist_feeds` (миграция `f1a7c3d90e42`) идут первыми по `position`, затем артисты по количеству локальных файлов; «5 самых частых» НЕ пишутся в БД — это голова вычисляемого блока (`DEFAULT_TOP_FEEDS`, ответ называет её `default_count`). Граница новизны = `MAX(files.post_date)` + `local_count` + `dated_count` за ОДИН проход по `files`: рекурсивный CSV-split в форме `media_helpers._TAG_SURVIVES_SQL`, ограниченный подзапросом (`category='artist'` ∪ `artist_feeds`). Дата не подставляется: нет датированного файла → `boundary.source='none'` |
| `artist_feed_posts.py` | 1143 | СЕТЕВАЯ половина ленты (`GET /api/new/feed/{tag}`): одна страница постов, слитая по источникам и отсортированная по `post_date` DESC. Шесть сайтов через ТРИ существующих клиента (`backends.search_tags` для danbooru/rule34, `services.booru_client` в `asyncio.to_thread` для e621/gelbooru/realbooru, `backends.yandere` async) — шестого HTTP-клиента нет. `danbooru`/`e621`/`yandere` получают серверный `date:>=YYYY-MM-DD`; `rule34`/`gelbooru`/`realbooru` листаются новыми-вперёд и ОСТАНАВЛИВАЮТСЯ локально на первом dated-посте ≤ границы (пост без даты остаётся, `date_known:false`, и сигналом остановки не служит — счётчик в `per_source.undated`). `next_cursor` — urlsafe-base64 `{sources:{site:{page,offset}}, requested, boundary, last}`: продолжение с того места, где остановился каждый источник, а не page 1 всех. `already_local` = пара `(post_id, source_site)` либо md5 из `file_url` против первых 32 hex `files.name`; такой пост НЕ исчезает из списка. Кэш — `state.api_cache` (5 мин), ключ `(tag, sources, limit, cursor)`. Таймаут на источник, падение — `{ok:false, reason}` при живых остальных |
| `search_v2.py` | 1014 | Поиск v2: локальный индекс тегов + `/api/new/posts` (сеть, `backends`). Watermark выводится из библиотеки (`recent_local_files`/`summarize_watermark`), `period` — только fallback; здесь же `MAX_TAG_LENGTH`, `paginate`, AI-раскладка по источникам |
| `media_gallery.py` | 352 | `query_gallery` (`:25`) серверная пагинация. 8-колоночный SELECT из `files` на `:149` (paged) / `:155` (fetch-all), маппинг строк `:167` (добавляет `fetched`), `total` `:168`, `pages` `:169`. `per_page` лимится 200 (`media_helpers.py:593`, применён `:73`) |
| `metrics.py` / `tagfetch_save.py` / `tagfetch_ops.py` / `tagfetch_helpers.py` | 230 / 288 / 409 / 130 | Prometheus Counter/Gauge/Histogram на `prometheus_client.REGISTRY` + `collect_snapshot` / `render_prometheus` · сохранение tagfetch / операции категорий+БД / чистые хелперы. Разбивка `tagfetch_*` завершена — не сливайте обратно | **Кардинальность ограничена (2026-11-30):** метки из запроса нормализуются (`SOURCE_TOKENS`, `normalize_search_sources`, неизвестное → `other`, потолок `MAX_SOURCE_CHILDREN = 11`); сырой `?sites=` в метку не попадает никогда — `prometheus_client` не забывает детей, а воркер один.
| `workers.py` | 104 | Ленивый `ProcessPoolExecutor` (`:20`) для CPU-bound работы. ОБРЕЗКИ здесь больше нет: `_generate_thumbnail_sync` (`:41`) зовёт `thumbnail._prepare_image_thumb`; `rehash_file_async` (`:100`) — dHash |
| `content_classifier.py` / `media_serve.py` | 165 / 283 | `content_class` из эвристик сайта + рейтинга + тегов; строки-лейблы — UI-контракт · `SafeFileResponse` (`:117`), `SafeStreamingResponse` (`:130`), `serve_media_file` (`:143`) с HTTP Range. **Inline-allow-list БЕЗ SVG** (не-image → `application/octet-stream` + attachment + nosniff), `library_cache_control` (`:84`) отдаёт `private` для библиотечных байтов и `no-store` для vault. Граница безопасности, парная к `tests/test_security_fixes.py` |
| `db_index.py` / `media_fetch.py` | 285 / 198 | Канонический индексатор загрузок `index_downloaded_file` (`:63`), 6 мест вызова · `fetch_file_tags` (`:33`), MD5→теги для r34 + danbooru за `GET /api/fetch_file`, использует копии `find_file_in_db` / `_get_tag_categories` из `media_helpers` |
| `download_post.py` | 489 | **ОДИН путь загрузки оригинала.** `download_post_original` (URL + метаданные → скачать/переиспользовать файл → личность поста → запись → ответ), `fetch_original` (единственная потоковая HTTP-загрузка тела: UA, Referer по сайту, pinning-транспорт; тело ограничено `config.MAX_DOWNLOAD_BYTES` = 1 ГиБ — число НЕ с потолка: самый большой файл библиотеки 504 969 031 Б, прежние 64 МиБ отвергли бы две реальные строки; объявленный `Content-Length` выше предела отвергается ДО открытия файла, поток считается, частичный `.mvdl-*.part` удаляется на ЛЮБОМ выходе и переименовывается `os.replace` только после закрытия ответа; `is_complete_download` = обычный файл ненулевого размера, поэтому нулевой огрызок перекачивается, а не индексируется), `index_download` (единственная запись `files` для файла на диске: `find_file_in_db` → `index_downloaded_file` → commit), `source_folder` (единственная карта `r34/dan/rule34/danbooru/eh/ehentai/…` → `Downloads/<Folder>`), `require_storage`, `is_downloadable_source`, `default_filename`. Его зовут `tasks/content_search_dl_file`, `services/download_original` и `tasks/new_feed_download`; мульти-файловые JoyReactor/nhentai берут `fetch_original` + `index_download` по отдельности (параллельная загрузка, последовательная запись) — это единственное намеренное различие |
| `download_original.py` / `settings_ops.py` / `cache.py` | 193 / 270 / 134 | SSRF-гард `_validate_download_url` (`:73`; его импортируют `replace_original` и транспорты hentaichan/yandere) — только ПРЕДПРОВЕРКА: булев ответ не может связать следующее соединение, поэтому реальная загрузка идёт через `config.PinnedAsyncTransport` (резолв один раз, проверка каждого ответа, соединение с проверенным IP). `_url_may_be_proxied` (`:90`) отказывает URL, чьё имя должен резолвить http(s)-прокси, если хоста нет в `TRUSTED_PROXY_HOSTS`. Плюс тонкая обёртка sample→оригинал над `download_post.download_post_original`: имя файла = md5, `before_index` уводит `sample_<md5>%` в корзину, `stamp_resolver` = `resolve_post_stamp`. Индексация больше НЕ своя — `source_site`/`width`/`height` теперь пишутся как у всех · единственный вход мутации настроек `apply_settings_update` (`:85`) · `TTLCache` (`:30`), `tag_read_cache` (`:122`), `invalidate_tag_read_caches` (`:125`) |
| `backup.py` / `content_search_manga.py` / `content_search_joyreactor.py` / `tag_extractor.py` | 93 / 50 / 51 / 49 | Бэкап `VACUUM INTO` БД + настроек · хелперы NHentai manga · адаптер JoyReactor · извлечение тегов (покрытие 100%) | **`MANGA_PAGE_CONCURRENCY = 6`** и `download_pages()` (пул + один общий `httpx.AsyncClient` на галерею): страницы качаются по шесть, а не все сразу, `MAX_MANGA_PAGES` ограничивает РАБОТУ, семафор — параллельность.
| `replace_original.py` | 723 | Превью `sample_<hash>(N)` → оригинал с сайта. `parse_sample_name` берёт 32 hex и СНИМАЕТ браузерный суффикс `(1)`; `sample_name_hash` → `(token, replaceable)` для классификации (40-hex SHA-1 — не заменяемый); `sample_id_for` — sha256 пути (`files` без колонки `id`); `find_samples` обходит корни и находит ВСЕ `sample_*` (и 40-hex тоже), `.mv-trash` и dot-каталоги пропускает; `lookup_original` → `LookupResult(original, reason, attempts)` с `no_credentials` / `network_error` (после 3 попыток с backoff 0.5/1 с; retry только на transport/5xx/429, blank-200 НЕ ретраится) / `not_on_site` / `bad_payload`, никогда не raise; `replace_with_original` (SSRF-гард, кап 64 MiB, проверка temp-файла, превью в корзину, `os.replace`, пере-скан строки); `_verify_download` проверяет ОБЪЯВЛЕННЫЙ размер из заголовка до `load()` и декодирует внутри `thumbnail._bomb_guard` (бюджет тот же, 150 МП), отказ — форма `not_an_image`, temp файл удаляется. Ручного `resolve_manual`/`lookup_by_post_id` больше нет — владелец заменил ручной ввод обзором sample-превью в поиске |
| `content_kind.py` / `sfw_classify.py` / `rating_model.py` / `model_tagger.py` | 563 / 489 / 762 / 160 | Четыре модельные роли владельца: `art|real` в `files.content_kind` (НЕ в `content_class`) · SFW-рейтинг: сначала реестр `nsfw_tags`, затем rating-голова WD · `anime_rating` + NudeNet 320n как принудительный `r18` при `NUDENET_FORCE = 0.80` · теги модели в ОТДЕЛЬНУЮ `file_model_tags`, никогда в `files.tags` |
| `iqdb.py` / `iqdb_replace.py` / `trash.py` | 602 / 646 / 445 | Обратный поиск по картинке через HTML IQDB (JSON API нет) · найденный пост → замена sample оригиналом, но через существующие клиенты и ОДИН `download_post` · корзина `<media_dir>/.mv-trash/` — единственный модуль, убирающий файл из библиотеки (`os.replace` в пределах ФС, никакого `os.remove`) |

## СОГЛАШЕНИЯ

- **Реестр NSFW-тегов (`nsfw_tags.py`, 180) — ОДИН набор и ОДИН вердикт.** `EXPLICIT_TAGS`
  (66 токенов, `REGISTRY_VERSION = 3`) решает `explicit`, отсутствие совпадения — `None`, и всё.
  **`SUGGESTIVE_TAGS`
  удалён 2026-11-16 по решению владельца**, и вместе с ним ушёл вердикт `questionable`: замер по
  атрибуции на живой библиотеке показал, что этот набор закрывал плашкой 462 строки за `ass` (187),
  `thighs` (159), `sweat` (124) и `cleavage` (101) — то есть за телосложение, пот и одежду, а не за
  содержание. Правило теперь: **плашку ставит порно, а не одежда.** `questionable` по-прежнему
  существует как ярлык — его выдаёт голова рейтинга WD на строках `content_kind='real'`, и это не
  этот модуль. Расширять: одно слово в `EXPLICIT_TAGS`, `REGISTRY_VERSION` +1. **Никогда** не
  добавлять размерные теги (`large_breasts` 313 живых строк, `huge_breasts` 483, `curvy`,
  `thick_thighs`) — их ставят ОДЕТЫМ, и они закрыли бы пол-библиотеки. Обнажённость боор пишет
  вариантами (`nude_female`, `breasts_out`, `nipples`, `completely_nude`) — дописывать надо их.
  Вычтены по решению владельца: `dildo`, `ahegao`, `bondage`, `yuri` (`yaoi` остался).
- **NudeNet форсирует `r18` только при `NUDENET_FORCE = 0.80`** (`rating_model.py`). Порог поднят
  с 0.20 владельцем 2026-11-16 по замеру на 30 живых файлах: из 7 принуждений пять были ложными
  (0.22–0.47 при вердикте классификатора «мягко»). `REGION_DETECT = 0.20` — ДРУГОЕ число: это
  собственный пол библиотеки, ниже него детекций нет вовсе.

- Канонический владелец хелперов — `media_helpers.py`. Импортируйте, не копируйте.
- `db_index.index_downloaded_file` НИКОГДА не коммитит (сессией владеет вызывающий), никогда не пишет
  `content_rating`/`content_class` (неизвестны в момент загрузки) и до-заполняет `source_site` через
  `COALESCE`, чтобы не затирать. Не «чините» это. Байты миниатюр текут только через
  `thumbnail._make_thumbnail_bytes`, а process-pool fanout — работа `workers.py`; оба несущие, и
  AR-обрезка теперь живёт в ОДНОМ месте (`thumbnail.py:34-58`, которое
  зовёт `workers._generate_thumbnail_sync`), значит второй копии, которую нужно держать в синхроне, нет.
- `services.metrics` импортируется лениво ВНУТРИ тел функций на 15 местах вызова; только
  `routes/metrics.py:25` импортирует его на уровне модуля. Новые места вызова держите ленивыми.
- `settings_ops.apply_settings_update` — единственный путь мутации. Не-админские пейлоады фильтруются
  до `_USER_EDITABLE_SETTINGS_KEYS` (`:22`); он клэмпит `metrics_snapshot_interval_sec >= 30`,
  `metrics_retention_days >= 1` и насильно ставит `deployment` в `'personal'`, когда оно не `'personal'`/`'public'`.
- **Обновление на месте, никогда пере-байндинг.** `settings_ops.py:127-128` делает `_state.settings.clear()` +
  `.update(load_settings())`; `api_cache`/`md5_cache` чистятся так же. Многие модули держат
  `from ..state import settings`, поэтому пере-байндинг оставляет каждого держателя на протухшем
  dict (симптом: `'no media_dir'` сразу после setup). Регрессия-тест: `tests/test_misc_remediation.py:124-140`.
- `download_original.py` читает `_state.settings` для `media_dir` / `downloads_dir` (`:75`, `:96`) и
  прогоняет каждый URL через `_validate_download_url` (`:59`) плюс повторную проверку после redirect (`:85`).

### КОНТРАКТ ГАЛЕРЕИ (`media_gallery.py` + `media_helpers.py:421-434`)

- `query_gallery` возвращает 8 колонок `files` (`path,name,tags,type,width,height,mtime,source_site`),
  заморожено в `schemas.py:11-20`. comic-СТРАНИЦЫ — тоже строки `files`: `routes/comics/tags.py:79-88`
  пишет реальные PIL-размеры для изображений — так что `?folder=comics` учитывает размеры; у
  каталога `comics`/`comic_pages` размеров нет, и до этой функции он не доходит.
- `0/0` — нормальное значение, не ошибка: дефолт колонки 0, а `get_image_dimensions` возвращает
  `(0, 0)` только когда падает PIL (ровно **1** живая строка). Все **85** видео теперь несут РЕАЛЬНЫЕ
  размеры — видеоветка пробивает их через ffprobe вместо `(0, 0)`. `aspect-ratio: 0/0` —
  невалидный CSS, поэтому потребители ветвят на `0`, а не протаскивают деление.
- `fetched` — считаемое НА СЕРВЕРЕ построчное поле (`media_gallery.py:167`, `_has_non_meta_tags`,
  импортируется из `app/database.py:187`), а `tagged` / `untagged` теперь настоящие ПАРАМЕТРЫ ЗАПРОСА,
  применяемые как SQL WHERE (`media_gallery.py:135-142`) до итогового `COUNT(DISTINCT path)` (`:168`), значит
  `total` / `pages` описывают ФИЛЬТРОВАННОЕ множество, а не неотфильтрованное. `source_site`
  пришёл в Alembic head `9f2c4a1b7e3d`, который до 2026-10-16 был НЕ В GIT — до того коммита чистый
  чекаут останавливался на `2b9efd46e0e3`, и колонка там не существовала. Сейчас он закоммичен.

## ДУБЛИРУЮЩИЕСЯ ИМЕНА (обе стороны живы, ни одна не «та самая»)

| Имя | копия в services | копия в database.py |
|------|---------------|------------------|
| `find_file_in_db` | `media_helpers.py:160`, принимает `settings`, **11 мест вызова** (то, что широко используется: `media_helpers.py:407`, `tagfetch_save` ×3, `content_search_download` ×2, `media_fetch`, `tagfetch_scan`, `tagfetch`, `tagfetch_comics`, `tagfetch_gallery`) | `database.py:400`, читает module-global синглтон настроек, **3 места вызова** (все в `tasks/content_search_dl_{file,joyreactor,manga}.py`) |
| `_relocate_or_clean` | `media_helpers.py:56`, есть негативная мемоизация, 2 места (`routes/media.py:319`, `:432`) | `database.py:443`, без мемо, 1 место (`routes/dedup.py:159`) |
| `_get_tag_categories` | `media_helpers.py:111`, без кэша, 4 места | `database.py:493`, мемоизирует в `tag_read_cache`, 0 вызывающих в `src/` |
| `21/9` AR-обрезка | `thumbnail.py:34-58` (`_prepare_image_thumb`), ЕДИНСТВЕННАЯ реализация | — `workers._generate_thumbnail_sync` теперь ЗОВЁТ её; второй копии нет (`workers.py:100` — `rehash_file_async`, а не обрезка) |

Если унифицируете одну — переместите все места вызова в том же коммите. `_is_private_ip` тоже
дублируется (`routes/media.py:99`, `download_original.py:23`).

## АНТИ-ПАТТЕРНЫ

- Никогда не копируйте `compute_dhash` / `compute_md5` / `get_image_dimensions` / `get_file_type` /
  `get_aspect_ratio_tag` / `video_has_audio` в новый модуль и никогда не обходите
  `_make_thumbnail_bytes` ad-hoc PIL-сохранениями — AVIF-кодирование ломается. Не трогайте remote-загрузчики
  `thumbnail.py`, `tagfetch_save.py` или `download_original.py` без теста заранее; замеренное покрытие —
  35%, 9%, 20% (`tag_extractor.py` — 100%, `workers.py` — 47%).
- Никогда не добавляйте шестой вариант `content_search_*` копипастой; направляйте DB-вставку через
  `db_index.index_downloaded_file`. Никогда не сливайте обратно разбивку `tagfetch_{helpers,save,scan,ops}.py`.
  Никогда не пишите вне `media_dir/<downloads_dir>/<Source>/` из `download_original` и никогда не ослабляйте
  его SSRF-гард ради прохождения теста.
- Никогда не добавляйте ключ сортировки без `path`-тайбрейкера и никогда не заявляйте стабильность
  пейджинга. Три ключа на `media_helpers.py:431-434` — `name COLLATE NOCASE ASC` / `mtime DESC` / `mtime ASC`, все
  неуникальные, так что `LIMIT/OFFSET` (`media_gallery.py:149`) может повторить или пропустить строку, когда ключ
  сортировки меняется посреди прокрутки. Добавьте `, path ASC` в ту таблицу ключей.
- Никогда не берите аспект, не прочитанный из `files.width/height`, и никогда не позволяйте безликому
  CSS-значению его подменять. Граница обрезки `_THUMB_RATIO_LIMIT = 21/9` (`config.py:191`, обоснование
  `:182-190`) с обрезкой на `thumbnail.py:34-58` делает РАЗДАВАЕМЫЙ аспект миниатюры расходящимся с
  пейлоад-аспектом вне `[0.4286, 2.3333]` (16 из 2832 живых строк). **Оригинала здесь больше нет**:
  `/api/thumbnail` отдаёт только AVIF, который произвёл сам, иначе `415 {'error':
  'thumbnail_unavailable'}` — один URL больше не возвращает две рамки. Контейнерный `px`-лимит на
  полно-bleed поверхности прячет обрезку вместо починки.
- Никогда не пишите в БД на GET медиа-пути. `api_media`/`api_thumbnail` ищут переехавший файл через
  `routes/media.py:271` `_relocate_readonly`: полный `os.walk` и негативный кэш, но БЕЗ
  `UPDATE files.path`.
  Сохранение релокации и чистка stale-строк живут в `tasks/scan_full.py` и `quick_scan.py`; GET,
  который писал бы путь, был бы мутацией, достижимой кросс-сайтовой навигацией.
- Кэш миниатюр — `private`, не `public`: `media_serve.library_cache_control` понижает операторский
  `browser_cache` до `private`, а vault-байты отдаёт `no-store`; `/api/thumbnail` дублирует это и
  добавляет `Vary: Cookie` (`routes/media.py:958-975`). Общий прокси не должен отдавать превью одной
  сессии другой.
- Никогда не считайте строки, отфильтрованные клиентом, и никогда не расширяйте SELECT: `schemas.py`
  отрезает лишнее, но отсутствующий ключ даёт 500, значит 8 колонок и `fetched` — контракт. `fetched` считается
  на сервере построчно (`media_gallery.py:167`, `_has_non_meta_tags`), а `tagged` / `untagged` —
  настоящие параметры запроса, значит `total` / `pages` описывают ФИЛЬТРОВАННОЕ множество.
