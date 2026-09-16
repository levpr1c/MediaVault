# docs/AGENTS.md

## OVERVIEW

- MkDocs Material сайт, конфиг `docs/mkdocs.yml` (`docs_dir: .`, `site_dir: ../site`).
- Плагины: `search` + `awesome-pages` + `section-index` + `macros` + `mkdocstrings`.
- `macros.include_yaml`: только `config/commands.yml`.
- `mkdocstrings`: handler `python`, `paths: [../src]`, `docstring_style: google`, `show_source: false`.

## WHERE TO LOOK

| Задача | Куда смотреть |
|---|---|
| Навигация/тема/плагины | `docs/mkdocs.yml` (`nav`, `theme`, `plugins`) |
| Гайды пользователю | `docs/user-guide/*.md` (mediavault, lightbox, comics, tags, tagfetch, content-search, manga, admin, settings, plugins, account) |
| Гайды разработчику | `docs/developer-guide/` (`conventions.md`, `frontend.md`, `testing.md`, `build.md`, `architecture.md`, `api-map.md`, `models.md`, `plugins-dev.md`) |
| API reference (mkdocstrings) | `docs/api-reference/index.md` |
| Переиспользуемые сниппеты | `docs/config/commands.yml` (подключаются через macros) |
| Деплой | `.gitea/workflows/docs.yml` |

## CONVENTIONS

- RULE: каждая фича/изменение кода обновляет `docs/` в ТОМ ЖЕ КОММИТЕ.
- Язык: русский основной, английские термины в скобках при первом упоминании.
- Docstrings в `src/`: только google-style, они рендерятся mkdocstrings, пути `../src`.
- `awesome-pages` + `section-index`: `index.md` каждой секции это лендинг раздела, дубли не плодить.
- `AGENTS.md` исключён из сборки (`exclude_docs`), сюда служебные заметки.
- Сборка только из КОРНЯ РЕПО: `uv run mkdocs serve -f docs/mkdocs.yml`, `uv run mkdocs build -f docs/mkdocs.yml`.
- Зависимости: `uv sync --only-group dev`, отдельно не ставить pip-пакеты.
- `edit_uri: blob/main/docs/`, ссылки `site_url` указывают на Gitea инстанс.

## ANTI-PATTERNS

- Не править `site/` руками, он генерируется (`../site`, gitignored).
- Не запускать `mkdocs` изнутри `docs/`, сломаются пути `../src` и `../site`.
- Не дублировать `developer-guide/conventions.md`, `frontend.md`, `testing.md`, `build.md` в новых страницах, ссылаться.
- Не хардкодить команды в `.md`, выносить в `config/commands.yml` + macros.
- Не пушить в `pages` руками, деплой только через workflow (force-push orphan `pages`, Gitea без Pages).
- Не писать доки на английском целиком, русский первичен.
