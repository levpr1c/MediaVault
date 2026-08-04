# docs/ — Правила ведения документации

**Место:** `docs/` в корне репозитория | **Движок:** MkDocs + Material | **Деплой:** Gitea Pages (ветка `.gitea/pages`, сборка через Gitea Actions)

## ОБЯЗАТЕЛЬНОЕ ПРАВИЛО

**После любого обновления / добавления нового функционала — обновить документацию в `docs/` в том же коммите (или сразу следом).** См. корневой `AGENTS.md`, раздел ПРАВИЛА.

## КАК РАБОТАТЬ С DOCS

### Запуск локально (dev)

```bash
uv run mkdocs serve -f docs/mkdocs.yml   # → http://127.0.0.1:8000
```

### Сборка

```bash
uv run mkdocs build -f docs/mkdocs.yml   # → docs/site/
```

### Где что лежит

| Раздел | Каталог | Содержимое |
|--------|---------|------------|
| Лендинг | `docs/index.md` | Что такое MediaVault, ссылки на разделы |
| Быстрый старт | `docs/quickstart.md` | Установка, запуск (AUR / uv / вручную) |
| User guide | `docs/user-guide/` | Для пользователей: просмотр, теги, комиксы, tagfetch, поиск контента, манга, админка, плагины, аккаунты |
| Developer guide | `docs/developer-guide/` | Для разработчиков: архитектура, API, БД, фронтенд, тесты, конвенции, плагины, сборка |
| API Reference | `docs/api-reference/` | Автогенерация из docstring'ов (mkdocstrings) |

## КОНВЕНЦИИ НАПИСАНИЯ

- **Язык:** RU — основной. EN — запланирован (i18n-структура заложена, контент писать по-русски)
- **Тон:** практический, от первого лица разработчика, без воды. Пример → команда → результат
- **Команды** — в fenced blocks с указанием языка (`bash`)
- **Ссылки на код** — относительные пути от корня репо: `src/app/routes/pages.py`
- **Картинки** — в `docs/assets/` (создать при необходимости)
- **Страница = один функционал.** НЕ раздувать одну страницу, лучше добавить файл в раздел
- **macros:** повторяющиеся команды выносить в `docs/config/commands.yml` и подставлять `{{ commands.X }}` — чтобы не дублировать

## ЧТО НУЖНО ДОПИСАТЬ (TODO — работа над проектом не завершена)  <!-- Gitea config: Gitea НЕ имеет встроенных Pages; используйте Gitea Actions → ветка pages → внешний pages-сервер -->

<!-- 
NOTE (2026-08-04): Gitea не имеет встроенного `[pages]`/`ENABLE_PAGES` в app.ini 
(проверено app.example.ini v1.26). Pages = Gitea Actions + внешний pages-сервер 
(git-pages / pages-server) на ветке `pages`.
-->

> При обновлении функционала — отмечай здесь что изменилось, и наоборот: когда дописал — убирай из списка.
>
> **Состояние (2026-08-04):** все страницы user-guide и developer-guide **созданы как черновики**. Часть деталей внутри отмечена `*TODO: сверить с кодом*` — их надо подтвердить по коду и убрать метки.

### User guide (страницы созданы, проверить детали)
- [ ] `user-guide/mediavault.md` — сверять синтаксис поисковых операторов с `static/legacy/content/gallery.js` (метка в файле)
- [ ] `user-guide/comics.md` — drag-and-drop тегов на карточки комиксов (не описано)
- [ ] `user-guide/tags.md` — авто-теги (photo/video/animated/sound), теги соотношения сторон, синтаксис операторов
- [ ] `user-guide/content-search.md` — AI-фильтр (R34), точный список источников и эндпоинтов
- [ ] `user-guide/admin.md` — API-ключи, дедупликация, индикатор монтирования хранилища (не описано)
- [ ] `user-guide/account.md` — подтвердить механизм сессий (Starlette session vs иное)

### Developer guide (страницы созданы, проверить детали)
- [ ] `developer-guide/api-map.md` — сверить таблицу эндпоинтов с `src/app/routes/AGENTS.md`
- [ ] `developer-guide/models.md` — подтвердить состав моделей (File, Comic, User, TagCategory, TagAlias + 7)
- [ ] `developer-guide/plugins-dev.md` — сверить точный список хуков BasePlugin с `src/plugins/interface.py`

### API Reference
- [ ] `api-reference/index.md` — автоген из docstring'ов; покрытие сейчас ~60% — дописывать docstring'и по ходу работы
- [ ] Раскомментировать/добавить `:::`-директивы для роутов по мере добавления docstring'ов

### Инфраструктура docs
- [ ] Gitea Actions workflow `.gitea/workflows/docs.yml` — сборка + push в `.gitea/pages`
- [ ] Gitea Pages: включить Actions + настроить внешний pages-сервер на ветке `pages` (Gitea НЕ имеет встроенного `ENABLE_PAGES` в app.ini; см. NOTE выше)
- [ ] i18n EN (плагин `mkdocs-static-i18n`) — когда RU-контент будет полным
- [ ] `docs/config/commands.yml` — сейчас пустой (`commands: {}`); вынести повторяющиеся команды в macros
- [ ] `site/` (вывод сборки) — настроить деплой-скрипт или CI, который пушит его в `.gitea/pages`
