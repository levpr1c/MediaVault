# tests/

## СФОП ФИКСТУР И ИЗОЛЯЦИЯ (2026-10-25, путь 2)

`tests/conftest.py`: `app` и `client` теперь `scope="session"` — один сервер на весь прогон. Без этого последовательный прогон занимает ~372 с (1129 стартов `lifespan`). С `scope="session"` и изоляцией (`reset_db_isolation`, `autouse`) ожидаемое время ~15–30 с последовательного прогона (время тестов без повторных `backup`/`upgrade`/`metrics-snapshot`).

`reset_db_isolation` (`tests/conftest.py:199-218`): `autouse`, `function`-скоп. После каждого теста чистит `file_tags`, `scan_history`, восстанавливает `admin` в `users`, сбрасывает `settings.json`. Это решает 10 из 12 зависимых от порядка падений (`test_auto_scan_*`, `test_security_fixes`). Оставшиеся 2 (`test_vault_settings_keys_accepted` — `cryptomator-cli` установлен; `test_w5_7_download_matrix` — изоляция `pipe` ещё дорабатывается) остаются детерминированными и чинятся отдельно.

**Дискриминация из AGENTS.md старой ревизии:** `tests/AGENTS.md` выше описывал замер на `7704f5d` (785/15, 154 с) для грязного дерева. Текущее дерево (`d24c926`, чистое) даёт **1129 passed / 12 failed / ~362 с** последовательного прогона. Эти цифры — разные состояния репо; при чтении этого файла указывай, какой замер цитируется.

## ОБЗОР

* сюита pytest бэкенда, плоская, без сабпакетов.
* **В git (`git ls-files tests/`) = 108 файлов / 21380 LOC: 106 `.py` (104 `test_*.py`) + этот файл + одна `.css`-фикстура.** Дерево закоммичено 2026-10-16, значит это равно содержимому диска — `git ls-files` и `find` согласны. До коммита та же строка читалась «62 файла / 11590 LOC, 46 `.py` НЕ В GIT» — это число вернётся, если дерево снова станет грязным. Любой замер, смешивающий оба состояния, неверен; называй, какое из них имеешь в виду.
* `tests/__init__.py` — 0 строк. `tests/conftest.py` — 183 строки.
* `tests/e2e/` содержит ТОЛЬКО `__fixtures__/home-freeze/portal.baseline.css`, ноль спеков. Настоящие спеки Playwright лежат в `static/vue/tests/e2e/`.
* `pyproject.toml:83-90`: `testpaths=["tests"]`, `pythonpath=["src"]`, `asyncio_mode="auto"`, `addopts="-v --tb=short --cov=src --cov-report=term-missing"`. Покрытие безусловно, `--no-cov` запрещён. `[tool.coverage.run]` исключает `src/run.py` и `src/alembic/*` (`pyproject.toml:95-98`). Импорты читаются как `from app import ...`.

## ПРАВИЛА

Жёсткие законы проекта (готовность фичи, тесты, врата, git, проза, замеры) живут в корневом
`AGENTS.md`, раздел «ЗАКОНЫ ПРОЕКТА». Он источник истины; здесь только устройство каталога.

Что это значит на практике для `tests/`:

- тест обязан падать до фикса и проходить после, оба прогона показываются;
- новая проверка ложится в существующий файл, новый файл — только под новую тему;
- сеть только через `httpx.MockTransport`, сброс БД только `DELETE` + `VACUUM`;
- последовательный прогон — истина; порядкозависимое падение чинят, а не записывают в известные;
- регрессией называют только то, что воспроизвелось после трёх прогонов базы на тихой машине.

## КОМАНДЫ

* `uv run pytest tests/ -q` последовательно, источник истины. **154 с** — замер 2026-10-03.
* `uv run pytest tests/ -q -n 8 -p xdist` параллельно. **70 с** — замер 2026-10-03.
* `uv run pytest --collect-only -q -o addopts=""` только счёт, без покрытия, 0.5 с: **собрано 1128**.
* xdist: каждый воркер покрытия съедает 300–500 МБ, значит на боксе 12C/14GB ограничивай воркеров восемью.

## БАЗОВЫЙ ЗАМЕР ПАДЕНИЙ (замер 2026-10-03, коммит 7704f5d, грязное дерево)

Последовательно: **785 passed / 15 failed / 800**, 154.01 с. `-n 8`: **795 passed / 5 failed / 800**, 70.40 с.

