# tests/ — PYTEST SUITE (Python backend)

> CHILD of root AGENTS.md — ruff/pytest config живёт там, сюда не дублировать.
> Vue-тесты ОТДЕЛЬНЫ: `static/vue/src/__tests__/` (vitest) + `static/vue/tests/e2e/` (playwright) — см. `static/vue/AGENTS.md`.

## OVERVIEW
21 файл + `conftest.py` + `__init__.py` (пустой), ПЛОСКАЯ структура (без поддиректорий), ~164 test-функции.
Backend: FastAPI **TestClient** (НЕ Flask). `asyncio_mode = "auto"` — декораторов `@pytest.mark.asyncio` НЕТ. Импорты `from app import ...` / `from backends...` (без `src.`-префикса) — задаётся `pythonpath=["src"]` в root pyproject.
Докстринги кодируют историю инцидентов + теги задач (Metis/T-numbers).

## THE SACRED IMPORT ORDER (conftest.py) — #1 конвенция, НЕ ПЕРЕСТАВЛЯТЬ
Всё на уровне ИМПОРТА модуля (не в фикстурах), до любых `from app import ...`:
1. `tempfile.mkstemp` → временный путь БД.
2. `mkdtemp` → временный каталог настроек.
3. `mkdtemp(prefix='mv_media_')` + `thumbs/` → временный media_dir (Metis M7).
4. `importlib.util.spec_from_file_location('app.config', src/app/config.py)` — грузит config.py САМ по себе и регистрирует в `sys.modules` под ОБОИМИ именами: `app.config` и `src.app.config`.
5. Патч `_DB_PATH`/`_DB_DIR`/`SETTINGS_DIR`/`SETTINGS_FILE` — ДО импорта `app` (его `__init__` → `database.py` на модульном уровне биндит `_DB_PATH` и создаёт async_engine).
6. Только теперь: `import pytest`, `TestClient`, `create_app`.
7. `_app = create_app(settings=_TEST_SETTINGS)` — модульный, ОБЩИЙ для всех тестов (тесты НЕ изолированы!).
8. Bootstrap БД: `alembic upgrade head` из `src/alembic.ini`. Трюк: `cfg.get_main_option('script_location')` читается ДО `cfg.config_file_name = None` (чтение мемоизируется; обнуление после — иначе env.py сделает `fileConfig` и задизейблит логгеры → ломает caplog-тесты).
9. Raw `sqlite3` INSERT: admin/admin123 role=admin (в обход app.database), затем `_invalidate_users_cache()`.
10. `atexit` cleanup: unlink БД + rmtree settings/media dirs.

## FIXTURES
| Fixture | Что даёт |
|---------|----------|
| `app` | общий `_app` (create_app с `_TEST_SETTINGS`) |
| `client` | TestClient-контекст-менеджер БЕЗ авторизации (триггерит lifespan) |
| `auth_client` | `client` + POST `/api/login` admin/admin123 |

Локальные (в самих тестах): `test_security_fixes.py` — `media_dir`/`empty_settings`/`media_settings`;
`test_nhentai_search_tags.py` — `install_transport` (httpx.MockTransport + monkeypatch-фабрика httpx.AsyncClient).

## MOCKING CONVENTIONS
- НЕТ `unittest.mock`/`respx`/`pytest-httpx`. Сеть в тестах ЗАПРЕЩЕНА (задокументировано).
- HTTP фейкается: `httpx.MockTransport` + `monkeypatch.setattr(httpx, 'AsyncClient', factory)`; хендлеры диспатчат по `request.url.path`.
- Свежий клиент на каждый вызов, т.к. api_raw использует `async with httpx.AsyncClient()`.

## TEST FILE TABLE (21)
| Файл | Тестов | Про что |
|------|-------:|---------|
| test_smoke | 9 | базовые страницы/эндпоинты |
| test_security_fixes | 47 | TDD-сьют path-traversal, ПАРА к `routes/media.py` (security boundary) |
| test_migrations | 3 | EXPECTED_TABLES=11; monkeypatch `sys.modules['app.config']._DB_PATH` |
| test_joyreactor_urls | 22 | разбор URL-ов joyreactor |
| test_joyreactor_html | 13 | парсинг HTML joyreactor |
| test_download_joyreactor | 10 | загрузка контента |
| test_metrics_endpoint | 7 | `/metrics`, dual-auth |
| test_media_referer | 6 | caplog, проверка referer |
| test_metrics | 5 | метрики |
| test_metrics_api | 5 | метрики API |
| test_metrics_history | 5 | история метрик |
| test_metrics_analytics | 5 | аналитика метрик |
| test_nhentai_search_tags | 5 | MockTransport-сеть nhentai |
| test_admin_swap | 4 | подмена admin |
| test_content_search_tags | 4 | теги content-search |
| test_settings_metrics | 4 | метрики настроек |
| test_admin_vue_sources | 3 | источники admin_vue |
| test_nhentai_gallery | 3 | галерея nhentai |
| test_metrics_snapshot_values | 2 | значения снапшота |
| test_settings_page_render | 1 | рендер страницы («throwaway») |
| test_settings_user_access | 1 | доступ пользователя к настройкам |

## COMMANDS
```bash
uv run pytest tests/ -v          # всё; coverage ВСЕГДА включён (addopts: --cov=src --cov-report=term-missing)
uv run pytest tests/test_security_fixes.py -v   # регресс security-баундари
uv run ruff check tests/         # CI-линт = ТОЛЬКО tests/ (E402 разрешён только в conftest)
```
Правила ruff/pytest/basedpyright — в root (pyproject), НЕ дублировать.
