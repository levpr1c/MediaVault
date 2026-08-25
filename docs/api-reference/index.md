# API Reference

Автогенерация документации из docstring'ов Python-кода через **mkdocstrings**.

> ⚠️ **Статус:** раздел создан, наполнение — по мере добавления `:::`-директив. См. TODO в `docs/AGENTS.md`.

## Галерея: `GET /api/gallery`

Серверная пагинация и поиск для галереи MediaVault. Реализация: `src/app/routes/media.py` (`api_gallery`).

### Параметры запроса

| Параметр | Тип | По умолчанию | Описание |
|---|---|---|---|
| `page` | int | `1` | Номер страницы, начиная с 1. Не-integer или `< 1` → `400` |
| `per_page` | int | `0` | Элементов на страницу. Значения больше `200` обрезаются до `200`. `0` (и отрицательные) — legacy-режим «отдать всё», **deprecated** |
| `q` | string | — | Регистронезависимая подстрока по имени файла **или** тегам |
| `untagged` | bool | `false` | `true`/`1`/`yes` — только файлы без реальных тегов (мета-теги и аспект-теги не считаются) |
| `sort` | string | `name` | `name` (по алфавиту, без регистра), `newest` (свежие по mtime), `oldest` (старые по mtime). Неизвестное значение → fallback `name` |
| `from_date`, `to_date` | int | — | Фильтр по mtime (unix-время) |
| `folder` | string | — | Одна папка: `gallery`, `comics`, `downloads` |
| `folders` | string | — | Список через запятую, например `gallery,downloads` |

### Ответ

```json
{
  "files": [
    {"path": "...", "name": "...", "tags": "tag1 tag2", "type": "photo",
     "width": 1920, "height": 1080, "mtime": 1730000000, "fetched": true}
  ],
  "categories": {"artist": "#e91e63", "...": "..."},
  "total": 1234,
  "page": 2,
  "pages": 7,
  "per_page": 200,
  "media_dir_set": true,
  "folder_counts": {"gallery": 900, "comics": 200, "downloads": 134},
  "current_folder": "all"
}
```

- `pages = ceil(total / per_page)`; в legacy-режиме (`per_page=0`) всегда `1`.
- Все прежние ключи ответа сохранены — старые клиенты продолжают работать.

## Комиксы: загрузка файлов и структура

Новые эндпоинты для работы со страницами комиксов. Реализация: `src/app/routes/comics.py`. Все требуют права `comics-edit`.

### `POST /api/comics/upload-file`

Загрузка одного изображения для комикса.

- **Запрос:** `multipart/form-data`, поле `file`.
- **Ограничения:** расширения `.jpg/.jpeg/.png/.webp/.gif`; размер до 20 МБ.
- **Безопасность:** имя файла приводится к basename (защита от path traversal); файл пишется внутрь `media_dir` с доказательством контейнмента через `_safe_media_path`; к имени добавляется уникальный суффикс.
- **Ответ:** `{"path": "Comics/uploads/name_a1b2c3d4.png", "name": "name.png"}`
- **Ошибки:** `disallowed_extension`, `file_too_large`, `write_failed`.

### `POST /api/comics/import-cbz`

Импорт `.cbz`-архива: изображения распаковываются в `cbz-import/<имя архива>/`.

- **Запрос:** `multipart/form-data`, поле `file` (только `.cbz`).
- **Лимиты:** не более 500 записей, суммарно 200 МБ в распакованном виде, 20 МБ на запись.
- **Безопасность:** абсолютные пути, сегменты `..` и symlink-записи отклоняют **весь** архив (`unsafe_entry`/`symlink_entry`); каждая запись проходит ту же проверку контейнмента. Порядок страниц — естественная сортировка имён (`p2` раньше `p10`).
- **Ответ:** `{"paths": ["cbz-import/foo/001.jpg", "..."]}`
- **Ошибки:** `not_a_cbz`, `archive_too_large`, `bad_archive`, `too_many_entries`, `entry_too_large`, `unsafe_entry`, `symlink_entry`, `write_failed`.

### `POST /api/comics/{comic_id}/split`

Разделение комикса: страницы с номера `at_page` переезжают в новый комикс `<название> (II)`.

- **Запрос:** `{"at_page": 5}` — целое, `2 ≤ at_page ≤ число страниц`.
- **Гарантии:** id строк страниц сохраняются по обе стороны; нумерация уплотняется в `1..N` у каждого; обложка нового комикса — первая переехавшая страница.
- **Ответ:** `{"ok": true, "first_id": 1, "second_id": 7, "title": "Foo (II)", "moved": 12}`
- **Ошибки:** `not_found` (404), `invalid_split_point`.

### `POST /api/comics/merge`

Слияние двух комиксов: страницы `b` дописываются после страниц `a` (с перенумерацией), комикс `b` удаляется.

- **Запрос:** `{"ids": [a, b]}` — ровно два разных целых id.
- **Ответ:** `{"ok": true, "id": a, "title": "...", "page_count": 42}`
- **Ошибки:** `source_not_found`, `target_not_found` (404), `cannot merge a comic into itself`.

### Стабильность id при обновлении

`POST /api/comics/update` сравнивает присланный список путей с существующими страницами по `file_path`: существующие пути **сохраняют свой id** (меняется только номер страницы), удалённые строки удаляются, новые вставляются. Переупорядочивание не пересоздаёт записи.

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

15 APIRouter'ов. Примеры директив:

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
::: src.app.routes.tag_aliases
::: src.app.routes.metrics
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
