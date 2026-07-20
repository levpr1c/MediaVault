# static/shared/ — Общие JS модули

**LOC:** ~4600 (17 файлов + 3 поддиректории) | **Используется:** во всех саб-приложениях (MV, CM, Admin)

## Файлы

| Файл | LOC | Роль |
|------|-----|------|
| `utils.js` | 1071 | `Shared.*` хелперы, `_i18nData`, debounce |
| `lightbox.js` | 1127 | `Lightbox` класс — полноэкранный просмотрщик |
| `find-originals.js` | 428 | Поиск оригиналов |
| `gallery/gallery.js` | 857 | Галерея MV (рендер, фильтры) |
| `comics/comics.js` | 554 | CRUD + рендер комиксов (shared) |
| `grid-renderer.js` | 149 | `comicCardHTML()`, `buildComicsGridHTML()` |
| `home-bg.js` | 145 | Three.js фон на главной |
| `grid/shared-grid.js` | 140 | Вспомогательные модули сеток |
| `comics/comics-list.js` | 117 | Список комиксов |
| `init.js` | 101 | Инициализация общих компонентов |
| `gallery/lightbox.js` | 96 | Лайтбокс галереи (shared) |
| `mobile-search.js` | 84 | Мобильный поиск |
| `comics/comics-search.js` | 65 | Поиск комиксов |
| `comics/picker-bridge.js` | 53 | Мост выбора файлов |
| `api.js` | 37 | API хелперы (fetch, ошибки) |
| `icons.js` | 26 | `SiteIcons.getIcon` — все SVG иконки |
| `gallery/tags.js` | 224 | Тегирование в галерее |

## Ключевые символы

### utils.js — `Shared.*` API
- `Shared.hexToRgba(hex, alpha)` — конвертация цвета
- `Shared.parseTags(str)` — парсинг строки тегов
- `Shared.getColumnCount()` — количество колонок (responsive)
- `Shared.reorderGalleryDOM()` — переупорядочивание DOM галереи
- `Shared.getVisualOrder()` — визуальный порядок элементов
- `Shared.debounce(fn, ms)` — debounce
- `Shared.escHtml(s)` — экранирование HTML
- `Shared.notify(msg, type)` — toast уведомления
- `Shared.t(key, params)` — i18n lookup с `{param}` подстановкой
- `Shared.applyI18n()` — применение i18n к DOM элементам
- `_i18nData` — глобальный объект локализации (en/ru)

### lightbox.js — `Lightbox` класс
- `constructor(opts)` — создание с опциями (arrowNav, tagPanel, downloadLabelFn)
- `open(index)` / `close()` — открытие/закрытие
- `next()` / `prev()` — навигация
- `_sizeLb()` — изменение размера
- `_renderTags()` — рендер тегов
- `_attachEvents()` / `_detachEvents()` — события
- **Важно:** всегда оборачивать `new Lightbox()` и `close()` в try-catch

### icons.js
- `SiteIcons.getIcon(name)` — inline SVG строка

### grid-renderer.js
- `buildLeftPanelHtml(searchPlaceholder)` — левая панель
- `renderLeftTags(container, cats, searchQ, opts)` — теги слева
- `comicCardHTML(comic)` — HTML карточки комикса
- `buildComicsGridHTML(comics)` — HTML сетки комиксов

### find-originals.js
- Поиск оригиналов (более высокое разрешение) через внешние API

### mobile-search.js
- `MobileSearch.register()` — **бросает "is not a function"**, обёрнуто в try-catch

### gallery/gallery.js
- `MediaVaultGallery.init()` — рендер, фильтры, layout переключение
- Masonry/Grid/List layouts, пагинация

### comics/comics.js
- CRUD операции, рендер списка, модальные окна

## ПРАВИЛА

- **Коммиты на русском:** коммиты пишем на русском языке
- **Универсальность плагинов:** при работе с плагинами код должен быть универсальным и не упоминать названия конкретных плагинов в коде MediaVault

## ТЕХДОЛГ

1. **Lightbox — самый сложный модуль (~1100 строк)** — разбить на sub-классы
2. **`MobileSearch.register()` падает** — root cause не исправлен
3. **Дублирование `comics.js`** — существует и в `shared/comics/`, и в `content/comics.js`
4. **Нет тестов** — ни одного unit-теста на JS модули
5. **Нет системы уведомлений** — `notifications.js` был удалён

### Что НЕ трогать
- `Shared.*` — стабильный API, менять только с обратной совместимостью
- `SiteIcons.getIcon` — все иконки в одном месте
- `_i18nData` — глобальная переменная, рефакторинг только при переходе на i18n library
