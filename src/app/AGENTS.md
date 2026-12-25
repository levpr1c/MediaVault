# src/app — сборка приложения

- 112 `.py` / 37 777 LOC. `create_app()` — `src/app/__init__.py`; все импорты роутеров/сервисов внутри функции (циклические зависимости). Lifespan — там же: `_ensure_db_dir` → backup → alembic → seed → metrics task; shutdown отменяет `_bg_tasks`, ждёт 5 c, `engine.dispose()`.
- Слои: `routes/` (HTTP), `services/` (бизнес-логика), `tasks/` (фоновые задачи), `models.py` (только Alembic), `database.py` (async engine + raw SQL), `config.py` (настройки, path containment, SSRF), `schemas.py` (Pydantic), `auth.py`/`csrf.py`/`session_server.py`.
- **ORM не запрашивается**: все запросы — `sqlalchemy.text()` через `get_async_session()` + явный `await session.commit()`. `models.py` импортирует Alembic.
- **Middleware** (снаружи внутрь): ServerError → Session → metrics → SecurityHeaders → auth_redirect → ExceptionMiddleware → route. CORS/GZip отсутствуют.
- **Auth:** cookie-сессия + CSRF double-submit (`csrf` cookie + `X-CSRF-Token`); роли god/admin/moderator/user, TOTP. `/api/login`, `/api/auth/2fa/{verify,recovery}` без CSRF-токена, но с Origin/Sec-Fetch-Site. Ноль пользователей — не open access: setup-token или прямой loopback, иначе 503 `setup_required`/401. `_has_users` tri-state; ошибка БД → fail-closed `503 auth_unavailable`.
- **Теги:** `files.tags` CSV, `tag_category_members` (`tag_name` PK), `file_tags` (пишется `services/db_index.py`, не читается). `photo/video/gif/sound/animated` — META (`META_TAGS`). `tag_aliases` таблица/модель не используются.
- **Секреты:** `credential_store.KeyringStore` либо plaintext `settings.json` (0600); в Docker `credential_backend: plain`. `SecretStorage` обязателен для keyring на Linux.
- **Логирование:** structlog в `logging_setup.py`; `log.info('event', key=value)`, redaction процессор. `print()` запрещён.
- **Фон:** только `state.spawn_task(name, coro)`; `_bg_tasks` держит strong-ref.

## ГДЕ ИСКАТЬ
- Роуты — `routes/` (см. `routes/AGENTS.md`), комиксы — `routes/comics/`.
- Сервисы — `services/` (см. AGENTS), задачи — `tasks/`.
- Настройки — `POST /api/settings` → `services/settings_ops.py`; setup — `services/setup_ops.py`; vault — `services/vault*`/`credential_store.py`.
- Медиа — `routes/media.py` → `services/media_serve.py` (`SafeFileResponse`, Range, inline allow-list без SVG).
- Path containment/SSRF — `config.py`: `_safe_media_path`, `is_restricted_path`, `blocked_address`, `PinnedAsyncTransport`; outbound HTTP — `httpx` через pinned transport.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Не удалять/переименовывать запиненные security-гарды (path containment, SSRF, CSRF, setup-gate, static allow-list).
- Не добавлять CORS/GZip/новый middleware без ревизии порядка; помнить, что Starlette `insert(0, ...)` разворачивает порядок.
- Не использовать `get_db()` (deprecated), не писать `session.rollback()` без нужды, не делать неявный commit.
- Не возвращать плагины, `tag_resolver`, `tag_aliases`-роуты, `static/legacy`; не восстанавливать удалённые `desing*.md`.
- При обновлении зависимостей: FastAPI/Pydantic/SQLAlchemy/httpx поменяли API — проверять тесты, а не подгонять их.
