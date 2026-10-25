# src/ — вход в процесс, граница упаковки, схема

`src/` — НЕ импортируемый Python-пакет: `pyproject.toml:51` ставит `[tool.uv] package = false`.
Поэтому нет ни `src.__init__`, ни префикса `src.` нигде, а pytest добавляет этот каталог на путь
через `pythonpath = ["src"]` (`pyproject.toml:85`). Каждый импорт в дереве — `from app import ...`.
На этом уровне живут два файла и только эти два; всё остальное делегировано дочерним каталогам.

## СТРУКТУРА

```
src/                              # 104 tracked .py / 23114 LOC, 11 subdirs (git ls-files)
├── run.py                        # 116 — the only entry point: flock, bind, Granian, exit
├── credential_store.py           # 121 — KeyringStore + plaintext fallback, nothing else
├── alembic.ini                   # 149 — Alembic config, lives here on purpose (see below)
├── alembic/                      # 6 .py / 426 — the ONLY schema owner
├── app/                          # 80 .py / 19274 — factory, routes, services, tasks + plugins.py
├── backends/                     # 12 .py / 2344 — site API clients
└── plugins/                      # 3 .py / 725 — BasePlugin ABC + PluginManager + AST guard
```

## ГДЕ ИСКАТЬ

| Ищем | Где |
|---|---|
| `sys.path.insert()`, делающий `app` импортируемым из голого `python src/run.py` | `run.py:14` |
| docstring заявляет `workers=auto(cpu_count)` и рекламирует `--workers 4`: **оба пункта УСТАРЕЛИ** | `run.py:5`, `:7` |
| `--workers` разбирается, затем отбрасывается; `workers = 1` жёстко вменён | `run.py:81-82`, `:91-92` |
| `--port` по умолчанию 5050 · `--bind` по умолчанию из `settings['deployment']` | `run.py:74`, `:60-68`, `:94-96` |
| Эксклюзивный `flock` на `{DB_DIR}/.mediavault.lock`; `SystemExit(2)` при конфликте | `run.py:20`, `:100`, `:54` |
| Granian `Server('app:create_app', factory=True, workers=1)` | `run.py:106-115` |
| импорт `keyring` опционален (`_HAVE_KEYRING`); каждый метод глотает исключения | `credential_store.py:11-15`, `:33-37` |
| credential store использует санкционированный фасад `log_*`, а не stdlib `logging` | `credential_store.py:9` |
| `script_location = %(here)s/alembic` · `prepend_sys_path = .` | `alembic.ini:8`, `:21` |
| `sqlalchemy.url` — мёртвый placeholder, никогда не читается | `alembic.ini:89` |
| `package = false` · `pythonpath` · покрытие всегда включено | `pyproject.toml:51`, `:85`, `:90` |

## СОГЛАШЕНИЯ

- **Этот каталог владеет жизненным циклом процесса и больше ничем.** Здесь нет ни роутов, ни
  сервисов, ни SQL, ни ORM-моделей. Если правке нужен один из них, она идёт в дочерний каталог;
  у `app/` уже есть подкаталог под каждый вид работы.
- **`run.py` — единственный путь бутстрапа.** `app:create_app` передаётся в Granian как
  factory-строка, поэтому приложение конструируется внутри серверного воркера, а не при импорте `run.py`.
- **`alembic.ini` остаётся внутри `src/`.** `prepend_sys_path = .` разрешается относительно каталога
  самого ini, так что `python -c "import app"` работает только при cwd=`src/`. Перенос ini ломает CLI,
  не тронув ни одной миграции.
- **Учётные данные — opt-in укрепление, но не шифрование.** `KeyringStore` требует пакет `keyring`;
  без него любой секрет лежит открытым текстом в `settings.json`. `os.chmod 0600` на этом файле —
  best-effort и молча пропускается на не-POSIX.
- **Логирование: один конфиг, много поверхностей (P0, 2026-10-25).** Весь конфиг —
  `app/logging_setup.py`: `setup_logging(level)`, `granian_dictconfig()` для
  `Server(log_dictconfig=...)`, `get_logger(__name__)`, `set_level(level)`. Это единственный
  `dictConfig` в приложении; ничего не настраивается на импорте. Формат один для консоли и файла,
  уровень ставится на хендлерах. `app/helpers.py` — временный адаптер к `mediavault`-логгеру (без ANSI,
  без `log_request`), он удаляется в фазе P3, когда все вызовы перейдут на
  `log = get_logger(__name__)`; до тех пор импортировать `app.helpers` корректно.
  `backends/joyreactor/` всё ещё на stdlib `logger.*` (14 мест) и до P3 теряет `info`/`debug`,
  потому что его имена (`backends.joyreactor.*`) не висят на ветке `mediavault`.
  HTTP-запросы обслуживает `app/middleware_request.py`: одна строка `http.request` на запрос,
  `X-Request-ID` в ответе, id в contextvars — поэтому вложенные записи обработчика подхватывают его
  сами. Статика логируется на DEBUG.

