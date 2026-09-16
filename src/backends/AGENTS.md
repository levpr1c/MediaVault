# src/backends — external API clients

## OVERVIEW

- Site adapters only. No DB, no routes, no templates.
- `__init__.py`: `BACKENDS` registry, `fetch_tags` / `search_tags` dispatch.
- `joyreactor` NOT in `BACKENDS`. Separate GraphQL path.
- `api_raw.py`: `ApiRawBackend` (569 lines), `if/elif` per site: rule34 / danbooru / ehentai / nhentai.
- `joyreactor/`: shared `transport.py` base, two split clients (intentional).

## WHERE TO LOOK

| Path | Contains |
|---|---|
| `__init__.py` | `BACKENDS` registry, `fetch_tags` / `search_tags` dispatch |
| `api_raw.py` | `ApiRawBackend`, per-site `if/elif` branches |
| `joyreactor/transport.py` | Shared base: `build_search_query`, `parse_node_common` |
| `joyreactor/client.py` | Auth `GraphQLClient` (396 lines) |
| `joyreactor/graphql_no_login.py` | Anonymous client (194 lines) |
| `joyreactor/parsers/` | Per-type response parsers |
| `joyreactor/html_extractor.py` | HTML fallback extraction |
| `joyreactor/models.py` | JoyReactor dataclasses |
| `joyreactor/factory.py` | Canonical `get_joyreactor_client` (auth vs anonymous selection) |

## CONVENTIONS

- New booru-like site: branch in `api_raw.py` + entry in `BACKENDS`. Never touch `joyreactor/`.
- JoyReactor shared logic goes in `transport.py` only.
- Keep `client.py` / `graphql_no_login.py` SEPARATE. Different auth, rate-limit, NSFW behavior.
- Client selection: call `get_joyreactor_client` from `backends/joyreactor/factory.py`, don't reimplement.
- Parsers stay pure: input dict/node → `models.py` types, no httpx inside `parsers/`.
- HTML scraping isolated in `html_extractor.py`, not mixed into GraphQL clients.
- Tests: `httpx.MockTransport` + `monkeypatch` only.

## ANTI-PATTERNS

- Adding joyreactor to `BACKENDS`. Breaks auth/anonymous split.
- Merging `client.py` + `graphql_no_login.py` into one "unified" client.
- Copy-pasting client-selection `if/elif` ×6 instead of using `factory.py` helper.
- New `if/elif` site branch in `services/`. Dispatch lives in `api_raw.py` / `__init__.py`.
- Real network in tests. Forbidden. `MockTransport` or fail closed.
- Parsing inline in transport/client. Belongs in `parsers/` + `models.py`.
