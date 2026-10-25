# src/app/routes/comics/ — сабпакет каталога комиксов

## ОБЗОР
5 `.py` в git / 885 LOC, 0 подкаталогов, 16 декораторов эндпоинтов (`git ls-files` + `grep -c`). СУБПАКЕТ:
`__init__.py` строит один `comics_router` и ре-инклюдит три голых `router = APIRouter()`.
`src/app/routes/AGENTS.md` насчитывает 17 роутеров верхнего уровня и никогда не упоминает эти три.

```
src/app/routes/comics/            # 5 tracked .py / 885 LOC (git ls-files)
├── __init__.py                   # 153 — comics_router + upload-file + import-cbz
├── crud.py                       # 319 — 8 endpoints: search/list/add/delete/get/update/split/merge
├── tags.py                       # 217 — 4 endpoints: page tag/untag, comic tags, reorder
├── metadata.py                   # 148 — 2 endpoints: metadata-export / metadata-import
└── common.py                     #  48 — 0 endpoints: settings wrappers + filename/caps helpers
```

## ГДЕ ИСКАТЬ

| Ищем | Где |
|---|---|
| Каталог: `search` · `list` · `get` · `add` · `delete` · `update` · `split` · `merge` | `crud.py:26`, `:53`, `:128`, `:77`, `:111`, `:161`, `:213`, `:269` |
| Тег/антег страницы · теги комикса · переупорядочивание страниц | `tags.py:32`, `:120`, `:162`, `:183` |
| Сборка роутера + швы · `/upload-file` · `/import-cbz` · `_secure_write_bytes` | `__init__.py:42-45`, `:74`, `:102`, `:48-71` |
| Лимиты загрузки (20 MB/img · 500 записей · 200 MB · 20 MB/запись) · схемы · ORM-пути | `config.py:152-155`, `schemas.py:90-124`, `models.py:218`, `:251` |

## СВОИ ТАБЛИЦЫ, СВОЙ ПУТЬ ЗАПРОСА

- Каталог использует `comics` + `comic_pages` и **никогда** не идёт через
  `services/media_gallery.query_gallery`: сырой `sqlalchemy.text()` + явный коммит, без ORM-запросов.
- `cover` — СТРОКА ПУТИ, не URL. `cover_path` nullable, поэтому `search` и `list` каждый гоняют
  коррелярованный подзапрос для страницы 1 и откатываются к нему: `crud.py:36` → `:46`, `:60` → `:68`.
  `POST /api/comics/get` НЕ откатывается — возвращает `cover_path` дословно (`crud.py:154`).
- **Ни width/height нигде в комиксной форме.** Ни у одной таблицы нет колонки размеров, и ни одна
  схема в `schemas.py:90-124` её не несёт. **НО** comic-страницы — заодно обычные строки `files` С
  реальными размерами: первая разметка страницы вставляет её через `get_image_dimensions()`
  (`tags.py:79-88`). Так что `GET /api/gallery?folder=comics` УЧИТЫВАЕТ размеры; комиксный API — нет.
- `folder=comics` разрешается по PATH LIKE, никогда по `folder_type` (`media_helpers.py:132-141`):
  `path LIKE '<comics_dir>/%' OR path LIKE '<downloads_dir>/nhentai/%'`.

- Читатель платит за это: `static/vue/src/shared/viewer/ComicViewer.vue` (710 LOC, кросс-билд) не имеет
  ни одного `aspect-ratio` и ни одного `naturalWidth`; страницы — `max-width: 100%; height: auto`
  (`:371-378`, `:455-462`, `:544-551`), а `components/LightboxManga.vue` ждёт `img.onload` для
  КАЖДОЙ страницы разворота перед перелистыванием (`:160`, `:170`, `:175`, через
  `shared/viewer/spreadLayout.ts:30`). Именно этот CLS уберёт пейлоад с размерами.
  `window.innerWidth` запрещён, так что не «чините» сниффингом ширин.

## СОГЛАШЕНИЯ

- Саб-роутеры названы `router`; публичный строит только `__init__.py`, значит новый эндпоинт — это
  декоратор в сабмодуле, а не четвёртый `include_router`. Все хендлеры `async def`, сессия
  + `text(...)` + явный коммит.
- Авторизация только через `Depends`: `require_admin` (crud add/delete/update, весь tags, оба
  metadata-эндпоинта), `require_auth` (search/list/get), `require_permission('comics-edit')` (split, merge,
  оба upload-роута). Никаких sync-тел `_admin_required(request)` здесь.
- Тела читаются сырыми (`await request.json()`) и валидируются руками; `bool` отвергается там, где
  нужен `int` (`crud.py:224`, `:277`), поскольку `isinstance(True, int)`. `common.py` и `__init__.py`
  держат швы на уровне модуля, чтобы тесты могли патчить `_settings` и лимиты `_CBZ_*`.

## АНТИ-ПАТТЕРНЫ (ЭТОТ ПРОЕКТ)

- **Никогда** не гоняйте комиксный запрос через `query_gallery`, и никогда не добавляйте колонку в
  `comics` / `comic_pages` без Alembic-ревизии. Alembic — единственный владелец схемы; никакого ручного DDL.
- **Никогда** не пропускайте `_secure_write_bytes` для новой записи. Он пишет, доказывает
  containment через `_safe_media_path`, затем УДАЛЯЕТ файл, если доказательство не прошло (`__init__.py:66-70`).
- **Не считайте пути страниц из БД безопасными.** `POST /api/comics/add` вставляет `paths` из тела
  без проверки traversal или containment (`crud.py:83`); санилизируют только upload-роуты.
  `metadata-export` затем пишет `metadata.json` в папку, выведенную из этого пути (`metadata.py:79-81`).
- **Никогда** не используйте f-string SQL из `metadata.py:64-68` как шаблон: он интерполирует только
  ИМЕНА сгенерированных плейсхолдеров `:t0…`, значения остаются bound, а выведенное из пользователя
  ИМЯ — уже инъекция.
- **Никогда** не добавляйте `sync def`-хендлер и per-route try/except, рендерящий HTML; ошибками
  владеют два глобальных обработчика в `app/__init__.py`. А `crud.py:89` — мёртвый код: удалить или использовать.

## КОМАНДЫ
```bash
uv run pytest tests/ -k comics -v   # 4 comics test files; ruff lints tests/ only, src/ is not gated
```

## ЗАМЕТКИ

- `__init__.py:5-9`: upload-роуты, `_secure_write_bytes` и имена `_CBZ_*`/`_COMICS_IMAGE_EXTS`
  должны оставаться разрешимыми из глобсов `__init__` в момент запроса — именно это патчат тесты.
- CBZ-импорт отвергает ВЕСЬ архив на одной плохой записи — абсолютный путь, буква диска, `..` или
  symlink-запись (`__init__.py:135-140`). Частичное извлечение враждебного архива хуже.
- `import-cbz` пишет в `cbz-import/<stem>/` (`:148`), `upload-file` — в `<comics_dir>/uploads/`
  (`:94`). `metadata-export` возвращает `{path}` или `{metadata}` (`metadata.py:83-84`); обрабатывайте оба.
- Замер 2026-10-03 на грязном дереве, на `7704f5d`; счётчики по `git ls-files`.
