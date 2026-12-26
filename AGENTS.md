# PROJECT KNOWLEDGE BASE

**Синхронизировано:** 2026-12-25 (ветка `maintenance/upgrade-audit`, после обновления зависимостей и чистки мёртвого кода).
**Замеры:** `git ls-files` + `wc -l` (без `.omo/`), актуально на момент этой ревизии.

## OVERVIEW

Локальный однопользовательский веб-инструмент (FastAPI/Starlette на **Granian**, SQLite через `aiosqlite`, Alembic, Vue 3.5 + TypeScript + Vite 8, сборка через **Bun**) для сбора, тегирования и просмотра медиа: Rule34/Danbooru/другие источники, комиксы, галерея, лайтбокс, SFW-классификация.

- Backend: `src/app` — `create_app`, ~20 роутеров, сервисы, фоновые задачи. Запуск: `uv run python src/run.py` (:5050, **Granian**, один воркер).
- Frontend: `static/vue` — один Vite-конфиг, `BUILD_STEP=apps` (5 SPA-точек) + `BUILD_STEP=shell`; разделы MediaVault: **Галерея**, **Поиск**, **Комиксы**, **Новое**.
- Источники сайтов — замороженный реестр `src/sources/`; плагинная система удалена полностью (pass 2c).

## STRUCTURE

```
MediaVault/
├── src/ (163 .py / 43 760 LOC)
│   ├── run.py                 # Granian entry; workers=1
│   ├── credential_store.py    # KeyringStore + plaintext fallback
│   ├── alembic.ini + alembic/ # схема; CLI требует cwd=src/
│   ├── app/                   # create_app, 20+ роутеров, services/, tasks/
│   ├── backends/              # ApiRawBackend, JoyReactor, Yandere, Hentaichan
│   └── sources/               # реестр источников
├── static/vue/ (475 code files / 144 036 LOC; 197 .test.ts в src/__tests__)
├── static/dist/               # build output, gitignored
├── templates/                 # 7 shell-шаблонов (без base.html)
├── tests/ (172 .py / 42 437 LOC; 170 test_*.py)
├── docs/                      # MkDocs Material, RU-first
├── packaging/aur/mediavault-bin/
├── docker/, Dockerfile, docker-compose.yml, DOCKER.md
└── .omo/                      # gitignored, не источник истины
```

Всего кодовых файлов (`.py/.ts/.vue/.js`, без `.omo/`): **821 / 235 316 LOC**. `AGENTS.md`: **17** (root + 16 вложенных).

## DEPENDENCIES (после обновления 2026-12-25)

Python (`pyproject.toml`, `uv.lock`; Python 3.13.15; `requires-python >=3.11.5`):
`fastapi 0.168.5`, `starlette 1.11.2`, `pydantic 2.14.4`, `sqlalchemy 2.1.10` (async + aiosqlite), `alembic 1.20.1`, `granian 2.8.10`, `httpx 0.29.0`, `structlog 26.1.0`, `pyotp 2.12.5`, `Pillow 13.0.0`, `keyring 25.7.0`, `prometheus-client 0.27.0`, `pytest 9.2.0`, `ruff 0.17.8`, `basedpyright 1.40.3`.
Опционально: `tagger = onnxruntime/numpy`; extra `plugins` удалён.

Frontend (`static/vue/package.json`, `bun.lock`; Bun 1.4.5):
`vue 3.5.48`, `vue-router 5.7.7`, `pinia 4.1.1`, `vue-i18n 11.6.0`, `motion-v 2.15.0`, `vite 8.4.6`, `vitest 5.1.2`, `@vitejs/plugin-vue 6.1.2`, `vue-tsc 3.4.4`, `happy-dom 21.0.4`, `@playwright/test 1.66.1`.
**TypeScript удерживается на `6.0.3`**: `vue-tsc 3.4.4` несовместим с TS 7.1.2 (`./lib/tsc` больше не экспортируется). Обновлять только вместе с версией vue-tsc, которая поддержит TS 7.

## WHERE TO LOOK