ДЕТЕРМИНИРОВАННЫЕ, 5. Падают в изоляции. НЕ гоняться за ними как за флейками:
* `tests/test_tagfetch_check_status.py`, все 4. `POST /api/check_status` стоит за `Depends(require_auth)` в `src/app/routes/tagfetch.py:101`; тесты пользуются неаутентифицированной фикстурой `client`, значит получают 401, и `assert resp.status_code == 200` взрывается. Подтверждено в изоляции: 4x `assert 401 == 200`.
* `tests/test_vault.py::test_vault_settings_keys_accepted`. `tests/test_vault.py:67` утверждает `st['cli_available'] is False`, но `cryptomator-cli` здесь УСТАНОВЛЕН. Подтверждено в изоляции: `assert True is False`.

ЗАВИСИМЫЕ ОТ ПОРЯДКА, 10, в изоляции проходят, падают только внутри полного прогона:
* `tests/test_security_fixes.py` thumbs x3: `test_thumbs_auth_ok`, `test_thumbs_unauth_denied`, `test_thumbs_zero_users_allowed` (FileNotFoundError, каталог thumbs ещё не заселён).
* `tests/test_auto_scan_folders.py` x3 (`test_auto_scan_filters_by_folder`, `test_auto_scan_empty_folders_walks_all`, `test_auto_scan_root_select_all_walks_all`) и `tests/test_auto_scan_excludes_managed_galleries.py` x3 (целиком): `{'error':'no media dir'}` из утёкшего `state.settings`.
* `tests/test_w5_7_download_matrix.py::test_device_pipe_open_for_user`: 423 Locked вместо 404.

Проверено 2026-10-03: эти 10 в изоляции проходят (`10 passed in 5.88s`), а 5 выше всё ещё падают (`5 failed in 2.18s`). Прогон `-n 8` в той сессии уронил ТОЛЬКО 5 детерминированных, значит набор, зависимый от порядка, под xdist НЕ воспроизвёлся. Стабильного счёта xdist не жди. Единственный меняющийся падающий набор — зависимый от порядка; всё вне него — настоящая регрессия.

## СВЯЩЕННЫЙ ПОРЯДОК в conftest.py

`src/app/database.py:57-61` строит async-движок на этапе ИМПОРТА (`async_engine = create_async_engine(_build_async_db_url(), ...)`), значит пути надо патчить ДО любого импорта `app`. Переставишь — привязка движка ломается; сюита краснеет. `pyproject.toml:73` `per-file-ignores = {"tests/conftest.py" = ["E402"]}` существует ровно ради разрешения этого.
1. `:31-32` временная БД через `tempfile.mkstemp`, `:34` каталог настроек через `tempfile.mkdtemp`.
2. `:37-44` `importlib.util.spec_from_file_location` грузит `src/app/config.py` НАПРЯМУЮ, минуя `app.__init__`, и регистрируется и КАК `sys.modules['app.config']`, и КАК `sys.modules['src.app.config']`.
3. `:47-50` патч `_DB_PATH`, `_DB_DIR`, `SETTINGS_DIR`, `SETTINGS_FILE`.
4. `:58-59` временный `media_dir` плюс `thumbs/`.
5. `:67-68` только ТЕПЕРЬ `from app import create_app`; `:70-87` один модульный `_app = create_app(settings=_TEST_SETTINGS)`.
6. `:95-101` Alembic `upgrade head` (читает `script_location` до обнуления `config_file_name`); `:104-110` сырой INSERT `admin`/`admin123` через `sqlite3`; `:113` `_invalidate_users_cache()`.

## ФИКСТУРЫ

* `app` (`:137`), `client` (`:143`, без аутентификации), `auth_client` (`:150`, admin/admin123), `user_client` (`:160`, `regular`/`pass123`).
* ОДИН общий `_app` и ОДНА временная БД на весь прогон. Тесты НЕ изолированы. Мутируешь `state.settings` — сохрани/верни; именно эта утечка вызывает падения auto_scan. `admin`/`admin123` — сид из сырого SQL во временную БД, а НЕ кред живой БД для e2e.

## ГДЕ ИСКАТЬ

