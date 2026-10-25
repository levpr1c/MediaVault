# static/legacy AGENTS.md

18 файлов в git: 17 код-файлов / 4950 LOC плюс этот файл. Ванильный JS, без бандлера, без ES-модулей: каждый `.js` — IIFE, вешающаяся на `window`, глобалы приходят только через теги `<script>`. Три `.ts`-файла здесь — легаси-мосты, компилируемые Vite через `static/vue/src/main.ts`; как `.ts` они никогда не отдаются. `templates/base.html` владеет всем контрактом порядка загрузки.

## ПОРЯДОК ЗАГРУЗКИ (`templates/base.html`, несущий)

1. CSS в `<head>`: `base.css?v=12` (`:30`) всегда; `content.css?v=10` (`:32`) только под `/content-mgmt/`; `mediavault.css?v=10` (`:35`) и `dist/mediavault-vue.css?v=10` (`:36`) всегда. Кэш-бастеры `?v=N` ведутся руками и уже разошлись. Ни CDN, ни `integrity=`, ни `crossorigin`; каждый ассет локальный.
2. `shared/logger.js` (`:40`) — ПЕРВЫЙ скрипт, блокирующий, в `<head>`, до `CONFIG`.
3. Инлайн `var CONFIG = {...}` (`mediaDir`, `mediaDirExists`, `mediaDirEmpty`, `page`, `subview`, `theme`, `cacheBuster`, `isAdmin`).
4. `shared/utils.js` (`:56`) -> `shared/mobile-search.js` (`:57`) -> `shared/api.js` (`:58`) -> `shared/grid/shared-grid.js` (`:59`).
5. `{% block scripts %}`: `tagfetch/api.js` (`:321`) -> `tagfetch/manual/manual-v2.js` (`:322`) -> `tagfetch/tagfetch.js` (`:325`) -> `mediavault/api.js` (`:326`) -> `shared/gallery/tags.js` (`:327`) -> `shared/gallery/gallery.js` (`:328`) -> `/static/dist/lightbox.js` (`:329`) -> `mediavault/db.js` (`:331`) -> `mediavault/mediavault.js` (`:332`) -> **`shared/init.js` ОБЯЗАН БЫТЬ ПОСЛЕДНИМ** (`:333`) -> условная IIFE хедера content-mgmt (`:334`).

## ОПИСЬ МОДУЛЕЙ

| Файл | LOC | Экспорт в window | Роль |
|---|---|---|---|
| `shared/utils.js` | 1120 | `Shared` + `window._cbSuffix` | Каноническое пространство имён; также клиентский i18n-словарь `_i18nData`. `esc`, `notify`, `toggleTheme`, `t`, `getLang`, `hexToRgba`, `parseTags`, `getColumnCount`, `reorderGalleryDOM` (`:1078`), `getVisualOrder` (`:1095-1104`), `logout` |
| `shared/gallery/gallery.js` | 908 | `MediaVaultGallery` (23) | Мазонри/сетка/список, поиск, пагинация, массовое выделение, чипы |
| `tagfetch/manual/manual-v2.js` | 773 | `ManualTagfetch` (19) | UI ручного tagfetch |
| `shared/find-originals.ts` | 464 | нет (мост Vite) | Поиск оригиналов среди дубликатов; `window.Lb.open()` на `:182` |
| `tagfetch/auto/auto.ts` | 458 | `TagfetchAuto` + 6 голых функций | Авто-tagfetch, SSE; `window.Lb.open()` на `:248`, под гардом `if (!window.Lb) return` на `:245` |
| `mediavault/mediavault.js` | 288 | `MediaVault` | Сайдбар, поиск, модалка, инициализация страницы |
| `shared/gallery/tags.js` | 224 | `MediaVaultTags` | Тег-чипы, категории, популярные теги |
| `shared/grid/shared-grid.js` | 143 | `SharedGrid` | Хелперы сетки |
| `shared/gallery/lightbox.ts` | 125 | `MediaVaultLightbox` (`:125`) | **ЖИВОЙ адаптер** — см. ниже |
| `shared/init.js` | 103 | нет | Диспетчер страниц, читает `CONFIG.page`, ветвление `:91-102` |
| `tagfetch/api.js` | 96 | `TagfetchAPI` (17) | Делегирует `SharedAPI` |
| `shared/mobile-search.js` | 84 | НЕТ — только замыкание | Загружен рано, до `SharedAPI` |
| `mediavault/api.js` | 47 | `MediaVaultAPI` | Просмотр, миниатюры, теги |
| `shared/logger.js` | 37 | `MV_LOGGER` | Консольный лог по уровням |
| `shared/api.js` | 37 | `SharedAPI` | `get`/`post`/`upload`; бросает исключение на `!r.ok` |
| `mediavault/db.js` | 26 | `MediaVaultDB` | Добавление/удаление категории |
| `tagfetch/tagfetch.js` | 17 | `Tagfetch` + `switchTab` | Переключатель табов |

