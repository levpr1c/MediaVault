# tests/ — PYTEST SUITE (backend)

> Дочерний root AGENTS.md — ruff/pytest конфиг там, не дублировать. Vue-тесты отдельно: static/vue/src/__tests__ (vitest) + static/vue/tests/e2e (playwright).

## OVERVIEW
35 файлов, ~269 тест-функций, ПЛОСКАЯ структура. FastAPI **TestClient**; `asyncio_mode="auto"` — декораторов @pytest.mark.asyncio НЕТ. Импорты `from app import ...` без src.-префикса (`pythonpath=["src"]`). Докстринги кодируют историю инцидентов + теги задач (T/Metis/C/D/B-numbers) — НЕ стирать.

## SACRED IMPORT ORDER (conftest.py) — НЕ ПЕРЕСТАВЛЯТЬ
Всё на уровне модуля, до любых `from app import ...`:
1. tempfile: mkstemp → БД-путь; mkdtemp → settings-dir; mkdtemp('mv_media_') + thumbs/ → media_dir.
2. importlib `spec_from_file_location('app.config', ...)` — грузит config.py САМ по себе, регистрирует в sys.modules под ОБОИМИ именами `app.config` и `src.app.config`.
3. Патч `_DB_PATH/_DB_DIR/SETTINGS_DIR/SETTINGS_FILE` — ДО импорта app (database.py биндит _DB_PATH и создаёт async_engine на импорте).
4. Только теперь: pytest, TestClient, create_app → `_app = create_app(...)` МОДУЛЬНЫЙ, общий для всех тестов (тесты НЕ изолированы!).
5. Alembic bootstrap: `get_main_option('script_location')` прочитать ДО `config_file_name = None` (чтение мемоизируется; иначе env.py fileConfig задизейблит логгеры → ломает caplog).
6. Raw sqlite3 INSERT admin/admin123 role=admin (в обход app.database) + `_invalidate_users_cache()`; atexit-cleanup.

## FIXTURES
| Fixture | Что даёт |
|---------|----------|
| app | общий _app |
| client | TestClient без авторизации (контекст-менеджер триггерит lifespan) |
| auth_client | client + POST /api/login admin/**admin123** |
| user_client | обычный юзер regular/pass123 |

Локальные: test_security_fixes (media_dir/empty_settings/media_settings); test_nhentai_search_tags (install_transport — httpx.MockTransport + monkeypatch-фабрика).

## MOCKING
НЕТ unittest.mock/respx/pytest-httpx. Сеть ЗАПРЕЩЕНА. HTTP фейкается `httpx.MockTransport` + `monkeypatch.setattr(httpx,'AsyncClient',factory)`; хендлеры диспатчат по request.url.path; свежий клиент на вызов.

## FILE MAP (35)
| Группа | Файлы (тестов) |
|--------|----------------|
| Security/access | security_fixes 42 (пара к routes/media.py), permissions 29 (8 perms), setup 9 (D5 /setup), account 6, admin_swap 4, settings_user_access 1 |
| Миграции/config | migrations 3, role_migration 8 (D7), run_bind 8 (B1 deployment), effects_level 8 (B1), template_theme 2 (C5 data-theme) |
| JoyReactor | joyreactor_urls 22, joyreactor_html 13, download_joyreactor 10 |
| Метрики | metrics_endpoint 7, metrics 5, metrics_api 5, metrics_history 5, metrics_analytics 5, metrics_snapshot_values 2, settings_metrics 4 |
| Контент/теги | tag_aliases 10 (B2), comics_routes 12 (B1), content_search_tags 4, nhentai_search_tags 5, nhentai_gallery 3, comics_thumbnail_urls 1 |
| DB/инфра | db_import_safety 4, db_import_upload 1, dead_routes 5 (C6), media_referer 6, smoke 12, settings_page_render 1, admin_vue_sources 3, tagfetch_check_status 4 ⚠ |

## COMMANDS
```bash
uv run pytest tests/ -v                        # coverage ВСЕГДА on (addopts --cov=src term-missing)
uv run pytest tests/test_security_fixes.py -v  # регресс security-баундари
uv run ruff check tests/                       # CI scope
```

## NOTES
- Покрытие ~37%: худшие — routes/tagfetch.py 10%, services/workers.py + tag_extractor.py 0%, tag_resolver 13%, PluginManager 18%.
- ⚠ 4 падающих теста в test_tagfetch_check_status.py (pre-existing на момент генерации).
