# tests/

- 170 `test_*.py` (172 `.py` / 42 437 LOC) + frontend `static/vue/src/__tests__` (198 `.test.ts`) и `static/vue/tests/e2e` (Playwright, нужен живой :5050).
- Python-база: 2207 тестов. Полный последовательный прогон может содержать **порядко-зависимые** падения (`auto_scan_folders`, `auto_scan_excludes_managed_galleries`, `security_fixes` thumbs, `thumbnail_users_state`, `tagfetch_untagged` и др.) и средовые (`test_vault_settings_keys_accepted` при наличии `cryptomator-cli`); проверять точечно/в изоляции. Frontend: `bunx vitest run` — 199 файлов / 2602 passed / 2 expected-fail.

## COMMANDS
- `uv run pytest tests/ -v` — sequential = truth (coverage on by default, `--cov=src`).
- `uv run pytest tests/ -q --no-header --no-cov` — быстрый полный прогон.
- `uv run pytest tests/<file>::<test> -q --no-cov` — точечно.
- `uv run ruff check tests/` — CI lint scope (line-length 120; `select E,F,W,I,UP,B,SIM`, `ignore E501,B008,SIM108`; quotes single — форматтер).
- `cd static/vue && bunx vitest run` / `bun run test:e2e`.

## SACRED ORDER в `tests/conftest.py`
- `conftest.py` патчит `_DB_PATH`, `_DB_DIR`, `SETTINGS_DIR`, `SETTINGS_FILE`, `_TEST_SETTINGS` **до** импорта `app` (импорт `database.py` создаёт engine на import). Не переставлять импорты; `_app_config` грузится через importlib.
- `pythonpath=['src']`, `asyncio_mode='auto'`; `pytest-asyncio` 1.5 (fixture loop scope по умолчанию — function).
- Тестовая модель SFW может брать `/tmp/models/SmilingWolf_wd-vit-tagger-v3`; при отсутствии/битом файле тесты `sfw_classify` зависят от сети/кэша — не считать это поломкой кода.

## CONVENTIONS / ANTI-PATTERNS
- Не ослаблять/удалять тесты ради зелёного; контрактные тесты (читают CSS/исходники) обновлять только при осознанном изменении контракта.
- `tests/conftest.py` порядок импортов sacred; не менять `addopts` ради обхода проблем.
- Alembic head-pinning: тесты схемы проверяют HEAD (сейчас `f1a7c3d90e42`); новая ревизия требует обновления пина.
- Не подменять `get_async_session` в `_misc`, если вызов ушёл в `setup_ops` (см. `test_setup_public_deployment_persists_consistent_flag` — патчить реальный модуль).
