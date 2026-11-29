# src/app/routes/comics/ — сабпакет каталога комиксов

## ОБЗОР
5 `.py` в git / 849 LOC, 0 подкаталогов, **13** декораторов эндпоинтов (`git ls-files` + `wc -l` +
`grep -c`, перезамерено 2026-11-29). СУБПАКЕТ: `__init__.py` строит один `comics_router` и
ре-инклюдит три голых `router = APIRouter()`. `src/app/routes/AGENTS.md` насчитывает 20 именованных
роутеров верхнего уровня и никогда не упоминает эти три.

```
src/app/routes/comics/            # 5 tracked .py / 849 LOC (git ls-files + wc -l, 2026-11-29)
├── __init__.py                   # 101 — comics_router + upload-file + _secure_write_bytes
├── crud.py                       # 301 — 7 endpoints: list/add/delete/get/update/split/merge
├── tags.py                       # 188 — 3 endpoints: страница tag/untag + теги комикса (reorder УДАЛЁН)
├── metadata.py                   # 217 — 2 endpoints: metadata-export / metadata-import
└── common.py                     #  42 — 0 endpoints: settings/safe-path wrappers + filename/caps helpers
```

**Каталог НЕ умеет `search`**: отдельного эндпоинта поиска нет, есть только `GET /api/comics/list`
(`crud.py:28`), а фильтрация/сортировка каталога — клиентская (`ComicsCatalogView.vue`).

## ГДЕ ИСКАТЬ

| Ищем | Где |
|---|---|
| Каталог: `list` · `get` · `add` · `delete` · `update` · `split` · `merge` | `crud.py:28`, `:104`, `:53`, `:87`, `:137`, `:189`, `:251` |
| Тег/антег страницы · теги комикса | `tags.py:33`, `:122`, `:165` |
| Сборка роутера + швы · `/upload-file` · `_secure_write_bytes` | `__init__.py:41-44`, `:76`, `:47-72` |
| Лимит загрузки (20 MB/img) · схемы комикса (БЕЗ размеров) · ORM-модели | `config.py:242`, `schemas.py:92-161`, `models.py:217`, `:246` |

## СВОИ ТАБЛИЦЫ, СВОЙ ПУТЬ ЗАПРОСА

- Каталог использует `comics` + `comic_pages` и **никогда** не идёт через
  `services/media_gallery.query_gallery`: сырой `sqlalchemy.text()` + явный коммит, без ORM-запросов.
- `cover` — СТРОКА ПУТИ, не URL. `cover_path` nullable, поэтому только `list` гоняет
  коррелярованный подзапрос за страницей 1 и откатывается к нему (`crud.py:35-36` → `:44-49`).
  `POST /api/comics/get` НЕ откатывается — отдаёт `comics.cover_path` дословно (`crud.py:128`,
  SELECT на `:115`), так что при NULL обложки `cover` приходит как `null`, без фолбэка на страницу 1.
- **Ни width/height нигде в комиксной форме.** Ни у одной таблицы нет колонки размеров, и ни одна
  схема в `schemas.py:92-161` её не несёт. **НО** comic-страницы — заодно обычные строки `files` С
  реальными размерами: первая разметка страницы вставляет её через `get_image_dimensions()`
  (`tags.py:82`, INSERT с `width, height` на `:84-88`). Так что `GET /api/gallery?folder=comics`
  УЧИТЫВАЕТ размеры; комиксный API — нет.
- `folder=comics` — это ось ИСТОЧНИКА (`_folder_sql_clause` `media_helpers.py:250-270` →
  `_comics_source_sql_clause` `:136-158`; id-шники из `sources.comics_source_ids()`), а не
  `folder_type` и не PATH LIKE. «Это страница комикса?» — другой вопрос, на него отвечает параметр
  `comics_scope` (`_comics_sql_clause` `:179-195`: ось источника **ИЛИ** членство в
  `comic_pages.file_path`), потому что 1251 живая комикс-страница лежит под
  `Downloads/HentaiChan/…` и `Downloads/JoyReactor/…` и по `source_site` комиксом не является.

- Читатель платит за это: `static/vue/src/shared/viewer/ComicViewer.vue` (**1991 LOC**, кросс-билд;
  было 710 — файл вырос вместе с мобильным/иммерсивным проходом 2026-11-29) не имеет ни одного
  `aspect-ratio` и ни одного `naturalWidth`; страницы — `max-width: 100%; height: auto`
  (`:1133-1136`, `:1149-1152`, `:1288`+), а `components/LightboxManga.vue` (446 LOC) ждёт `img.onload`
  для КАЖДОЙ страницы разворота перед перелистыванием (`:160`, `:170`, через
  `shared/viewer/spreadLayout.ts:30`). Именно этот CLS уберёт пейлоад с размерами.
  `window.innerWidth` запрещён, так что не «чините» сниффингом ширин.

