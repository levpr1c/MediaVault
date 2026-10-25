# src/plugins/ — загрузчик плагинов и AST-гард

## ОБЗОР
3 `.py` в git / 725 LOC, 0 подкаталогов (`git ls-files`). `src/` — корень путей (`package = false`),
значит `plugins` на ВЕРХНЕМ уровне: `from plugins import PluginManager` (`app/plugins.py:27`), вызывается из
`create_app` через `src/app/plugins.py` (`app/__init__.py:448-449`).

```
src/plugins/                      # 3 tracked .py / 725 LOC (git ls-files)
├── __init__.py                   # 236 — PluginManager (discovery, guard call, exec)
├── interface.py                  # 151 — BasePlugin ABC + the plugin.json schema
└── security.py                   # 338 — AST filter + SHA-256 manifest
```

## МОДЕЛЬ ДОВЕРИЯ — ЧИТАЙТЕ ПЕРЕД ЛЮБОЙ ПРАВКОЙ ЗДЕСЬ

- Плагин — произвольный Python, исполняемый **in-process**: тот же uid, та же память, тот же SQLite-файл, что у
  MediaVault. Это не младший актёр, это само приложение. **ДОВЕРЕННЫЙ КОД — никогда не называйте этот
  гард защитной сеткой.**
- **AST-фильтр — ФИЛЬТР, А НЕ ПЕСОЧНИЦА** (`security.py:13-14`). Он отказывает опасным ИМЕНАМ, которые
  видит; то, что статически не разрешается, становится warning, который логируется, затем игнорируется.
- `initialize(app)` (`interface.py:65`) передаёт ЖИВОЙ объект `FastAPI`: плагин может добавить
  роуты и мидлвари (демаскируя `_SecurityHeadersMiddleware`) и прочитать `app.state.settings`
  вместе с его кредами. Гард это не инспектирует.
- Только на старте, по `plugin.py` плюс каждому соседнему `.py`: без runtime-надзора, без
  syscall-фильтра, без лимита памяти. TOFU значит, что любой, кто может писать в `settings.json` или папку плагинов,
  удалит запись `plugins_hashes` и сбросит доверие (`app/plugins.py:54-58`).

## ГДЕ ИСКАТЬ

| Ищем | Где |
|---|---|
| Гард гоняется по каждому `*.py`; жёсткие нарушения отказывают в exec | `__init__.py:105-113`, отказ `:118-121` |
| Разрешённые корни = корни вызывающего (`app/plugins.py:39`, `:77-95`) + собственная папка плагина | `__init__.py:102` |
| Папка плагинов `{DB_DIR}/plugins` · opt-in + TOFU-гейт | `app/plugins.py:32`, `:46-58` |
| Наборы блокировки: вызовы · атрибуты · значения getattr · файловые операции · import-листья | `security.py:49`, `:64`, `:70`, `:83`, `:99` |
| Import allow-list · `_path_allowed` · `scan_plugin_source` → `(hard, warnings)` | `security.py:29`, `:43`, `:210-216`, `:292-320` |
| ABC `BasePlugin` (3 абстрактных + 5 опциональных) · контракт `plugin.json` | `interface.py:55`, `:8-48` |

## СОГЛАШЕНИЯ

- Логирование через санкционированный фасад `log_*` (`__init__.py:15`); два других модуля не логируют ничего.
  Новый код плагинов кладите в папку плагинов: это загрузчик, а не хост плагинов.
- Держите `scan_plugin_source` чистым `source -> (hard, warnings)` — `tests/test_plugins_security.py`
  вызывает его напрямую. Он проверяет файлы, а не поведение: алиасы разрешаются (`:149-163`), но пути
  только литеральные (`:166`).

## АНТИ-ПАТТЕРНЫ (ЭТОТ ПРОЕКТ)

- **Никогда** не вызывайте `PluginManager.load_all()` (`__init__.py:173`): ноль вызывающих на весь репо, и он
  обходит ОБА гейта — opt-in и SHA-256 проверку, потому что те живут в вызывающем
  (`app/plugins.py:46-58`), а не в загрузчике. `unload_all()` (`:232`) тоже мёртв, а гейт
  по умолчанию ВЫКЛ (`:46`) и должен таким оставаться.
- **Никогда** не расширяйте набор блокировки в надежде закрыть дыру. `getattr(o, 'ev' + 'al')`,
  `bytes.fromhex(...)`, `type.__getattribute__` проходят мимо всех пяти наборов call/attr/import. Помогла бы только
  песочница на subprocess, и её нет. То же для import allow-list: `subprocess`,
  `ctypes`, `importlib`, `pickle`, `marshal`, `dis`, `sqlite3`, `builtins` исключены сознательно
  (`security.py:25-28`) и должны такими оставаться.
- **Никогда** не считайте расхождение хэша восстановимым. Toggle-эндпоинт (`routes/admin.py:627`)
  пишет только `plugins_enabled`, и ничто никогда не чистит запись `plugins_hashes`, значит отредактированный
  плагин нельзя снова включить без ручной правки `settings.json`.
- **Никогда** не передавайте плагину что-либо уже живого `app` — ломает регистрацию роутов.

## КОМАНДЫ
```bash
uv run pytest tests/test_plugins_security.py -v   # 6 tests, the guard's only net; ruff lints tests/ only
```

## ЗАМЕТКИ

- Состояние оседает на `app.state.plugins_loaded` / `plugin_manager` (`app/plugins.py:73-74`), пред-засеяно
  в `None`/`{}` на `app/__init__.py:376-377`. Один широкий `except Exception` (`app/plugins.py:70`)
  значит, что сломанный плагин никогда не валит загрузку, только логирует. `sys.modules[f"plugins.{name}"]` (`__init__.py:124`)
  никогда не удаляется, значит same-process reload оставляет старый модуль затенённым.