| Задача | Где |
|---|---|
| Bootstrap | `src/app/__init__.py` (`create_app`) |
| Lifespan | `src/app/__init__.py` (`lifespan`) |
| HTTP-роутеры | `src/app/routes/` (+ подпакет `comics/`) |
| Схема | `src/app/models.py` (метаданные для Alembic) + `src/alembic/versions/` (18 ревизий, HEAD `f1a7c3d90e42`) |
| БД | `src/app/database.py` (engine создаётся при импорте; `get_async_session`) |
| Auth | `src/app/auth.py`, `csrf.py`, `session_server.py` |
| Настройки | `POST /api/settings` → `services/settings_ops.py` |
| Path containment / SSRF | `src/app/config.py` (`_safe_media_path`, `blocked_address`, `PinnedAsyncTransport`) |
| Медиа | `routes/media.py` → `services/media_serve.py` (`SafeFileResponse`, Range) |
| Галерея | `static/vue/src/mediavault/views/gallery/` (реэкспорт → `ui/GalleryView.vue`) |
| Лайтбокс | `static/vue/src/components/Lightbox*.vue` + `lightbox/mount.ts` |
| Тема/цвета SPA | `static/vue/src/shared/theme/theme.css` (единый источник `--th-*`; остальные `style.css` только алиасят его) |
| Тесты | `tests/` (pytest), `static/vue/src/__tests__/` (vitest), `static/vue/tests/e2e/` (Playwright) |

## ARCHITECTURAL FACTS

