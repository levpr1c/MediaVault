# src/backends/ — Внешние API-клиенты (~2682 LOC)

## OVERVIEW
- Публичная точка входа: `fetch_tags(site, md5, settings)` / `search_tags(site, query, page, settings)` в `__init__.py`.
- Два мира: `ApiRawBackend` (rule34/danbooru/ehentai/nhentai) и два JoyReactor GraphQL-клиента (см. JOYREACTOR).
- Настройки приходят готовыми: `credential_store.py` наполняет `settings['credentials']` ДО чтения бэкендами.

## DISPATCH MODEL
- Реестр: `BACKENDS = {'api_raw': ApiRawBackend()}`; `get_backend(name)` по имени из `settings['fetch_backend'][site]`, фолбэк `_DEFAULT_BACKEND` (все 4 сайта → api_raw).
- **JoyReactor в реестре НЕТ**: в `_DEFAULT_BACKEND` нет ключа joyreactor.
- `search_tags()`: нет `hasattr(backend, 'search')` → `{'results': [], 'total': 0}`; при успехе добавляет `result['backend']`.
- `ApiRawBackend._creds(site, settings)` → `settings['credentials'][site]`; keyring напрямую не трогает.

## API TABLE (сайт → эндпоинт → auth)
| Сайт | Эндпоинт | Auth | Попыток (fetch) |
|------|----------|------|-----------------|
| rule34 | api.rule34.xxx `index.php?page=dapi` | `user_id`+`api_key` query, **обязательны** (без них пустой ответ) | 3 |
| danbooru | danbooru.donmai.us/posts.json | login+api_key опционально; HTTP 401 → повтор без auth | 3 |
| ehentai | api.e-hentai.org/api.php, gdata POST | нет | 1 |
| nhentai | nhentai.net/api/v2/galleries/{id} | нет | 1 |
- rule34: fetch = JSON, search = XML (`ET.fromstring`).
- danbooru: total из `x-total-count` или `/counts/posts.json`.
- nhentai: search отдаёт tag_ids → батч-резолв `/api/v2/tags/ids` (100/запрос); числовой запрос = lookup галлереи.
- ehentai: ключ = `gallery_id:gallery_token` (перегруженная md5-подпись); батч `search_ehentai_gdata` (25 пар/запрос).

## JOYREACTOR
- `client.py` (~943) — `GraphQLClient(username, password)`: `login()` мутация → cookie-сессия; `_ensure_auth()` (probe `me()` + релогин при 401/403); `_rate_limit()` MIN_INTERVAL 0.5s / MAX_BACKOFF 30s (до 5 ретраев на 429); типизированные `AuthError`/`RateLimitError`. API: search / get_post / get_user_posts / get_tag_posts / tag_autocomplete / me. **GOD OBJECT**, кандидат на разбиение.
- `graphql_no_login.py` (~589) — `JoyReactorGraphQLNoLogin()`: анонимный фолбэк, только search + get_post, БЕЗ рейт-лимита и ретраев; NSFW-посты → None (в этом причина авторизации).
- `models.py` (~64) — 6 датаклассов: Tag, User, PostContent, Post, PostDetails, SearchResult.
- `parsers/image_url.py` (~132) — CDN-сборщики `build_full_url`/`build_preview_url`/`build_video_url`/`build_video_poster_url` + `parse_relay_id()` (base64 «Post:12345»). Слаг ненадёжен: мусорный слаг → 404.
- `joyreactor/__init__.py` реэкспортирует ТОЛЬКО `GraphQLClient`; no-login класс доступен только полным путём `backends.joyreactor.graphql_no_login`.

## GOTCHAS
- (a) JR импортируется напрямую полным путём вне пакета: routes/content_search.py, routes/admin_vue.py, tasks/content_search.py.
- (b) Паттерн выбора повторён в этих call sites: `if creds.username and creds.password: GraphQLClient + login() else: NoLogin`.
- (c) **GraphQL не отдаёт URL видео**: авторитетный источник — HTML-скрейп `joyreactor.cc/post/{id}`, regex `data-src` (`.webm|.mp4`). `build_video_url()` со слагом — только слот результата поиска, для полного поста даёт 404.
- (d) Кэш 24h TTL (`_cache_ttl=86400`) на webm/image URL в ОБОИХ клиентах, ключ = numeric post_id; `clear_cache()`.
- (e) `/api/admin/backends/status` (routes/admin.py:264) зондирует `getattr(backend, 'is_available', None)`: у ApiRawBackend атрибута нет → всегда True (известный no-op).

## ANTI-PATTERNS
- Два параллельных JR-клиента дублируют поверхность (search-запросы, `_build_slug`, HTML-экстракция, merge-логика): правки обычно требуют ОБА файла.
- Разветвление по сайту if/elif внутри `ApiRawBackend.fetch`/`search` вместо strategy-интерфейса.
- Реестр duck-typed: нет `BaseBackend` ABC, контракт неявный (fetch/search, search опционален).
- `client.py` — god object (~943 LOC): auth + rate limit + HTML-скрейп + парсинг в одном классе.
