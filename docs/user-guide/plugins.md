# Плагины

> **УДАЛЕНО (pass 2c, 2026-11-04).** Плагинная система вырезана из MediaVault: нет `src/plugins/`,
> нет `src/app/plugins.py`, нет загрузчика и AST-guard'а. Ни один плагин никогда не был установлен,
> поэтому вся ветка была мёртвой в продакшене, а реестр источников `src/sources/` заменяет
> плагинное дискавери. Эта страница оставлена как историческая справка — код ниже не запустится.

Плагины расширяют функциональность MediaVault. Они живут в `{DB_DIR}/plugins/` (по умолчанию `~/.local/share/MediaVault/plugins/`).

## Что такое плагин

Плагин — это Python-класс, наследующий `BasePlugin` из `src/plugins/interface.py`. Он управляется `PluginManager` (`src/plugins/__init__.py`).

Правило проекта: **код не упоминает конкретные плагины** — только универсальный API.

## Как установить

1. Положи папку/файл плагина в `{DB_DIR}/plugins/`
2. В админке (`/admin/` → Плагины) нажми «Обновить список»
3. Включи плагин переключателем

## Как написать свой

Быстрый скелет:

```python
from plugins.interface import BasePlugin

class MyPlugin(BasePlugin):
    name = "my_plugin"
    title = "Мой плагин"
    description = "Что он делает"

    def __init__(self):
        super().__init__()

    def on_start(self):
        """Вызывается при старте приложения (если включён)."""
        pass

    def on_scan(self, file_path: str):
        """Вызывается для каждого файла при сканировании."""
        pass
```

Полный список хуков — в `src/plugins/interface.py` и [Руководстве разработчика плагинов](../developer-guide/plugins-dev.md).

## API админки

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/admin/plugins` | Список плагинов и статусов |
| POST | `/api/admin/plugins/...` | Включить/выключить/обновить |

---

**Смотри также:** [Руководство разработчика плагинов](../developer-guide/plugins-dev.md), [Админка](admin.md).