## КОНТРАКТ ПОВЕДЕНИЯ ЛЕГАСИ-ГАЛЕРЕИ — СОХРАНИТЬ ЕГО

Владелец ЛЮБИТ эту галерею и явно требует сохранения её поведения при любом редизайне. Это ЕДИНСТВЕННАЯ галерея, стоящая в навигации, и референс-реализация, которой поколения на Vue не дотягиваются раз за разом. Эти 10 поведений — спека, и все замерены:

1. Ховер-превью в полном разрешении, ВКЛЮЧАЯ приглушённое автоплей-видео в петле (`gallery.js:513-545`; `video.muted/autoplay/loop/playsInline` на `:534-537`).
2. Тело карточки из размытой миниатюры через custom property `--thumb` + `filter: blur(16px)` + ОРИЕНТАЦИОННО-ЗАВИСИМЫЙ `background-position`, так что имя файла и теги остаются читаемыми поверх любого изображения. Рисуется ДО загрузки миниатюры (`gallery.js:401` рисует; `static/css/mediavault.css:109-113` стилизует; ориентационные оверрайды на `:138-140`).
3. Ленивые миниатюры через `IntersectionObserver` на `rootMargin: '300px'` со спиннером на каждой карточке и аккуратными плейсхолдерами ошибок (`gallery.js:443-461`); лайтбокс затем открывается на ПОЛНОМ отфильтрованном наборе, а не на текущей странице (`gallery.js:475-477`).
4. `Shared.getVisualOrder()` сортирует по настоящему `getBoundingClientRect()`, так что порядок стрелок равен визуальному порядку (`shared/utils.js:1095-1104`; галерея делегирует на `gallery.js:730-732`).
5. URL — источник истины для состояния галереи: `_serializeState` / `_syncURL` / `_applyURLParams` (`gallery.js:28-67`) плюс слушатель `popstate` (`:875`).
6. Автокомплит поиска с частотными полосами на каждый тег (`gallery.js:679-709`; ширина полосы считается на `:707-708`).
7. Тег-чипы в цветах категорий с вычисляемыми полупрозрачными фонами (`shared/gallery/tags.js:38`, `hexToRgba(c.cat, 0.12)`).
8. Три режима вида И три шага плотности, оба персистятся: `columns`/`fixed`/`scroll` (`gallery.js:625`, кнопки `templates/shared/gallery.html:53,56,59`) и 160/220/300 px (`gallery.js:653`, кнопки `:70-72`).
9. Эвристика «мало элементов» против растяжения (`gallery.js:362-371`) плюс живой счётчик «n / total files» (`gallery.js:735-738`).
10. Debounce 150 мс С гардом устаревшего значения, так что быстрый набор никогда не фильтрует по перезатёртому запросу (`mediavault.js:36-41`, гард на `:38`). Плюс зачистка при нулевом выделении: наблюдатель отключается и ховер-превью останавливается ДО разборки `innerHTML` (`gallery.js:311-313`).

## ЕДИНСТВЕННЫЙ НЕСУЩИЙ ДЕФЕКТ: РАСКЛАДКА КОЛОНКА-МАЖОР

JS round-robin `_colArrays[i % _cols]` (`gallery.js:348`) пушит карточки в флекс-дивы `.gallery-column` (`:349-354`, класс назначен на `:351`), значит **порядок DOM — КОЛОНКА-МАЖОР, а не row-major**. Комментарий прямо над ним (`:338-339`) утверждает «guaranteed row-major order regardless of card heights» — комментарий ошибочен, а CSS `columns` + `reorderDOM` уже пробовали и бросили по той же причине.