## СОГЛАШЕНИЯ

- Саб-роутеры названы `router`; публичный строит только `__init__.py`, значит новый эндпоинт — это
  декоратор в сабмодуле, а не четвёртый `include_router`. Все хендлеры `async def`, сессия
  + `text(...)` + явный коммит.
- Авторизация только через `Depends`: `require_admin` (crud add/delete/update, все 3 тега, оба
  metadata-эндпоинта), `require_auth` (list/get), `require_permission('comics-edit')` (split, merge,
  upload-file). Никаких sync-тел `_admin_required(request)` здесь.
- Тела читаются сырыми (`await request.json()`) и валидируются руками; `bool` отвергается там, где
  нужен `int` (`crud.py:200` в `split`, `:259` в `merge`), поскольку `isinstance(True, int)`.
  `common.py` и `__init__.py` держат швы на уровне модуля, чтобы тесты могли патчить `_settings` и
  `_COMICS_UPLOAD_MAX_BYTES`.

## АНТИ-ПАТТЕРНЫ (ЭТОТ ПРОЕКТ)

- **Никогда** не гоняйте комиксный запрос через `query_gallery`, и никогда не добавляйте колонку в
  `comics` / `comic_pages` без Alembic-ревизии. Alembic — единственный владелец схемы; никакого ручного DDL.
- **Никогда** не пропускайте `_secure_write_bytes` для новой записи. Он пишет, доказывает
  containment через `_safe_media_path`, и если доказательство не прошло — **ПЕРЕНОСИТ файл в
  `<media_dir>/.mv-trash/` через `services.trash.trash_file(reason='containment_failed')`**
  (`__init__.py:47-72`, вызов на `:71`), возвращая `None`; файл остаётся на месте только если и
  корзина отказала (путь вне медиа-корня — двигать некуда). Прежняя редакция говорила «УДАЛЯЕТ файл»
  — это уже неверно.
- **Не считайте пути страниц из БД безопасными.** `POST /api/comics/add` вставляет `paths` из тела
  без проверки traversal или containment (`crud.py:66-72` — `comics`, `:75-82` — `comic_pages`);
  санилизируют только upload-роуты. `metadata-export` затем пишет `metadata.json` в папку,
  выведенную из пути первой страницы (`metadata.py:78-83`).
- **Никогда** не используйте f-string SQL из `metadata.py:64-68` как шаблон: он интерполирует только
  ИМЕНА сгенерированных плейсхолдеров `:t0…`, значения остаются bound, а выведенное из пользователя
  ИМЯ — уже инъекция.
- **Никогда** не добавляйте `sync def`-хендлер и per-route try/except, рендерящий HTML; ошибками
  владеют два глобальных обработчика в `app/__init__.py`. (Прежняя редакция указывала на «мёртвый код
  в `crud.py:89`» — этой строки больше нет: все семь функций `crud.py` зарегистрированы роутером.)

## КОМАНДЫ
```bash
uv run pytest tests/ -k comics -v   # 6 файлов по имени: test_comics_{routes,t21,thumbnail_urls,update_diff}, test_gallery_comics_folder, test_tagfetch_comics_remediation
```

## ЗАМЕТКИ

- `__init__.py:9-11`: upload-роут, `_secure_write_bytes` и имена `_COMICS_UPLOAD_MAX_BYTES`/`_COMICS_IMAGE_EXTS`
  должны оставаться разрешимыми из глобсов `__init__` в момент запроса — именно это патчат тесты.
- **`import-cbz` УДАЛЁН 2026-11-25** вместе с мастером комиксов (`ComicsWizardView.vue`) — wizard был
  единственным потребителем; ушли endpoint, схема `ImportCbzResult`, `_CBZ_*` и `_natural_key`.
- `upload-file` пишет в `<comics_dir>/uploads/` (`:96`). `metadata-export` возвращает `{path}` или
  `{metadata}` (`metadata.py:83-84`); обрабатывайте оба.
- Замер 2026-11-29 по `git ls-files` + `wc -l` на дереве, где грязная запись ровно одна (untracked
  `plugins/`). В дереве сегодня нет ни `search`, ни `reorder`, а `import-cbz` ушёл 2026-11-25 —
  отсюда 849 / 13 против 885 / 16 в замере `7704f5d` (2026-10-03).
