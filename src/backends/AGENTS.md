# src/backends/ — внешние API-клиенты (~2700 LOC)

## OVERVIEW
Публичная точка входа: `fetch_tags(site, md5, settings)` / `search_tags(site, query, page, settings)` в `__init__.py` (40 LOC). Два мира: `ApiRawBackend` (rule34/danbooru/ehentai/nhentai) и два JoyReactor GraphQL-клиента. Настройки приходят готовыми: credential_store наполняет `settings['credentials']` ДО чтения бэкендами.

## DISPATCH MODEL
- Реестр: `BACKENDS = {'api_raw': ApiRawBackend()}`; выбор по `settings['fetch_backend'][site]`, фолбэк `_DEFAULT_BACKEND` (все 4 сайта → api_raw). **JoyReactor в реестре НЕТ.**
- Duck-typing: нет BaseBackend ABC; контракт fetch/search, search опционален (hasattr) → при отсутствии `{'results': [], 'total': 0}`; при успехе ставится `result['backend']`.
- `ApiRawBackend._creds(site, settings)` → `settings['credentials'][site]`; keyring бэкенд не трогает.

## API TABLE
| Сайт | Эндпоинт | Auth | Попыток |
|------|----------|------|---------|
| rule34 | api.rule34.xxx `index.php?page=dapi` | user_id+api_key query, обязательны (иначе пустой ответ) | 3 |
| danbooru | danbooru.donmai.us/posts.json | login+api_key опционально; 401 → повтор без auth | 3 |
| ehentai | api.e-hentai.org/api.php gdata POST | нет | 1 |
| nhentai | nhentai.net/api/v2/galleries/{id} | нет | 1 |

- rule34: fetch=JSON, search=XML (`ET.fromstring`); danbooru total из `x-total-count` или counts/posts.json; nhentai search → батч-резолв tag_ids по `/api/v2/tags/ids` (100/запрос), числовой запрос = lookup галереи; ehentai ключ = `gallery_id:gallery_token`, батч gdata 25 пар/запрос.

## JOYREACTOR
- `client.py` (943): `GraphQLClient(username, password)` — login-мутация → cookie-сессия; `_ensure_auth()` probe me()+релогин при 401/403; `_rate_limit()` MIN_INTERVAL 0.5s/MAX_BACKOFF 30s (до 5 ретраев на 429); типизированные AuthError/RateLimitError. API: search/get_post/get_user_posts/get_tag_posts/tag_autocomplete/me. GOD OBJECT.
- `graphql_no_login.py` (589): анонимный фолбэк, только search+get_post, БЕЗ рейт-лимита; NSFW → None.
- `models.py` (64): 6 датаклассов Tag/User/PostContent/Post/PostDetails/SearchResult.
- `parsers/image_url.py` (132): build_full_url/build_preview_url/build_video_url/build_video_poster_url + parse_relay_id (base64 «Post:12345»). Мусорный слаг → 404.
- `joyreactor/__init__.py` реэкспортирует ТОЛЬКО GraphQLClient; no-login только полным путём `backends.joyreactor.graphql_no_login`.

## GOTCHAS
- (a) JR импортируется полным путём напрямую: routes/content_search.py, routes/admin_vue.py, tasks/content_search.py.
- (b) Паттерн выбора повторён в call sites: `if creds.username and creds.password: GraphQLClient else NoLogin`.
- (c) **GraphQL НЕ отдаёт URL видео**: авторитетный источник — HTML-скрейп `joyreactor.cc/post/{id}`, regex `data-src` (.webm|.mp4) — client.py:146-147, no-login:109-110. `build_video_url()` по слагу даёт 404.
- (d) Кэш 24h TTL (_cache_ttl=86400) на webm/image URL в ОБОИХ клиентах; clear_cache().
- (e) `/api/admin/backends/status` зондирует `getattr(backend,'is_available',None)` — у ApiRawBackend атрибута нет → no-op.

## ANTI-PATTERNS
- Два параллельных JR-клиента дублируют поверхность (search-запросы, _build_slug, HTML-экстракция, merge, кэш) — правки обычно требуют ОБОИХ файлов.
- if/elif по сайту внутри ApiRawBackend.fetch/search вместо strategy.
- Нет ABC — контракт неявный.
