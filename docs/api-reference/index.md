# API Reference

Автогенерация документации из docstring'ов Python-кода через **mkdocstrings**.

> ⚠️ **Статус:** раздел создан, наполнение — по мере добавления `:::`-директив. См. TODO в `docs/AGENTS.md`.

## Пакеты

### `src.app`

```yaml
::: src.app
```

Основные модули:

- `src/app/__init__.py` — `create_app()` (app factory)
- `src/app/auth.py` — `require_auth()`, `require_admin()`
- `src/app/database.py` — `get_db()`, `get_async_session()`
- `src/app/state.py` — settings, scan_progress, кеши
- `src/app/config.py` — пути, `compute_md5()`
- `src/app/i18n.py` — `LOCALE` (EN/RU)
- `src/app/helpers.py` — `log_debug/info/error()`

### `src.app.routes`

13 APIRouter'ов. Примеры директив:

```yaml
::: src.app.routes.auth
::: src.app.routes.media
::: src.app.routes.tags
::: src.app.routes.comics
::: src.app.routes.admin
::: src.app.routes.admin_vue
::: src.app.routes.db_mgmt
::: src.app.routes.dedup
::: src.app.routes.misc
::: src.app.routes.pages
::: src.app.routes.realtime
::: src.app.routes.tagfetch
::: src.app.routes.content_search
```

### `src.app.services`

```yaml
::: src.app.services.booru_client
::: src.app.services.thumbnail
::: src.app.services.tag_resolver
```

### `src.app.models`

```yaml
::: src.app.models
```

### `src.backends`

```yaml
::: src.backends.api_raw
::: src.backends.joyreactor
```

### `src.plugins`

```yaml
::: src.plugins.interface
::: src.plugins
```

## Как добавлять

1. Открой `api-reference/index.md` (или создай под-страницу `api-reference/<module>.md`)
2. Добавь блок:

```markdown
## Название модуля

```yaml
::: src.app.<module>
    options:
      show_source: false
```
```

3. Добавь страницу в `nav:` в `docs/mkdocs.yml`
4. Проверь сборку: `uv run mkdocs build -f docs/mkdocs.yml`