- **Granian, не Uvicorn.** Один воркер принудительно; `run.py` держит `flock` на `{DB_DIR}/.mediavault.lock`, при конкуренции выходит с кодом 2.
- **ORM не используется.** `app.models` импортируется только Alembic (`target_metadata`). Все запросы — `sqlalchemy.text()` в async-сессиях (`create_async_engine` + `aiosqlite`). ORM-модели не throughput; не добавлять `session.query()` без отдельного решения.
- **Схема = Alembic only.** 18 линейных ревизий, HEAD `f1a7c3d90e42` (`add_artist_feeds`). `metadata.create_all()` запрещён.
- **SQLite:** WAL, `busy_timeout=30000`, `synchronous=NORMAL` через event listener; путь БД по умолчанию `~/.local/share/MediaVault/MediaVaultDataBase.db`.
- **Auth:** cookie-сессия + CSRF double-submit (`csrf` cookie + `X-CSRF-Token` на mutating `/api/*`), роли god/admin/moderator/user, TOTP. `/api/login`, `/api/auth/2fa/{verify,recovery}` без CSRF-токена, но с проверкой Origin/Sec-Fetch-Site. Нулевой пользователь больше не open access: нужен setup-token или проверенный прямой loopback; иначе 503 `setup_required`/401. **CORS и GZip отсутствуют.**
- **Middleware** (снаружи внутрь): ServerError → Session → metrics → SecurityHeaders → auth_redirect → ExceptionMiddleware → route. CSRF живёт в цепочке session/csrf/middleware_request.
- **Ошибки API:** `{'error': snake}` через handlers; 401 FastAPI отдаёт строку `str(detail)`, 422 — `{'detail': [...]}`; `str(exc)` наружу не утекает.
- **Логирование:** один structlog-стек `src/app/logging_setup.py` (`get_logger`, `log.info('event', key=value)`), redaction в processor; `print()` запрещён; legacy `log_*` из `helpers.py` — только shim для `tagfetch_*`.
- **Теги в трёх местах:** `files.tags` CSV, `tag_category_members` (`tag_name` PK), `file_tags` (пишется `services/db_index.py`, не читается); синхронизация CSV↔members — `services/tagfetch_ops.py`. `tag_aliases` таблица/модель остались неиспользуемыми. `photo/video/gif/sound/animated` — META-теги (`META_TAGS`).
- **Env-переменные приложения:** `VAULT_PASSWORD`, `MEDIAVAULT_ALEMBIC_DB_PATH`, `MEDIAVAULT_LOG_LEVEL`; Docker-compose дополнительно задаёт пути (`MV_MEDIA_DIR`, `MV_DATA_DIR`, `MV_CONFIG_DIR`, `MV_PORT`, `MV_DEPLOYMENT`).
- **Docker:** `Dockerfile` (3 стадии: py-deps/uv, web/bun, runtime) + `docker-compose.yml`: профиль `host-mount` (по умолчанию) и `in-container` (Cryptomator CLI + FUSE). В контейнере keyring отключён (`credential_backend: plain`), секреты в `secrets/mediavault.env` (0600) и `settings.json`/`session.key` (0600). Прямой порт 5050 наружу не публиковать без TLS/reverse proxy (Nginx Proxy Manager + Let's Encrypt); помнить про forwarded-заголовки и setup-gate.
- **Секреты:** `credential_store.py` — `KeyringStore` (SecretStorage на Linux) или plaintext fallback. `SecretStorage` — транзитивно обязателен для keyring на Linux, не удалять из зависимостей.

## FRONTEND

- Пакетный менеджер — **Bun** (`static/vue/bun.lock`, `bun install --frozen-lockfile`). `package-lock.json` оставлен только для теста `motionPluginSources.ts` — не удалять без правки теста.
- Одна сборка: `bun run build` = `vue-tsc --noEmit && vite build && BUILD_STEP=shell vite build`; конфиг один — `static/vue/vite.config.ts` (старые `vite.*.config.ts` удалены). `static/dist` — gitignored; в Docker собирается внутри образа.
- SPA-точки входа: `src/{admin,content-mgmt,mediavault,portal,settings}/...`; `src/shell/prepaint.ts` — отдельный classic IIFE (`dist/shell/boot.js`). Каждая точка ставит `MotionPlugin` ровно один раз; `MotionConfig reduced-motion="user"` + `useReducedMotion()` — обязательный гейт.
- **Единый файл цветов SPA:** `static/vue/src/shared/theme/theme.css` (`--th-*`; тёмная в `:root`, светлая в `[data-theme="light"]`). Все сборки (`admin`, `content-mgmt`, `mediavault`, `portal`, `settings`) импортируют его в своём `style.css` и алиасят прежние имена (`--bg`, `--surface`, `--accent`, `--v2c-*`, `--ob-*`, `--glass-*`, …) через `var(--th-*)`. Менять палитру — только здесь; компоненты не объявляют новых цветов темы. `--v2c-*` (10 токенов) и радиусы/шрифты в `:root` запинены тестами (`MediaVaultTokens`, `MediaVaultCorners`, `MediaVaultLightContrast`, `GalleryUiStyleTokens`). Светлая тема — только цвета после `:root`, без `prefers-color-scheme`.
- Шрифты: `Unbounded` — только заголовки/лого, `Medeo Sans` — тело. `window.innerWidth` запрещён (проверяется 12+ тестами); responsive — CSS media queries/composables. `backdrop-filter` запрещён на сетке/плитках.
- Галерея: одна (`views/gallery/`), row-major раскладка абсолютными боксами (`core/layout/masonry.ts`), клиент грузит всю коллекцию и пагинирует сам (`core/data/media.ts`); `masonry-wall.vue` — только content-mgmt. `views/gallery/GalleryView.vue` — реэкспорт + `MotionConfig`/`data-gv-theme="obsidian"` (Obsidian-тема сейчас scoped на галерею; см. `events`/текущую ветку дизайна).
- Лайтбокс — общие `components/Lightbox*.vue`; цвета берут `--ob-*` с fallback на старые значения, поэтому Obsidian применяется только на маршруте галереи (`html[data-gv-theme='obsidian']`), остальные маршруты видят прежний вид.
- i18n dual: `src/app/i18n.py` ↔ `static/vue/src/i18n/locales/{en,ru}.json`; правки синхронизировать вручную.

## GALLERY / DESIGN STATUS

- Идёт редизайн галереи; эталонный дизайн **ещё не заморожен**. Текущая ветка Obsidian: палитра `#050506/#17191D/#3B3F46/#8A8F98/#D8DBE0`, простой фоновый градиент, чипы тегов монохромные/цветные по `tagChipWash` (0.12 + stroke 0.5px) в сайдбаре, подписях плиток и лайтбоксе; порядок категорий в галерее: `copyright → character → artist → general → meta`.
- Многие визуальные значения запинены в `static/vue/src/__tests__/Gallery*.test.ts` / `MediaVault*.test.ts` (точные CSS-декларации, селекторы, токены). Не менять их вслепую; при чистке дизайн-системы обновлять контрактные тесты осознанно.
- Хрупкие места: `GalleryChrome` SVG-силуэт (не задавать фон карточке пагинации внутри выреза), `GalleryTile` геометрия чипов рассчитана пакуером, `MotionPluginWiring` читает `package-lock.json`, `MediaVaultCorners` пинит `:root`-радиусы.

## TESTS / COMMANDS

```bash
uv run python src/run.py                       # :5050
uv run pytest tests/ -v                        # sequential = truth; coverage on by default
uv run pytest tests/ -q --no-header --no-cov   # быстрый полный прогон без coverage
uv run pytest tests/<file>::<test> -q --no-cov # точечно (порядко-зависимые падения)
uv run ruff check tests/                       # CI lint scope (src/ не в CI)
cd static/vue && bun run type-check            # vue-tsc --noEmit
cd static/vue && bunx vitest run
cd static/vue && bun run build
cd static/vue && bun run test:e2e              # нужен живой :5050, в CI не запускается
```

Текущая база: frontend — **210 файлов / 2743 passed / 2 expected-fail**; Python — **2207 тестов** (полный sequential: 2190 passed / 14 failed / 3 errors; все failed/errors порядко-зависимые и проходят файлами по отдельности, кроме `test_vault_settings_keys_accepted` при наличии `cryptomator-cli`). Полный последовательный прогон содержит известные **порядко-зависимые** падения (`auto_scan_folders`, `auto_scan_excludes_managed_galleries`, `security_fixes` thumbs, `thumbnail_users_state`, `tagfetch_untagged` и др.) и средовые (`test_vault_settings_keys_accepted` при наличии `cryptomator-cli`); проверять их точечно/в изоляции. `tests/conftest.py` патчит `_DB_DIR`/`_DB_PATH` до импорта приложения — порядок импортов священен. Тесты этого проекта частично контрактные (читают исходники/CSS), поэтому «зелёный тест» ≠ визуальная проверка (happy-dom без layout).

## CONVENTIONS / ANTI-PATTERNS

- Не трогать `get_db()` (deprecated), не ожидать CORS/GZip; новые fetch-вызовы должны слать `X-CSRF-Token`.
- Фоновая работа — только `state.spawn_task(name, coro)`; БД — `async with get_async_session()` + явный `commit()`; `rollback` в `src/app` почти не используется.
- Никогда не DROP TABLE; удаление данных = DELETE; теги dual-write.
- Не расширять static allow-list (`css,dist,favicon,fonts,legacy`), не переименовывать/удалять запиненные CSS-селекторы и токены; не восстанавливать `desing*.md`/`DESIGN.md` (удалены владельцем).
- Не переписывать Python в бинарник без отдельного решения (C/Rust-зависимости, ffmpeg, Alembic); Docker/uv/PBS — основной путь.
- Мёртвый код уже удалён (2026-12-25): `src/backends/http.py`, `scripts/i18n-check.py`, `static/vue/components.d.ts`, дубли 4 роутов в `src/app/routes/pages.py`, мёртвые `.gv-wall__tile`/`.gv-sheet` из `corners.css`, мёртвые `src/shell/{index,logger,bootConfig}.ts` (+ их тест). Ранее удалены `static/lib/three.module.js` и `static/vue/src/App.vue` (не возвращать; тест 404 для `/static/lib/three.module.js` оставлен намеренно).
- Секреты/ключи не коммитить; в отчётах не логировать токены. Git-коммиты в проекте — на русском, `docs/` обновлять в том же коммите.

## CURRENT WORK / NEXT

Ветка `maintenance/upgrade-audit`: обновление зависимостей (Python + JS), чистка мёртвого кода, актуализация KB, подготовка к дизайн-системе. Идеи на будущее (обсуждены, не реализованы): Rune-десктоп/Android клиент, API-токены для нативных клиентов, sync-слой для мобильного offline/hybrid.

---

если ты делаешь анимиацию, то попробуй её сделать через библиотеку motion, если там нету такой, какую я прошу, то придумай свою, похожу на анимки из этой lib
