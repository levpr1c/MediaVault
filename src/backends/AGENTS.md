# src/backends — external API clients

## OVERVIEW

12 tracked `.py` (`git ls-files`), 2292 lines, or 2287 by `wc -l`: five files (`client.py`, `graphql_no_login.py`, `html_extractor.py`, `parsers/post.py`, `transport.py`) end without a trailing newline, the
exact difference between the two counts. Outbound site adapters only: no DB, no routes, no templates. Two paths that never import each other, `api_raw` (booru HTTP) and `joyreactor/` (GraphQL + HTML scrape).

`__init__.py` (40 lines) owns dispatch. `BACKENDS` (`:5-7`) holds ONE registry singleton, `{'api_raw': ApiRawBackend()}`; `_DEFAULT_BACKEND` (`:10-15`) maps `rule34, danbooru, nhentai, ehentai` to `'api_raw'`,
overridable per site via `settings['fetch_backend']`. `fetch_tags` (`:20`) returns `{'tags': [], 'file_url': '', 'preview_url': ''}` for an unknown backend; `search_tags` (`:29`) duck-types `hasattr(backend,
'search')` and injects `result['backend']`. `joyreactor` is NOT in `BACKENDS`: it is reachable only through `get_joyreactor_client()` (6 import sites in 5 `src/app` modules). 3 call sites bypass even that
registry and build their own `ApiRawBackend()` (`routes/misc.py:250`, `services/content_search_gallery.py:156`, `services/content_search_download.py:65`).

## WHERE TO LOOK

| Path | Lines | Contains |
|---|---:|---|
| `api_raw.py` | 675 | `ApiRawBackend` (`:13`) for the 4 boorus. 11 `async with httpx.AsyncClient(...)` sites (`:76`, `:104`, `:132`, `:202`, `:255`, `:275`, `:398`, `:479`, `:529`, `:577`, `:613`), no shared session |
| `joyreactor/transport.py` | 393 | All shared logic: `ENDPOINT` (`:33`), `MIN_INTERVAL = 0.5` (`:34`), `MAX_BACKOFF = 30` (`:35`), `DEFAULT_TIMEOUT = 30` (`:36`), `AuthError` (`:39`), `RateLimitError` (`:43`), `parse_node_common` (`:47`), `build_search_query` (`:96`), `JoyReactorTransport` (`:156`), `_SESSION_HEADERS` (`:168`), `_create_session` (`:183`), `_rate_limit` (`:198`) |
| `joyreactor/client.py` | 397 | `GraphQLClient(JoyReactorTransport)` (`:35`), the AUTH client: 6 attempts, 429 backoff only (`:167`, `:171-177`). `login` (`:73`), `_ensure_auth` (`:117`), `_raw_query` (`:143`) |
| `joyreactor/graphql_no_login.py` | 195 | `JoyReactorGraphQLNoLogin` (`:17`), anonymous; NSFW post returns None (`:81`). `get_post` (`:32`), `search` (`:87`) |
| `joyreactor/html_extractor.py` | 196 | Only HTML scraping, the JoyReactor UA (`:20`), a 24 h per-post URL cache (`:59`). Mixin; `session` is injected by the transport (`:54`) |
| `joyreactor/parsers/post.py` / `image_url.py` | 165 / 132 | node/dict → `models.py` dataclasses, CDN URL builders (`image_url.py:77`, `:94`, `:111`). Zero HTTP |
| `joyreactor/models.py` + `factory.py` | 64 / 29 | 6 dataclasses (`models.py:6`, `:14`, `:22`, `:33`, `:51`, `:58`); `get_joyreactor_client` (`factory.py:17`), the ONLY sanctioned client selector |

## OUTBOUND HTTP, as measured

- **Two User-Agents.** `api_raw` sends `app.config.UA` = `MediaVault/<version>` (`config.py:63`) on every request; JoyReactor sends a hardcoded Chrome 125 impersonation (`html_extractor.py:20`).
  `tests/test_user_agent.py:45` walks all of `src/` and fails on the literal `curl/`, so that string is deliberate and untested.
- **Proxy plumbing is mandatory.** All 12 client constructions spread `**proxy_client_kwargs()` (`config.py:118`), always `{'proxy': <resolved|None>, 'trust_env': True}`; pinned for `api_raw` by
  `tests/test_proxy_config.py:187`. **No pool reuse in `api_raw`**: a fresh client per call, so every retry opens its own connection. JoyReactor is the opposite, one session per instance (`transport.py:185`),
  injectable via `session=`.
- **Timeouts are per request**, never on the client: `BACKEND_REQUEST_TIMEOUT = 15` for fetches, `HTTP_TIMEOUT_MEDIUM = 30` for searches, `HTTP_TIMEOUT_SHORT = 10` for the single danbooru `/counts` aux call
  (`api_raw.py:631`). JoyReactor sets `timeout=30` on the session instead.
- **Retries are hand-rolled**, never an httpx transport retry: `range(3)` at `api_raw.py:77`, `:105`, `:133` with a 1 s sleep (`:94`, `:122`, `:183`), `range(2)` at `:611`, plus one credential-less re-request
  on 401 (`:154-157`). JoyReactor retries only on 429, exponential to 30 s. `api_raw` has no rate limiting at all; `MIN_INTERVAL` is per JoyReactor instance (`transport.py:198`), and its callers pace themselves
  with `app.config.API_DELAY`.

## api_raw.py specifics

- `API_DELAY = 1.0` (`:11`) is a DEAD duplicate of `app/config.py:46`; every importer takes the value from `app.config`.
- `_parse_r34_tag_info` (`:16`, static) normalises rule34's `[{'tag','type','count'}]` wire shape to `{tag: type}`, types verbatim. The 5-string → category table lives outside this directory at
  `app/database.py:215`; unknown types fall through to `general`.