## АНТИ-ПАТТЕРНЫ (ЭТОТ ПРОЕКТ)

- **Никогда** не добавляйте `src/__init__.py` и не ставьте `src` как пакет. `package = false` и
  идиома `from app import ...` держатся на том, что `src/` — простой корень путей.
- **Никогда** не давайте `--workers` подействовать. Два воркера откроют два движка на одном
  SQLite-файле и разойдутся в WAL-состоянии; `run.py:20-38` существует потому, что `:5050`
  допускает совместный биндинг через `SO_REUSEPORT`, и второй инстанс стартует молча. Lock-файл —
  гард, а число воркеров — смягчение.
- **Никогда** не трогайте `alembic.ini:89` и не добавляйте второй конфиг. Перенаправление БД для
  миграций идёт только через `MEDIAVAULT_ALEMBIC_DB_PATH` (см. `src/alembic/AGENTS.md`).
- **Никогда** не запускайте alembic CLI из корня репозитория: `cwd=src` с `-c alembic.ini`, а не
  `-c src/alembic.ini`. Полные правила схемы — в `src/alembic/AGENTS.md`.
- **Никогда** не меняйте порядок импортов в `tests/conftest.py`. `app/database.py` строит async-движок
  при импорте (`database.py:57-61`); conftest через `importlib` заранее регистрирует патченный
  `app.config` до любого импорта приложения, и эта последовательность несущая.
- **Никогда** не кладите секрет в код, env-переменную или новый store. Слоя шифрования, к которому
  можно что-то добавить, нет: секрет держит либо OS keyring, либо `settings.json`.

## КОМАНДЫ

```bash
uv run python src/run.py                 # :5050, exclusive flock, SystemExit(2) if already running
uv run python src/run.py --port 8080 --debug
cd src && uv run alembic -c alembic.ini upgrade head    # cwd=src, see src/alembic/AGENTS.md
uv run pytest tests/ -q                  # coverage is on by addopts; nothing forbids --no-cov
uv run ruff check tests/                 # CI lint scope is tests/ only, src/ is not gated
```

## ЗАМЕТКИ

- Приложение КОНФИГУРИРУЮТ только две env-переменные: `VAULT_PASSWORD`, читаемая один раз в
  `app/__init__.py:358`, и `MEDIAVAULT_ALEMBIC_DB_PATH`, читаемая в `alembic/env.py:23`. Универсального
  механизма конфигурации из них не получается — но и окружение процесса не изолировано: `app/config.py:98-100`
  чтит `NO_PROXY`/`no_proxy`, `app/services/thumbnail.py:71` читает `FONTCONFIG_PATH`, а
  `app/config.py:83` копирует весь `os.environ`.
- `run.py:5` и `run.py:7` документируют много-воркерный CLI, которого больше нет. Отбрасывание на
  `:91-92` — правда; если когда-нибудь снова включите воркеров, менять нужно и lock-логику, и docstring.
- В `credential_store.py` нет тест-видимого fallback-класса: plaintext-путь — просто «keyring
  отсутствует, читай `settings.json`». Считайте это тихим деградированием и никогда не полагайте,
  что секрет сохранён безопасно.
- `src/app/AGENTS.md`, `src/backends/AGENTS.md`, `src/app/routes/AGENTS.md` и два оставшихся файла
  `src/app/*` владеют своими каталогами. Вопросы схемы — к `src/alembic/AGENTS.md`, HTTP — к
  `src/app/routes/AGENTS.md`; ни то ни другое здесь не повторяется.
- Замер 2026-10-16 на `e7e60de` + 13 коммитов, закоммитивших грязное дерево (прошедший замер
  2026-10-02 цитировал `7704f5d`, отставая на 22 коммита). Рабочее дерево теперь чистое, так что эти
  счётчики — одновременно `git ls-files` И `find` — включая head-ревизию
  `alembic/versions/9f2c4a1b7e3d_add_source_site.py`, которая при первом замере была не в git и
  раньше исключалась из счёта.
- **Этот файл больше НЕ в .gitignore.** `.gitignore:53` перечисляет только `templates/AGENTS.md`;
  запись про `src/AGENTS.md` удалена 2026-10-03 (см. `.gitignore:50-51`), и этот файл теперь в git,
  как и его 18 родственных баз знаний. Правьте его на месте, как любую другую базу знаний.
