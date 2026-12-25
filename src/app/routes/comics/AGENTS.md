# src/app/routes/comics/ — сабпакет каталога комиксов

- 5 модулей / 882 LOC: `__init__.py` (сборка `comics_router`), `common.py`, `crud.py`, `metadata.py`, `tags.py`.
- Страницы комиксов — строки `files` с `folder`/`folder_type` комиксов и заполненными `width`/`height`; специальные таблицы и метаданные — см. `metadata.py`/`crud.py`.
- Файлы SPA-оболочки: `/mediavault/comics`, `/mediavault/comics/`, `/mediavault/comics/:id` (роутер Vue), `/mediavault/comics/view` (редирект на SPA).
- Удалённые вещи, которые НЕ возвращать: `ComicsWizardView.vue`, импорт CBZ (`import-cbz`), плагинные источники комиксов.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Права: чтение — `require_permission('comics')`/`view`, запись метаданных — `require_permission('comics-edit')`/admin; не обходить общий gate.
- Пути к страницам проверять через `_safe_media_path`/containment, не собирать `os.path.join` вручную из пользовательского ввода.
- Теги страниц и комиксов синхронизировать с общими таблицами тегов; не создавать третью схему хранения.