| Файл | Тестов | Покрывает |
|---|---|---|
| `test_unauthorized_access.py` | 85 | Прибивает статик-эллоу-лист: `/static/css/base.css` и `/static/legacy/tagfetch/tagfetch.js` отдают 200, `/static/vue/src/main.ts` и `/static/lib/three.module.js` — 404 (сам файл удалён 2026-10-25, ассерт остаётся стражем против повторного монтирования `/static/lib`) |
| `test_security_fixes.py` | 65 | traversal в `_safe_media_path` (`src/app/config.py:291`), SSRF, аутентификация thumbs, TOCTOU, утечки ошибок, флаги сессионной куки, security-заголовки. Импортирует хелпер и `app.routes.media`: меняешь одно — меняй другое |
| `test_misc_remediation.py` | 18 | держит `test_settings_post_keeps_fromimport_references_live` (`:119`), регрессионный тест правки синка настроек на месте (`b7b37ff`) |
| `test_plugins_security.py` | 6 | AST-защита + SHA-256 манифест + дефолт opt-in. `test_single_instance_lock.py` (2 теста) пользуется только `tmp_path` и никогда не поднимает сервер |

## ФИКСАЦИЯ HEAD В ALEMBIC

Добавление ревизии поверх HEAD ломает 3 сюиты; они хардкодят id ревизий или число шагов.
* `tests/test_role_migration.py:25` `PREV_REV = '9129b98e22d4'`, используется в `:140`.
* `tests/test_perf_indexes.py:367` `command.downgrade(cfg, '-3')`, а в `:411` / `:419` утверждается `ver == '2b9efd46e0e3'` / `'9f2c4a1b7e3d'`.
* `tests/test_migration_source_site.py` держит пин `2b9efd46e0e3` / `9f2c4a1b7e3d` и делает даунгрейд `'-1'` в `:197`.
* `tests/test_migrations.py:82` — исключение: он вычисляет `get_current_head()` и выживает при новом head.

## КОНВЕНЦИИ

* `asyncio_mode=auto`, без марок и декораторов. HTTP-фейки: только `httpx.MockTransport` + `monkeypatch`. `unittest.mock`, `respx`, настоящий HTTP — всё ЗАПРЕЩЕНО. Сброс БД — `DELETE` + `VACUUM`, НИКОГДА `DROP TABLE`, он портит общую временную БД.
* СФОП ЛИНТА: CI (`.gitea/workflows/ci.yml:36`) гоняет `uv run ruff check tests/` и больше ничего. `pyproject.toml:56-79`: `line-length=120`, `select=["E","F","W","I","UP","B","SIM"]`, `ignore=["E501","B008","SIM108"]`, `quote-style="single"`. Замер 2026-10-16: `tests/` = **0 ошибок** (`All checks passed!`) — последние две с прошлого прохода держали под решение владельца и были исправлены в тот день через `ruff check tests/ --fix`: `F401` неиспользуемый `import json` в `tests/test_vault.py:7` и `W292` нет перевода строки в конце файла в `tests/test_auto_scanned_paths.py:105`. `ruff check src/` в CI НЕ входит и рапортует **127 ошибок**, значит гейтом не является.
* Зоны «сначала тесты», перед рефакторингом добавляй тест: удалённые загрузчики `src/app/services/tag_resolver.py` (`load_from_e621`, `load_from_danbooru`, `load_from_deepghs`), `src/app/services/tag_extractor.py`, цикл жизни `PluginManager` (его всегда стабят) и `src/app/tasks/{scan_full,scan_quick,tagfetch_gallery,content_search_manager,content_search_jr,tagfetch_comics_enrich}.py`. НЕ весь tasks/: `scan.py`, `scan_helpers.py`, `metrics_snapshot.py`, `find_originals.py`, `tagfetch_comics.py`, `content_search_dl_file.py`, `content_search_dl_manga.py` ПОКРЫТЫ. `workers.py` — НЕ зона «сначала тесты»: `tests/test_workers.py` — 9 тестов с замоканным `ProcessPoolExecutor`.

## АНТИ-ПАТТЕРНЫ

* Переставлять импорты `conftest.py`. Ломает привязку движка, вся сюита красная. Мутировать `state.settings` без восстановления — утечка в поздние тесты.
* `DROP TABLE` в фикстурах или тестах. `unittest.mock`, `respx`, настоящий сетевой доступ. Отключать покрытие ради скорости, `addopts` намеренный.
* Чинить 5 детерминированных падений мимоходом. Это не флейки, веди их отдельно. Добавление марок `asyncio` или плагинов — чистый шум.
* Ждать здесь живую БД или сюиту Playwright. Это `static/vue/tests/e2e/` (нужен живущий :5050 и аккаунт ЖИВОЙ БД; спеки расходятся в кредах между собой: `admin/admin` в `admin.spec.ts` против `admin/adminadmin` в `bento-matrix.spec.ts`). Никогда не переиспользовать кред фикстуры pytest `admin/admin123` против живой БД.