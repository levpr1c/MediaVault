# static/content/ — Content Management SPA

**LOC:** ~2625 (8 файлов + tags-manage/) | **Роль:** Административная панель (/content-mgmt/)

## Файлы

| Файл | LOC | Роль |
|------|-----|------|
| `content-search.js` | 1096 | Поиск по Rule34/Danbooru/NHentai/E-Hentai |
| `tags-manage/tags-manage.js` | 500 | Тегирование отдельных файлов |
| `comics-tags.js` | 240 | Drag-n-drop теги для комиксов |
| `tags.js` | 236 | Массовое тегирование файлов |
| `comics.js` | 215 | CRUD комиксов (CM версия) |
| `nhentai_search.js` | 180 | Поиск по NHentai |
| `main.js` | 107 | SPA роутер и инициализация |
| `utils.js` | 51 | Утилиты CM (ES модуль) |

## main.js — SPA Роутер

- `ContentManager.init()` — точка входа, читает URL path
- `loadSection(name)` — загрузка секции по имени
- Секции: `tags` (tags.js), `files` (tags-manage.js), `tagsGroup` (tags.js), `comics` (comics.js), `comicsTags` (comics-tags.js)
- **Нет deep linking** — `/content-mgmt/search?q=tag1` не работает

## content-search.js — Поиск контента

### Функции
- `doSearch(query)` — основной поиск
- `fetchPage(rawQuery, sites, pageNum)` — страница результатов
- `showLightbox(index)` — просмотр в лайтбоксе
- `buildMangaViewer(file, media, lb)` — просмотрщик манги
- `cardHTML(r)` — HTML карточки результата

### Поддерживаемые сайты
Rule34 (R34), Danbooru (Dan), NHentai (NH), E-Hentai (EH) + плагины

### Возможности
- Цветные категории тегов (`tags_by_category`)
- AI фильтр (только для R34)
- Скачивание с индексацией тегов
- Асинхронное скачивание (SSE прогресс)

## comics-tags.js — Drag-n-drop теги

- `comicsTagsRender(body)` — рендер страницы
- `_assignTagToComic(comicId, tag, source)` — назначение тега
- `_startCmScan()` — сканирование комиксов

## comics.js — CRUD комиксов (CM)

- `comicsRender(body)` / `comicsDestroy()` — рендер/очистка
- `addComic()` / `editComic(id)` / `deleteComic(id)` — CRUD
- Поддержка: CBZ, CBR, PDF, директории с изображениями

## tags.js — Массовое тегирование

- Тегирование файлов по категориям с drag-n-drop
- Цветовые категории (Danbooru-style)

## tags-manage/ — Управление тегами

- Тегирование отдельных файлов, добавление/удаление тегов

## ПРАВИЛА

- **Коммиты на русском:** коммиты пишем на русском языке
- **Универсальность плагинов:** при работе с плагинами код должен быть универсальным и не упоминать названия конкретных плагинов в коде MediaVault

## ТЕХДОЛГ

1. **`content-search.js` перегружен (~1100 строк)** — рендер, API, лайтбокс, пагинация в одном файле
2. **Нет URL-роутинга** — SPA без deep linking
3. **Дублирование `comics.js`** — CM-версия и shared-версия разный код
4. **Нет стейт-менеджмента** — состояние в DOM и глобальных переменных
5. **Нет тестов** — ни одного unit-теста на CM модули

### Что НЕ трогать
- SPA модель — страница одна, секции переключаются
- Content Search API — менять только с обратной совместимостью
- Drag-n-drop теги (`comics-tags.js`) — работает стабильно