- `is_available` (`:40`) is NETWORK-FREE by design (docstring `:41-46`): True iff rule34 has `uid`+`key` OR danbooru has `login`+`key`; nhentai/ehentai need no credentials, so reachability is deliberately not
  in the signal. Its only caller is the LIVE `GET /api/admin/backends/status` (`app/routes/admin.py:570`, call at `:579`), which answers `True` for a backend lacking the method. No front-end caller exists.
- `fetch` (`:57`) and `search` (`:497`) are `if/elif` chains over the 4 sites. `_fetch_ehentai` (`:189`) POSTs the JSON `gdata` API, batched 25 galleries per call (`:245`); nhentai tag ids resolve 100 per call
  (`:471`, `:480`). `_search_rule34` (`:562`) tries keyed JSON with `tag_info` first (`:517`), falling back to the legacy XML path (`ET.fromstring`, `:580`).
- **Two dispatch escapes.** `_fetch_rule34_by_id` (`:98`) is the only private method `src/app` calls (`content_search_download.py:68`): a download knows its `post_id`. The `'source'` literals (`:153`, `:553`,
  `:665`) are already canonical, and `canonical_source_site()` (`services/db_index.py:42`) keys on short forms `'dan'`/`'r34'` (`db_index.py:34-39`), so they survive only via its regex fallback (`:58`).

## CANCEL / DISCONNECT contract these clients must not break

Four suites own it, and they pin this directory's awaits, not `src/app` behaviour. A cancelled request must re-raise `CancelledError` and never become a result or a terminal frame;
`tests/test_source_stream_disconnect.py:83` asserts on the SOURCE TEXT (`'except asyncio.CancelledError'`), so a future `except BaseException` fails even if behaviour is unchanged.
`tests/test_tagfetch_disconnect_midstream.py:157` adds `task.cancelled()`, every in-flight lookup observing `CancelledError` (`:163`), `_DBGate._readers` back at baseline (`:166`), and zero `OperationalError` /
`Traceback` / `no active connection` at ERROR (`:171`). `tests/test_tagfetch_disconnect_cancel.py:141` covers the reverse: `GeneratorExit` from `aclose()` (`:134`) while suspended closes cleanly, no `done` frame.

The DB half is `tests/test_tagfetch_disconnect_db_session.py:46`: the cancel propagates while a narrow `OperationalError('no active connection')` from closing the session is suppressed, so the next session
still works (`:49-50`). `api_raw` is cancel-safe today only because all 12 of its `except Exception` handlers (`:91`, `:119`, `:180`, `:240`, `:266`, `:358`, `:467`, `:493`, `:558`, `:599`, `:639`, `:671`)
cannot swallow a cancel, `CancelledError` being a `BaseException`. Widening any of them breaks all four suites.

## MIRRORED ON THE FRONTEND (neither is under `static/vue/`)

`static/legacy/shared/find-originals.ts` (464) and `static/legacy/tagfetch/auto/auto.ts` (458) are the client-side twins, and they re-implement only the cancel half: `auto.ts:33` holds an `AbortController`,
created at `:273`, `.abort()` at `:366`, its signal riding into `fetch('/api/auto_scan')` at `static/legacy/tagfetch/api.js:53`. `find-originals.ts` uses the other model: polling `:289` plus an explicit `POST
/api/find-originals-cancel/{taskId}` at `:334`. Neither knows about the proxy kwargs, the retry loops, or the UA.

## CONVENTIONS

- New booru-like site: an `if/elif` branch in `api_raw.fetch` / `api_raw.search` plus a `_DEFAULT_BACKEND` entry in `__init__.py`. Do not touch `joyreactor/`.
- Shared JoyReactor logic goes in `transport.py` only; both clients subclass it. Per-client differences are CLASS KNOBS (`transport.py:174-176` plus client overrides), never `if self.is_auth` branches.
- Keep `client.py` and `graphql_no_login.py` SEPARATE: different auth, rate-limit, NSFW behaviour. Parsers stay pure (node/dict in, `models.py` dataclass out) and `html_extractor.py` holds the only HTML
  scraping.
- Client selection: call `get_joyreactor_client()`. Its imports at `factory.py:23` and `:27` sit INSIDE the function because tests monkeypatch the two client classes, so names must resolve at call time. Do not
  hoist them to module scope.

## ANTI-PATTERNS

- Do NOT add `joyreactor` to `BACKENDS`; the registry has no notion of the auth/anonymous split `factory.py` implements, so registering it bypasses credential selection entirely. Do NOT merge the two clients,
  and do NOT reimplement selection as a local `if username and password` block; that is what `factory.py` exists to remove.
- Do NOT hoist an `httpx.AsyncClient` to module or class scope in `api_raw`. Tests replace `httpx.AsyncClient` itself with a `MockTransport` factory (`tests/test_user_agent.py:59`,
  `tests/test_proxy_config.py:135`), so an import-time client escapes the patch and the suite hits the real network; all 11 per-call constructions are load-bearing.
- Do NOT put site dispatch `if/elif` chains in `services/`, or parse responses inline in `transport.py` / the clients. Dispatch lives in `api_raw.py` / `__init__.py`, parsing in `parsers/` + `models.py`. Do NOT
  make real network calls in tests.
- Do NOT copy the stdlib-`logging` style used here. `joyreactor/` is the project's only exception: `logger.*` fires 14 times (client.py 9, transport.py 4, graphql_no_login.py 1) and `html_extractor.py:18`
  builds a `logger` it never uses. `src/app` uses the sanctioned `log_*` facade throughout. Legacy, not a precedent.
