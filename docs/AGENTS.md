# docs/AGENTS.md

## OVERVIEW
MkDocs Material, RU-first. Конфиг: `docs/mkdocs.yml`; `docs_dir: "."`, `site_dir: ../site` — собирать из корня репозитория:
`uv run mkdocs serve -f docs/mkdocs.yml` / `uv run mkdocs build -f docs/mkdocs.yml`.
CI (`docs.yml`) пересобирает сайт на изменения `docs/**`.

## WHERE TO LOOK
- `mkdocs.yml` — nav/plugins/тема.
- `user-guide/`, `developer-guide/`, `admin-guide/` — пользовательская и техническая документация.
- `gallery-vue-qa-sweep.md` и прочие исторические заметки — прошлые проходы; не считать текущим контрактом.
- `user-guide/plugins.md` и `developer-guide/plugins-dev.md` — **исторические** страницы удалённой плагинной системы (помечены «УДАЛЕНО»), не описывают живой код.

## CONVENTIONS
- Русский язык по умолчанию; правки кода и docs в одном коммите.
- Ссылки на файлы/классы проверять по текущему дереву; удалённые `static/legacy`, `templates/base.html`, `desing*.md`, `plugins/` не документировать как живые.

## ANTI-PATTERNS
- Не возвращать удалённые разделы документации о плагинах как актуальные.
- Не запускать mkdocs из `docs/` (сломается относительный `docs_dir`/`site_dir`).
