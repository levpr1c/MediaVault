# AGENTS.md: документация сайта (docs/)

## OVERVIEW
MkDocs + Material, `language: ru`, конфиг `docs/mkdocs.yml` (`docs_dir: .`, `site_dir: ../site`). Плагины: search, awesome-pages, section-index, macros (`config/commands.yml`), mkdocstrings (`paths: [../src]`, google-style docstrings → в src/ только Google-style). `exclude_docs: AGENTS.md`. Макросы `{{ commands.X }}` не работают: commands.yml пустой. Разделы: index, quickstart, user-guide (11 страниц + index), developer-guide (8 + index), api-reference (mkdocstrings ~60% покрытия).

## HARD RULE
Любое изменение фичи или кода → docs обновляются В ТОМ ЖЕ КОММИТЕ. Без этого коммит не завершён. user-guide/developer-guide частично черновики: маркеры `*TODO: сверить с кодом*` — при касании страницы сверять факты с кодом и убирать TODO.

## HOW TO RUN
```bash
uv run mkdocs build -f docs/mkdocs.yml   # сборка в ../site (gitignored)
uv run mkdocs serve -f docs/mkdocs.yml   # локальный просмотр
```
CI: `.gitea/workflows/docs.yml` — триггер push по paths `docs/**` (без branch-фильтра), uv sync --only-group dev → mkdocs build → force-push статики в orphan-ветку `pages`. ⚠ В Gitea нет встроенных Pages — нужен внешний сервер на ветке pages.

## WHERE THINGS LIVE
| Что | Где |
|-----|-----|
| Конфиг сайта | docs/mkdocs.yml (nav руками) |
| Макросы-команды | docs/config/commands.yml (пусто) |
| Лендинг/старт | docs/index.md, docs/quickstart.md |
| Пользователю | docs/user-guide/ (11 стр.: account, admin, comics, content-search, lightbox, manga, mediavault, plugins, settings, tagfetch, tags) |
| Разработчику | docs/developer-guide/ (8 стр.: architecture, api-map, models, conventions, frontend, plugins-dev, testing, build) |
| API Reference | docs/api-reference/index.md (::: директивы) |
| Картинки | docs/assets/ (ссылки относительные) |
| Деплой | .gitea/workflows/docs.yml |

## WRITING CONVENTIONS
- Язык RU основной, EN-термины в скобках. Стиль: пример → команда → результат.
- Команды: fenced bash без префикса `$`. Ссылки на код: repo-relative пути.
- Одна страница = одна фича; таблицы только при 3+ строках.
- Python API — только mkdocstrings :::, docstrings Google-style.
- Перед коммитом: `mkdocs build` без ошибок И предупреждений.
