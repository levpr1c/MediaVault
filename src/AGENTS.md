# src/ — process entry, packaging boundary, schema

## STRUCTURE
`src/` не является Python-пакетом (`package = false`); приложение импортируется с `pythonpath=['src']`.
- `run.py` — вход **Granian** (не Uvicorn), один воркер, `flock` `{DB_DIR}/.mediavault.lock`, при занятости `SystemExit(2)`.
- `credential_store.py` — `KeyringStore` (SecretStorage на Linux) + plaintext fallback.
- `alembic.ini` + `alembic/` — владелец схемы; CLI требует `cwd=src/`. 18 ревизий, HEAD `f1a7c3d90e42` (`add_artist_feeds`).
- `app/` — `create_app`, роутеры, сервисы, задачи (см. `src/app/AGENTS.md`).
- `backends/` — источники: ApiRaw, JoyReactor, Yandere, Hentaichan (28 `.py` / 4 100 LOC).
- `sources/` — замороженный реестр источников (`get`, `is_comics`); плагинная система удалена.

## CONVENTIONS
- Новые модули — внутри существующих слоёв; не создавать `src/plugins/` заново.
- `src/` не входит в CI-ruff (lint-гейт только `tests/`); новые изменения всё равно проверять `uv run ruff check <file> --select F401,F811,F841`.
- Зависимости — `uv sync`; Python 3.13 (Docker `PYTHON_VERSION=3.13`), `requires-python >=3.11.5`.

## ANTI-PATTERNS
- Не ожидать `pip`-пакет `mediavault`: запуск через `uv run python src/run.py`.
- Не удалять `SecretStorage` из зависимостей (нужен keyring'у на Linux).
- Не возвращать удалённый `backends/http.py` — исходящий HTTP идёт через `transport.py`/`httpx`.
