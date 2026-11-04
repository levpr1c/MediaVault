# Разработка плагинов

> **УДАЛЕНО (pass 2c, 2026-11-04).** Плагинная система вырезана из MediaVault: нет `src/plugins/`,
> нет `src/app/plugins.py`, нет загрузчика и AST-guard'а. Ни один плагин никогда не был установлен,
> поэтому вся ветка была мёртвой в продакшене, а реестр источников `src/sources/` заменяет
> плагинное дискавери. Эта страница оставлена как историческая справка — код ниже не запустится.

Плагины расширяют MediaVault. **Правило: код не упоминает конкретные плагины** — только универсальный API.

## Структура

```
src/plugins/
├── interface.py      # BasePlugin — базовый класс
└── __init__.py       # PluginManager — загрузка/управление
```

Плагины пользователя живут в `{DB_DIR}/plugins/` (по умолчанию `~/.local/share/MediaVault/plugins/`).

## BasePlugin — `src/plugins/interface.py`

```python
class BasePlugin:
    name: str          # техническое имя
    title: str         # отображаемое имя
    description: str   # описание
    version: str       # версия (опционально)
    author: str        # автор (опционально)

    def __init__(self):
        """Инициализация. Не выбрасывать исключения в конструкторе."""

    def on_start(self):
        """Хук: приложение стартует (плагин включён)."""

    def on_stop(self):
        """Хук: приложение останавливается / плагин выключается."""

    def on_scan(self, file_path: str):
        """Хук: файл просканирован."""
```

> Точный список хуков и сигнатур — в `src/plugins/interface.py`. Актуальный источник истины.

## PluginManager — `src/plugins/__init__.py`

- Сканирует `{DB_DIR}/plugins/` на наличие плагинов
- Загружает классы, наследующие `BasePlugin`
- Ведёт состояние вкл/выкл (в БД через `/api/admin/plugins`)
- Предоставляет список для админки

## API админки

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/admin/plugins` | Список плагинов, статусы, версии |
| POST | `/api/admin/plugins/reload` | Перезагрузить список плагинов |
| POST | `/api/admin/plugins/toggle` | Вкл/выкл конкретного плагина |

## Шаблон плагина

```python
# {DB_DIR}/plugins/my_plugin.py
from plugins.interface import BasePlugin

class MyPlugin(BasePlugin):
    name = "my_plugin"
    title = "Мой плагин"
    description = "Добавляет ..."
    version = "1.0.0"
    author = "MediaVault Contributors"

    def on_start(self):
        self._log("Плагин запущен")

    def on_scan(self, file_path: str):
        pass
```

## Тестирование плагина

- Модульные тесты: поднимай `PluginManager` с временным каталогом плагинов
- Интеграция: `tests/` — добавь тест на вызов хуков

---

**Смотри также:** [Плагины (пользователю)](../user-guide/plugins.md), [Архитектура](architecture.md).
