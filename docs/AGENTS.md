# AGENTS.md: документация сайта (docs/)

## OVERVIEW
MkDocs + Material, `language: ru`, конфиг `docs/mkdocs.yml` (`docs_dir: .`, `site_dir: ../site`).
Плагины: search, awesome-pages, section-index, macros (`config/commands.yml`), mkdocstrings
(`paths: [../src]`, `docstring_style: google` → в `src/` только Google-style docstrings).
`exclude_docs: AGENTS.md` (этот файл на сайт не попадает).
Макросы `{{ commands.X }}` пока не работают: `config/commands.yml` пустой (`commands: {}`).
Разделы: index (лендинг), quickstart, user-guide/ (10 страниц: account, admin, comics,
content-search, lightbox, manga, mediavault, plugins, tagfetch, tags + index),
developer-guide/ (8 страниц: architecture, api-map, models, conventions, frontend,
plugins-dev, testing, build + index), api-reference/ (mkdocstrings, ~60% покрытия).

## HARD RULE
Любое изменение фичи или кода → docs обновляются в ТОМ ЖЕ коммите (или сразу после).
Без обновления docs коммит не завершён.
user-guide/ и developer-guide/ частично черновики: маркеры `*TODO: сверить с кодом*`
(есть в user-guide/mediavault.md, user-guide/tags.md, ссылка из api-reference/index.md).
При касании страницы сверяй факты с кодом (gallery.js, routes, models), TODO убирай.

## HOW TO RUN
```bash
uv run mkdocs build -f docs/mkdocs.yml   # сборка в ../site (gitignored)
uv run mkdocs serve -f docs/mkdocs.yml   # локальный просмотр
```
CI: `.gitea/workflows/docs.yml` (Gitea Actions, триггер по `docs/**`, `uv sync --only-group dev`,
затем force-push статики в orphan-ветку `pages`). ⚠ В Gitea НЕТ встроенных Pages: нужен
внешний сервер, отдающий ветку `pages`.

## WHERE THINGS LIVE
| Что | Где | Примечание |
|-----|-----|------------|
| Конфиг сайта | docs/mkdocs.yml | nav пишется руками |
| Команды-макросы | docs/config/commands.yml | `{{ commands.X }}`, сейчас пусто |
| Лендинг и старт | docs/index.md, docs/quickstart.md | |
| Пользователю | docs/user-guide/ | 10 страниц + index |
| Разработчику | docs/developer-guide/ | 8 страниц + index |
| API Reference | docs/api-reference/index.md | mkdocstrings `:::`-директивы |
| Картинки | docs/assets/ | ссылки относительные |
| Деплой | .gitea/workflows/docs.yml | Gitea Actions → ветка pages |

## WRITING CONVENTIONS
- Язык: RU основной, термины EN можно в скобках. Стиль практичный: пример → команда → результат.
- Команды: fenced bash-блоки (```` ```bash ````), без префиксов `$`.
- Ссылки на код: repo-relative пути, `src/app/routes/pages.py` (не `docs/...`, не полные URL).
- Одна страница = одна фича. Длинную фичу разбивай на `##`/`###`.
- Python API-документация: только через mkdocstrings `:::`-блоки, docstrings Google-style.
- Таблицы: только если строк 3+, иначе список.
- Перед коммитом: `uv run mkdocs build -f docs/mkdocs.yml` без ошибок и предупреждений.