Замер на работающем приложении при 1440px: 5 колонок x 222px, 2832 карточки все в DOM, и первая карточка каждой колонки сидит на DOM-индексах 0 / 567 / 1134 / 1700 / 2266. Это **страйд в 567 узлов**: порядок Tab и порядок скринридера прогуливают 567 карточек вниз по колонке 1, прежде чем дойти до колонки 2. `gallery.js:285` к тому же читает `window.innerWidth` напрямую для мобильного ветвления, нарушая собственное правило проекта об отзывчивости. Любой редизайн должен починить алгоритм упаковки (row-major, выровненные ряды, НЕ мазонри), сохранив все 10 поведений выше: четыре поколения отгружались и откатывались ровно на этом пункте.
## `shared/gallery/lightbox.ts` ЖИВОЙ

Прежние записи звали этот файл мёртвым. Он не мёртв. `static/vue/src/main.ts:9` его импортирует, он назначает `window.MediaVaultLightbox` на `:125`, и легаси-вызывающие от него зависят: `mediavault/mediavault.js:13` (`init()` — задокументированный NO-OP на `lightbox.ts:40-42`), `:133`/`:136` (`showBulkAutocomplete`), `shared/gallery/gallery.js:477` (`open`), `:616`/`:644` (`close`). Это ЕДИНСТВЕННЫЙ адаптер, отображающий легаси-граф модулей на контракт options-callback лайтбокса на Vue (`mediaUrlFn`, `nameFn`, `onSaveTags`, `getVisualOrderFn`, `getFilteredDataFn`, `getCatListFn`, `getTagCategoryNameFn`, `galleryRefreshFn`, `gallerySetSearchFn`, `galleryApplyFilterFn`, `hexToRgba`, `lightbox.ts:13-29`). Трогать его — сломать лайтбокс.

Интероп — на 100% императивный синглтон `window.Lb` плюс мешок options-callback. НЕТ кастомных событий, НЕТ `postMessage` (единственный `CustomEvent` в легаси — `languageChanged`, он не связан). `window.Lb` объявлен в `static/vue/src/lightbox/mount.ts:70-78` и назначен на `:132`. `templates/admin.html`, `settings.html`, `content-mgmt.html`, `mediavault.html` НЕ расширяют `base.html` и НЕ грузят `lightbox.js` (его грузит только `base.html:329`), поэтому каждый `window.Lb.open()`/`close()` вне этого дерева должен быть обёрнут в try/catch.

## СОГЛАШЕНИЯ

- Порядок скриптов выше — контракт. `init.js` остаётся ПОСЛЕДНИМ и диспетчеризует по `CONFIG.page` (`tagfetch` + `subview`, `mediavault`, `popular_tags`); новое значение `CONFIG.page` требует новой ветки на `init.js:91-102`.
- `Shared.*` каноничен ТОЛЬКО ДЛЯ ЛЕГАСИ. Зеркала на Vue в `static/vue/src/shared/` независимы; не пытайся их синхронизировать.
- Используй `Shared.esc()` для каждой HTML-инъекции, `Shared.parseTags()` для строк тегов, `Shared.getColumnCount()` / `Shared.reorderGalleryDOM()` для раскладки вместо локальных клонов. Используй `SharedAPI` (напрямую или через `TagfetchAPI`), никогда голый `fetch()`.
- `mobile-search.js` нарочно не на `window`; добирайся до него только через его собственную IIFE. Не «чинь» отсутствующий экспорт.

## АНТИ-ПАТТЕРНЫ

- НИКОГДА не добавляй импорты бандлера, ES-модули или build-тулинг в `.js`-файлы. НИКОГДА не удаляй, не делай заглушкой и не переимплементируй `shared/gallery/lightbox.ts` / `window.MediaVaultLightbox`.
- НИКОГДА не переимплементируй fetch в tagfetch; используй `SharedAPI` через `TagfetchAPI`. НИКОГДА не переставляй стек скриптов `base.html`, не перепроверив каждое допущение `init.js`.
- `window.innerWidth` запрещён для мобильной логики здесь (`gallery.js:285` — единственное нарушение). `.desktop-only` в `static/css/mediavault.css` и `templates/shared/gallery.html` — ТОЛЬКО ЛЕГАСИ: в `static/vue` его нигде нет.
- `static/lib/three.module.js` (53k строк, 1.21 MiB) **УДАЛЁН 2026-10-25** по прямому указанию владельца: ноль импортёров, ни одного `package.json`, не в allow-list отдачи. `tests/test_unauthorized_access.py:170` по-прежнему ассертит 404 на этот путь — теперь это страж против повторного монтирования `/static/lib`, а не проверка «лежащий мёртвый файл не утёк». Строки «Three.js Background» в i18n-локалях и `README.md` — протухшие заявления, не фичи.