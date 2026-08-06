# tests/ — Pytest

**9 тест-файлов + conftest** | FastAPI TestClient (не Flask)

## Конвенции

- **conftest.py патчит пути ДО импорта app:** importlib загружает `config.py` напрямую,
  подменяет `_DB_PATH`/`_DB_DIR`/`SETTINGS_DIR`/`SETTINGS_FILE` на temp-файлы, и только
  потом импортирует `create_app()`. Критично — не менять порядок.
- **Фикстуры:** `app` (create_app с тестовым settings), `client` (TestClient без auth),
  `auth_client` (залогинен `admin`/`admin123`)
- **БД:** temp SQLite + bootstrap через `alembic upgrade head` (см. conftest) + admin-пользователь
- **asyncio_mode = "auto"** (pyproject) — async-тесты без декоратора
- **pythonpath = ["src"]** — импорт `from app import ...`

## Структура

| Файл | Покрытие |
|------|----------|
| conftest.py | Фикстуры, bootstrap БД |
| test_smoke.py | Smoke: страницы/API отвечают |
| test_content_search_tags.py | Content search + теги |
| test_media_referer.py | Referer для media |
| test_nhentai_gallery.py | NHentai gallery download |
| test_nhentai_search_tags.py | NHentai search tags |
| test_download_joyreactor.py | JoyReactor download |
| test_joyreactor_html.py | JoyReactor HTML parsing |
| test_joyreactor_urls.py | JoyReactor URL handling |

## Команды

```bash
uv run pytest tests/ -v          # все тесты
uv run ruff check tests/         # lint (только tests/, src/ исключён)
uv run ruff format tests/
```
