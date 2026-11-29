# static/vue AGENTS.md

Vue 3 + TS. **ОДНА сборка с ДВУМЯ шагами `BUILD_STEP`** (`apps` / `shell`), см. раздел «ОДНА СБОРКА» ниже: пять SPA делят один граф модулей, IIFE остался один — pre-paint boot (ограничение роллапа, не наше решение). `src/shared/` — общий ИСХОДНИК; `src/App.vue` — неиспользуемая заглушка; `../dist/` — игнорируемый git'ом вывод сборки, так что свежий клон отдаёт 404 на каждый SPA, пока не выполнен `bun run build`.

## ЗАМЕРЫ: `git ls-files` — СНОВА НАДЁЖЕН С 2026-10-16, А РАНЬШЕ НЕ БЫЛ

Перезамерено 2026-11-29 (`git ls-files` + `wc -l`; код-файл = `.vue` / `.ts` / `.js`):

| Замер | Значение |
|---|---|
| код-файлы по `git ls-files static/vue` | **475** (362 `.ts` + 113 `.vue`; файлов `.js` в дереве нет) |
| LOC код-файлов в git | **142218** (плюс 14 `.css` → 489 файлов / 151641 LOC со стилями) |
| код-файлов на диске, не в git | **0** — `git status --porcelain` даёт ровно `?? plugins/` |
| `src/__tests__/*.test.ts` в git | **196** |

> **Как эти числа ползли:** 2026-10-16 — 325 / 83734 / 131 сьют (замер сразу после коммита грязного
> дерева на 389 записей); 2026-11-04, после удаления фичи tag-aliases (`TagAliasesView.vue` 243 +
> `TagAliasesView.test.ts` 307, маршрут `/tag-aliases`, пункт навигации, i18n `cm.*` /
> `portal.items.*`) — 333 / 87737 / 134. Рост 2026-10-16 → 2026-11-29: +150 файлов, +58484 LOC, +65
> сьютов. **Не цитируй таблицу из памяти: пока дерево дрейфует, единственный ответ — свежий
> `git ls-files` + `wc -l`.**
> Разрыв 2026-10-04..16 между индексом и диском (290 в git / 70 только в индексе / 105 только на
> диске, среди них ВЕСЬ живая галерея) закрыт коммитом `d24c926`; урок остаётся: `git ls-files` и
> `find` совпадают только на чистом дереве, поэтому перед доверием любому из них смотри
> `git status --porcelain | wc -l`, а на вопрос «существует ли файл?» отвечай по файловой системе.

Историческая деталь (2026-10-04..16): 290 файлов в git, из которых **70 существовали только в
индексе** (вся мёртвая генерация `src/mediavault/views/gallery-v2/`, `views/GalleryVueView.vue`,
`components/gallery/{GalleryTagChips.vue,galleryTags.ts}`, `composables/useGalleryTags.ts`, 22 сьюта
`__tests__/GalleryV2*` / `GalleryVueView` / `GalleryDensityMap`, два `composables/fx/ripple.ts`), плюс
**105 файлов не в git** — среди них ВЕСЬ живая галерея. `d24c926` закрыл все 175 путей (добавил
галерею, удалил ген A); по всему репозиторию `git ls-files -d` выдаёт **0**.

## ГАЛЕРЕЯ: ОДНА, и её наконец видели в браузере — но на одной ширине

Есть ровно **одна** Vue-галерея, и живёт она в `src/mediavault/views/gallery/` — **49 файлов (30 `.ts` + 13 `.vue` + 6 `.css`) / 23931 LOC, в git с `d24c926`** (`git ls-files` + `wc -l`, 2026-11-29; в корне каталога один `GalleryView.vue`, остальные 48 — в `core/` 17 и `ui/` 31). До `d24c926` она была **НЕ в git** (`git ls-files src/mediavault/views/gallery` выдавал **0**), поэтому прошлая редакция этого файла предупреждала: один `git clean -fd` удалил бы её без единой записи в reflog; эта угроза закрыта, так что редактируй свободно (но, как всегда, читай `git status` перед любым `git clean` / `git stash`). `GalleryView.vue` — всего **21 строка**: `import GalleryView from './ui/GalleryView.vue'` плюс `<GalleryView/>`. Настоящий шов сборки — `src/mediavault/views/gallery/ui/GalleryView.vue` (**642 строки**), он монтирует `GalleryBackground`, `GalleryChrome`, `GallerySidebar`, `GalleryGrid`, `GalleryPagination`, `GalleryEmptyState`, `MobileChrome` и `SettingsToolbar`. **`GalleryToolbar` и `GalleryWall` нигде в дереве не существуют** — более ранняя редакция этого файла называла их, и это было ошибкой.

Маршрут галереи **ОДИН** и живёт в `src/mediavault/router.ts:50-57` (файла `static/vue/src/router.ts` не существует вовсе — маршрутизатор у каждого SPA свой): `path: '/gallery'` → ленивый `./views/gallery/GalleryView.vue`, канонический адрес — `/mediavault/gallery`. **`/gallery-v2` и `/gallery-vue` УДАЛЕНЫ, а не перенаправлены** (`98e786b`, добор в `aa8661b`): в `router.getRoutes()` их нет ни как `path`, ни как `name` — это пинят `__tests__/GalleryV2Route.test.ts:43-52` и `mediavault-router.test.ts:58`, а бэкенд-алиасы вырезаны в `routes/pages.py` по тому же правилу «один адрес, без слоя совместимости», так что старая ссылка — 404. Ни второй галереи, ни второго бэкенда галереи нет. Действующие режимы раскладки — **`masonry | fixed`** (`views/gallery/core/types.ts:28`; по умолчанию `masonry` в `core/store/prefs.ts:120`) — в живой галерее **нет ни bento, ни «Ряды»**; те существуют только в отброшенной генерации `gallery-v2/`. Плитки размещаются как АБСОЛЮТНЫЕ боксы в порядке индекса в `core/layout/masonry.ts:268` (`const column = index % columns`) и рендерятся `ui/GalleryGrid.vue` как позиционированный стек (не CSS grid, `grid-auto-flow` запрещён), поэтому порядок DOM равен визуальному порядку — row-major, свойство, которое сорвала на корню каждая отброшенная генерация.

`components/masonry-wall.vue` всё ещё существует, с режимами `column` и `grid-span`. `column` закреплён за **5 продакшн-потребителями / 6 точками монтирования** (`content-mgmt/components/tabs/{ComicsTaggerTab.vue,FilesTab.vue}`, `content-mgmt/components/tagfetch/AutoResultsGrid.vue`, `content-mgmt/views/ComicsEditorView.vue`, `mediavault/components/ContentSearchResults.vue` — последний через `useMasonry`) — не трогай его. **У `grid-span` теперь НОЛЬ продакшн-потребителей**: галерея полностью перестала использовать `masonry-wall.vue` и рендерит `GalleryGrid` из `core/layout/`, так что старый комментарий «grid-span exists for the gallery wall only» (`composables/useMasonry.ts:17`) устарел. Живая галерея, кроме того, **загружает ВСЮ коллекцию один раз** (2832 строки как 15 последовательных запросов; `per_page` ограничен 200 в `media_helpers.py:593`, `_GALLERY_PER_PAGE_CAP`) и пагинирует на клиенте — см. `views/gallery/core/data/media.ts:14-30`; старая рамка «server pagination» живую галерею не описывает. Полная арифметика спанов в `components/masonryWallLayout.ts` описана в `src/mediavault/AGENTS.md`.

`/mediavault/gallery` с 2026-11-08 отдаёт **Vue-галерею** (это единственный адрес); ванильная легаси-галерея и её файлы удалены в `9a213de` вместе с `static/legacy` — маршрута `/mediavault/gallery-legacy` больше нет.

~~**Плановые задачи 30 (визуальный QA) и 34 (замер живой производительности) ЗАБЛОКИРОВАНЫ, так что НИКАКОЙ визуальной верификации галереи НЕТ и НЕТ НИКАКИХ цифр живой производительности.**~~ **РЕШЕНО 2026-10-12 для задачи 30; задача 34 всё ещё открыта.** Галерею прогнали в **Chromium при 1440x900** против живого сервера на `:5050`. Там проверено: перекрытие заголовка (дефект найден и исправлен), наследование шрифта форм-контролами (найдено и исправлено), сжимание «notch» без пагинации, тумблер сайдбара, три режима стиля карточки, включая hover И keyboard reveal, разборчивость подписи `below`, `object-fit` превью видео, восстановленная hover-анимация портала, i18n портала. **НЕ проверено:** ни одна другая ширина вьюпорта (брейкпоинт `599.98px`, `360px`); а визуальная накладка режима `below` на анимированном фоне подтверждена только скриншотом, на одном размере. Замер живой производительности всё ещё отсутствует. Базовая линия сьютов перезамерена 2026-11-04 под bun 1.4.4: `bun run type-check` exit 0; `bunx vitest run` **133 passed files / 1662 passed tests / 1 failed** (134 файла, 1665 тестов, 2 expected-fail) — единственный красный сьют `ComicViewerSpread.test.ts` это рассинхрон кода и теста (в `ComicViewer.vue:304-305` появилась кнопка `Full screen` внутри `.cv-tool-group`, а тест на `:104-107` ждёт ровно три подписи; под `npx vitest run` падает так же), а не миграция пакетного менеджера; `bun run build` exit 0, выпущены пять SPA-бандлов + `dist/shell/boot.js` (два шага, см. «ОДНА СБОРКА»). Прежний замер 2026-10-16 (`npm run type-check` exit 0; `npx vitest run` **132 passed files / 1649 passed tests / 0 failed**, 2 expected-fail, 1651 collected) был до этой кнопки — рост против 116 / 1269 от 2026-10-12 это сьюты `GalleryUi*` / `GalleryCore*` (не в git до `d24c926`). Заметь: проверенные в браузере байты были ревизией 11–12 октября, а дерево с тех пор сдвинулось (`ui/GalleryTile.vue` и `ui/GalleryGrid.vue` последний раз писались 2026-10-14). У happy-dom нет layout-движка, так что ничего из этого не доказывает геометрию, переполнение или отрисовку — с любым заявлением о визуальной верификации указывай вьюпорт, а не сьют.

## ШЕЛЛ-БАНДЛ УРЕЗАН, `templates/base.html` УДАЛЁН (2026-11-15)

Владелец: «популярные теги УДАЛЯЕМ, шаблона УДАЛЯЕМ -> портируем на ts vue». Удалены
`templates/base.html` (325 строк), `templates/shared/popular_tags.html`, `templates/tagfetch/{auto,manual}.html`
— это были ЕДИНСТВЕННЫЕ три страницы, которые наследовали `base.html`, и единственные, кто рендерился из
шаблона без Vue-маунта. С ними ушли `static/css/{base,content,mediavault,tagfetch}.css` и все 6 файлов
`static/fonts/*.woff2` (их читал только `static/css/base.css`; все пять SPA берут шрифты из npm-пакетов
через Vite — `@import 'medeo-font/sans.css'` во всех пяти плюс `@fontsource/unbounded` в mediavault, portal
и settings). В `src/app/static_cache.py` из
`UNAUTHENTICATED_STATIC_PREFIXES` остался только `/static/favicon/`, из `STATIC_MOUNT_EXTENSIONS` — `dist` и
`favicon`: список разрешённого, описывающий удалённый каталог, — политика, которую невозможно протестировать.

**`src/shell/` теперь 6 файлов вместо 16.** `index.ts` импортирует РОВНО два модуля — `logger.ts`
(`window.MV_LOGGER`) и `bootConfig.ts` (`window.CONFIG`). **У `window.CONFIG` сегодня НОЛЬ читателей**: 2026-11-15
вместе с шагом `BUILD_STEP=lightbox` удалены и его последние два (`Lightbox.vue` брал оттуда `cacheBuster` /
`isAdmin`, `useMediaUrl.ts` — `cacheBuster`) — `isAdmin` теперь читается из `data-role` на маунт-элементе. Удалены `actions.ts` (`window.CMHeader`,
`data-action`-диспетчер), `utils.ts` (`window.Shared`), `tagfetchApi.ts`, `tagfetch.ts`, `mvApi.ts`,
`galleryTags.ts`, `auto.ts` (`window.TagfetchAuto`), `autoFetchButtons.ts` (`window._startAutoFetch*`),
`manualV2.ts` (`window.ManualTagfetch`), `init.ts`. Все они публиковали `window.*`, и проверено, что КРОМЕ них
эти глобалы никто не читает: в `src/` (SPA + `shared/`) чтений `window.Shared|Tagfetch|TagfetchAPI|ManualTagfetch`
ноль (единственное — `content-mgmt/utils.ts`, и там fallback на `console`), шаблоны `data-action` больше не
содержат, а `src/shell/index.ts` не импортирует НИ ОДИН сборочный вход (его единственным импортёром был
`src/main.ts`, удалённый 2026-11-15 вместе с шагом `lightbox`). Два удалённых сьюта пинили именно
этот код: `__tests__/LegacyActionsDelegation.test.ts` (223) и `__tests__/legacy-xss.test.ts` (284, F-12/F-13/F-20
для `manualV2.ts` / `utils.ts` / `galleryTags.ts`); `__tests__/ShellBundle.test.ts` переписан на два выживших
глобала + негативную проверку, что `window.Shared` и компания не вернулись.

**Шаг `BUILD_STEP=lightbox` УДАЛЁН (2026-11-15)**, вместе с `static/vue/index.html`, `src/main.ts` и
`src/style.css`. `dist/lightbox.js` не грузил ни один шаблон (единственным был `base.html`), а лайтбокс
монтируют SPA-входы сами (`content-mgmt.ts:11`, `mediavault.ts:11` → `mountLightbox()`; та же цепочка едет в
обоих бандлах), так что шаг выпускал ~318 КБ невостребованного JS и второй экземпляр всей цепочки Lightbox.
Входов в сборке теперь два: `vite build` (пять SPA) и `BUILD_STEP=shell vite build` (boot.js).
`#mv-boot-config` не эмитит ни один шаблон, а читателей у `window.CONFIG` не осталось вовсе (см. выше),
поэтому на `/mediavault/gallery` и `/content-mgmt/*` он `undefined` — и был `undefined` ещё до удаления
`base.html`. Пиннит `tests/test_csp_policy.py::test_no_template_emits_the_deleted_boot_config_block`.

## ОДНА СБОРКА (2026-11-09)

| Шаг (`BUILD_STEP`) | Вход | Fmt | `outDir` / входной чанк | TW | токенов в `:root` | LIVE-файл токенов |
|---|---|---|---|---|---|---|
| `apps` (по умолчанию) | `{admin,mediavault,content-mgmt,settings,portal}.html` | es | `dist/<app>/assets/<app>.js|css` | cm | 24 / **51** / 38 / 21+4 / 31+1+2 | посборочные `*/style.css`, как ниже |
| `shell` | `src/shell/prepaint.ts` | iife | `dist/shell/boot.js` (1.34 КБ) | нет | 0 | — |

~~`lightbox` | `index.html` / `main.ts` | iife | `dist/lightbox.js` + `dist/mediavault-vue.css`~~ — шаг и оба его входа удалены 2026-11-15.

**Один `vite.config.ts`, два шага по `BUILD_STEP`, одна команда.** Пять SPA делят ОДИН граф модулей (16 общих чанков, 1565 КБ не пересылаются пять раз); единственная IIFE — pre-paint boot — осталась отдельным шагом, потому что `format:'iife'` запрещает несколько входов и общие чанки — ограничение роллапа, не наше решение. `cssCodeSplit` теперь **`true`**: при `false` все пять приложений схлопывались в один 376 КБ `assets/style-<hash>.css`, что ломает контракт «свой style.css у приложения» и тащит Tailwind в предзагрузочный портал. Пути, захардкоженные в `templates/**` (13 штук), не изменились.

**`static/vue/src/style.css` УДАЛЁН (2026-11-15)**: это была одна строка, `@import "tailwindcss";`, единственный импортёр — удалённый `src/main.ts`, и ни одного токена `:root` она не объявляла. Tailwind остался только у `content-mgmt` (`vite.config.ts`, `plugins: [tailwindcss()]` в шаге `apps`). Живой слой токенов ручной работы для галерей — `mediavault/style.css` (`:root` `:42-131` = **47** переменных, `[data-theme="light"]` `:137-193` = **32**; перезамерено 2026-11-29, прежние «51 / 33» устарели), плюс посборочные слои из таблицы выше. Итого **15** токенов БЕЗ светлого переопределения (47 в `:root` против 32 в `[data-theme="light"]`; среди них `--font` / `--font-display`), без лестницы отступов, без шкалы теней и без z-лестницы. **`--v2c-*` ПОД ЗАЩИТОЙ — добавляй токены, никогда не переименовывай и не удаляй.** Пиннится десять M3-scale токенов (`--v2c-primary` … `--v2c-shadow`, `__tests__/MediaVaultTokens.test.ts:42-44`, с проверкой, что у каждого есть светлое переопределение), а всего в дереве **35** различных имён `--v2c-*` (плюс локальные `--v2c-bn-*` / `--v2c-ease-*` / `--v2c-focus-ring*`). Перезамерено 2026-11-29: **481** живое чтение `var(--v2c-`, из них **101** внутри `src/portal/style.css`; 39 файлов-читателей, крупнейшие после портала — `mediavault/views/ComicsCatalogView.vue` (54) и `shared/viewer/ComicViewer.vue` (50) (прежние «189 / 73» сняты до комиксового мобильного прохода). `static/css/` УДАЛЁН целиком (2026-11-15) — вместе с `mediavault-vue.css`, файлом на 6 строк (`.lb-img-wrap`), чьё имя коллизировало с именем *выходного* файла Vite и на который grep не находил ни одной ссылки из шаблонов/скриптов/импортов. Шага `lightbox`, который выпускал `dist/mediavault-vue.css`, больше нет (2026-11-15) — как и самого файла в `dist/`.

Оба шага также разделяют: alias `@` -> `./src`; `define: {'process.env': {}}` (заглушка-гард, НОЛЬ чтений `VITE_*` / `import.meta.env` в репо); `emptyOutDir: false` (оба пишут в общий `../dist`, чистит только `cleanAppsOutputPlugin`); `cssCodeSplit` — `true` у `apps` и `false` у `shell`; `chunkFileNames: 'assets/[name]-[hash].js'`; `assetFileNames` переименовывает выпускной `style.css` -> `<app>.css`. `sourcemap` / `minify` / `build.target` — ни в одном; `css.modules` не осталось нигде (был только у удалённого шага `lightbox`). Входные чанки без хеша, ленивые чанки с контент-хешем.
`bun run build` = `vue-tsc --noEmit && vite build && BUILD_STEP=shell vite build`. `concurrently` и скрипты `build:*` удалены. CI: node 22 (vitest 5 требует >=22.12). Скрипта `lint` нет.

Зависимости (2026-11-09): vue 3.5.45, vue-router 5.4, pinia 4.1, vue-i18n 11.4.18, motion-v 2.11.1, vite 8.3.7, vitest 5.1, ts 6.0.3, @types/node 26. Придержаны: `typescript@7` (vue-tsc ходит в `typescript/lib/tsc`) и `happy-dom@21` (убирает `-webkit-text-stroke`, ломает 4 ассерта ContentSearch). Удалены: `@vue/language-server`, `@ibm/plex-sans` (проект на `medeo-font`), `concurrently`.

**Что отдаётся**: `templates/*.html` хардкодят собранные URL; `static/vue/*.html` — только ВХОДНЫЕ файлы сборки, а выпускной `dist/<app>/<app>.html` никогда не отдаётся. Портал отдаёт 3 страницы (home/login/setup) из ОДНОГО бандла (`portal/portal.ts:4` sniff-ит `#mv-home ?? #mv-setup ?? #mv-login`). **`static/vue/admin.html:9` — ЕДИНСТВЕННЫЙ устаревший mount id в дереве**: он несёт `id="admin-app"`, тогда как `src/admin/admin.ts:14` монтирует `#mv-admin-app`, поэтому страница не может стартовать. Проверено совпадение: `mediavault.html:9` и `content-mgmt.html:9` `#app` против `#app`, `settings.html:9` `#mv-settings`, `portal.html:9` `#mv-login`.

## ДИАЛЕКТЫ ТОКЕНОВ РАСХОДЯТСЯ: имя токена никогда не переносимо

| Сборка | `--accent` (тёмная) | `--radius` | текстовые токены | `--bg` |
|---|---|---|---|---|
| portal | `#6366f1` (`portal/style.css:28`) | `20px` (`:51`) + `--radius-sm: 12px` (`:52`) | `--fg` / `--fg-dim` | **градиент**, `linear-gradient(...)` (`:37`) |
| mediavault | `#64b5f6` (`:49`) | `8px` (`:65`) + шкала `--radius-{sm,md,lg,xl,chip}` (`:66,127-131`) | `--text` / `--text2` | цвет (`:43`) |
| admin | `#64b5f6` (`:30`) | `8px` (`:46`) | `--text` / `--text2` | цвет (`:24`) |
| settings | `#64b5f6` (`:33`) | `8px` (`:46`) | `--text` / `--text2` | цвет (`:27`) |
| content-mgmt | `#f59e0b` (`:32`) | `--radius-hero:14px` (`:55`) + `--radius:8px` (`:56`) | `--text` / `--text2` | цвет (`:26`) |

Портал — ЕДИНСТВЕННАЯ сборка, использующая `--fg`/`--fg-dim`, и единственная, чей `--bg` не цвет. content-mgmt — единственная сборка, определяющая `--shadow` (`:38`) / `--overlay` (`:39`), и единственная с z-лестницей (`--z-sticky` `:64` .. `--z-toast:10000` `:69`). Никогда не копируй ссылку на токен между сборками в расчёте, что имя разрулится — в mediavault `--shadow`, `--overlay` и все три имени `--primary*` не разрешаются ни во что.

**`Do not remove` — ТЕХНИЧЕСКОЕ.** `:root`-блоки держатся посборочно, без общего файла токенов, и этот комментарий несёт нагрузку: вьюхи ссылаются на собственный токен как на `var(--x, fallback)` САМО-ссылку, поэтому неопределённый `--x` становится ЦИКЛИЧЕСКИМ `var()` -> гарантированно-невалидным -> браузер выкидывает всё объявление (прозрачный фон, рамка 0px). Удаление фатально, а не косметика. Тёмная тема — ПО УМОЛЧАНИЮ: никакого `prefers-color-scheme` нигде ни в одной сборке (упоминается только в ассертах тестов); светлая — опциональный `[data-theme="light"]`, объявленный ПОСЛЕ `:root` (та же специфичность, решает порядок в исходнике). Тема персистится через `POST /api/theme`.

## ОБЩИЙ СЛОЙ (импорт между сборками, никогда не дублировать)

`shared/api.ts` — каноническая поверхность fetch (`ApiError`, `errorMessage`, `requestJson`, `postJson`, `postMultipart`, `mutateJson`) и хранит намеренную особенность С СОХРАНЕНИЕМ АРНОСТИ на `:36` и `:70`: `arguments.length < 2 ? fetch(url) : fetch(url, init)`, потому что сьюты ассертят арность вызова мока. Никогда не «упрощай» её до `fetch(url, init)`. Никакой конфигурации base-URL, никаких `credentials`: все вызовы — корневые относительные `/api/...` по same-origin сессионной куки. **CSRF теперь есть**: `shared/csrf.ts` (`withCsrf()`) зеркалит `csrf`-cookie в `X-CSRF-Token`, а `templates/shared/csrf.html` делает то же для голых `fetch`/легаси-страниц. Новый мутирующий вызов мимо `api.ts` обязан отправить заголовок, иначе 403 `csrf_failed`.
`window.Lb` / `window.__lbState` объявлены в `lightbox/mount.ts:70-78` (`declare global`), НЕ в `src/main.ts` (удалён), а заметка в `src/globals.d.ts:8`, утверждающая иное, устарела. `mountLightbox()` (`mount.ts:91`) идемпотентен благодаря модульной `let mounted = false` (`:82`), присваивает `window.Lb = {open, close}` на `:132`, монтирует отвязанный `<div data-v-lightbox="true">`, авто-закрывается по `popstate`. `LbOptions` (`mount.ts:7-34`) = 26 опциональных колбэков + 29 обязательных полей, копируются в реактивное состояние на `open()`. У портала НЕТ Pinia (`portal/store.ts:27` — обычный `reactive()`); остальные четыре SPA используют `defineStore`.

## TS / i18n / иконки / анимации

- `tsconfig.json`: `strict` + `verbatimModuleSyntax` + `isolatedModules` + `strictTemplates` -> `import type` ОБЯЗАТЕЛЕН для импортов только-типов. Иконки: только `@phosphor-icons/vue` (**74 импортирующих файла**, перезамерено 2026-11-29 `grep -rl`; было 55 на 2026-10-08). PrimeVue/PrimeIcons НЕ зависимость; единственные его упоминания — негативные ассерты в `__tests__/GalleryV2Motion.test.ts:143-144`, а тот сьют **удалён**, так что сегодня упоминаний нет вовсе. `PRIMEVUE-LLM.md` — хвост.
- `prefers-reduced-motion: reduce` — самое часто встречающееся условие: **226 вхождений в 114 файлах** (`.vue`/`.ts`/`.css`, перезамерено 2026-11-29; было «116 в 66»). Каждая анимация требует гейта. e2e форсирует его через `test.use({reducedMotion:'reduce'})` (`tests/e2e/home-freeze.spec.ts:92`).
- i18n: `src/i18n/index.ts` — ОДИН инстанс, локаль из `document.documentElement.lang || 'en'`, общий для всех SPA-входов. Сборка lightbox НЕ регистрирует i18n (легаси-страницы используют `window.Shared.t()` + `_i18nData`). `locales/en.json` и `ru.json` имеют идентичные наборы ключей (проверено полным diff наборов путей: 0 ключей с любой стороны). **Замерено 2026-11-29: по 1199 строк, 1059 листовых ключей, 7 неймспейсов** в порядке следования в файле — `admin`, `settings`, `common`, `cm`, `mv`, `portal`, `auth` (наборы путей `en`/`ru` совпадают полностью). ~~**Рабочее дерево ТЕРЯЕТ неймспейс `portal`** ... Этот пробел — причина всех 27 падений vitest: `t('portal.setup.next')` и прочие рендерятся как литеральные строки ключей.~~ **РЕШЕНО 2026-10-12.** `portal` вернулся — восстановлен слиянием неймспейса из HEAD в оба файла на исходной позиции (между `mv` и `auth`); 124 листа `portal.*`, и каждый ключ, на который ссылается код, разруливается. Этот единственный пробел и БЫЛИ все 27 падений vitest. Цифры 2026-10-08 (976 строк, 857 листовых ключа, 6 неймспейсов) описывали дерево, пока `portal` отсутствовал, и **устарели**: дерево теперь ещё и ВПЕРЕДИ HEAD, у которого 823 строки / 704 листовых ключа с теми же 7 неймспейсами. Хенд-синк с бэкендом `src/app/i18n.py` `LOCALE` (`:16`) тем же коммитом.
- Монолиты (`git ls-files` + `wc -l`, перезамерено 2026-11-29): **26 файлов свыше 900 строк**. Топ: `mediavault/views/gallery/ui/GalleryGrid.vue` **2740** (САМЫЙ большой в дереве), `mediavault/views/gallery/ui/GalleryTile.vue` 2443, `shared/viewer/ComicViewer.vue` 1991, `components/Lightbox.vue` 1955, `mediavault/views/gallery/ui/SettingsToolbar.vue` 1829, `mediavault/views/gallery/core/transition/use-grid-transition.ts` 1809, `content-mgmt/views/ComicsEditorView.vue` 1595, `__tests__/Lightbox.test.ts` 1561, `components/LightboxMobile.vue` 1550, `mediavault/views/ComicsCatalogView.vue` 1423. Прежние цифры (1671 / 1550 / 1419 / 1252 / 1229 / 1169 …) сняты до этой работы и устарели. Разбивай по существующим швам; держи `defineExpose` и экспорты типов стабильными. `static/vue/components.d.ts` — устаревший хвост `unplugin-vue-components` (плагин не в package.json, одна целевая строка исчезла) — игнорируй.

## ТЕСТЫ

`vitest.config.ts`: happy-dom, `globals: true`, `include: ['src/**/*.{test,spec}.{js,ts}']`. Многие сьюты ассертят «сырые» строки CSS-селекторов через локальный хелпер `cssBlock()`, так что переименование селектора ломает тесты. **Сьютов в git — 196** (`git ls-files`, 2026-11-29). **Последний реальный прогон — 2026-11-04 под bun 1.4.4: 133 passed files / 1662 passed tests / 1 failed, 2 expected-fail (134 файла, 1665 тестов)**; единственный красный — `ComicViewerSpread.test.ts` (рассинхрон кода и теста, см. раздел ГАЛЕРЕЯ), то есть «ничего красного нет» больше не верно. Замер 2026-10-16 (`132 passed files / 1649 passed tests, 0 failed, 2 expected-fail, 1651 collected`) был ДО кнопки `Full screen` и до 62 новых сьютов — хранится как история. Прогон 2026-11-29-работы в этом проходе НЕ делался, так что актуальное число зелёных файлов тут не утверждается: гоняй `bunx vitest run`. ~~Базовая линия 2026-10-08: 3 упавших файла / 27 упавших тестов (`HomeApp` 9, `portal` 17, `WarningBanner` 1), 137 passed files / 1305 passed tests.~~ **РЕШЕНО 2026-10-12** — все три красных файла были про отсутствующий i18n-неймспейс `portal`, теперь восстановленный; те цифры — запись того, какой была красная базовая линия. Галерея ни разу не замешана: **71 сьют** галереи / masonry / тайлов / стены (`git ls-files | grep -cE 'Gallery|Masonry|gallery'`, 2026-11-29) проходил тогда и проходит сейчас.

e2e: `tests/e2e/playwright.config.ts`, **Firefox** (один проект; chromium в кэше Playwright не установлен), viewport 1280x800, `baseURL` на `:5050`. **5 spec-файлов на диске, все в git, 0 не в git** (`admin`, `home-freeze`, `lightbox`, `metrics`, `spa-smoke`) плюс 8 снапшот-PNG и одна CSS-базовая линия. Спеки сами себя скипают без живого сервера; живые креды `admin`/`admin` (НЕ pytest-овские `admin`/`admin123`). Спеки e2e для галереи по-прежнему нет, так что галерею автоматически ничто не гвардит; браузерный проход 2026-10-12 был ручной сессией при 1440x900, не автоматом.

CI лежит в `.gitea/workflows/` (`ci.yml`, `docs.yml`) — **никакого `.github/` вообще нет**. `ci.yml` гоняет `bun install --frozen-lockfile` -> `bun audit --audit-level=high` -> `bunx vitest run` -> `bun run build`; **Playwright e2e в CI не гоняется**, значит ни один автоматический проход галерею не гвардит. Гейт аудита КРАСНЫЙ с 2026-11-04 (vite 8.2.2, vue-i18n 11.4.10) — ровно так же краснел и `npm audit`, который он заменил, так что это не регрессия миграции; чтобы позеленить, надо поднимать версии зависимостей.

## АНТИ-ПАТТЕРНЫ

- Никакого `.desktop-only` во Vue: в CSS оно теперь НЕ существует вовсе — `static/css/mediavault.css` и `templates/shared/gallery.html` удалены (2026-11-15 и `9a213de`), остались только упоминания в KB/комментариях под `src/`. Адаптивность Vue = **287 вхождений `@media` в 117 файлах** (`.vue`/`.ts`/`.css`, перезамерено 2026-11-29; было «120 в 69») + `useMediaQuery` (matchMedia) + `useViewportSize` (ResizeObserver на documentElement).
- **`window.innerWidth` ЗАПРЕЩЁН по всему проекту и ПРОГОНЕН ТЕСТАМИ**: **18 сьютов** содержат `/innerWidth/` (15 из них — `expect(...not.toMatch)`): 11 из прежних 12 (`GalleryUiSidebarGeometry` больше его не упоминает) плюс `__tests__/{SearchSamplesOverlay,GalleryCoreAltPack,GalleryUiChromeAutohide,GalleryUiMobileChrome,GalleryTileLongPagePan,GalleryPaginationJump,SearchMobileLayout}.test.ts`. Чтений в коде **ноль**: все **19** не-тестовых вхождений в `src/` — комментарии, говорящие, что он запрещён, в **16** файлах (`components/{Lightbox,LightboxGallery}.vue`, `composables/useViewportSize.ts`, `mediavault/{components/ContentSearch.vue,stores/useGallery.ts}`, `portal/HomeApp.vue`, `shared/viewer/immersive.ts` и девять под `mediavault/views/gallery/` — `SettingsToolbar.vue` и `GalleryGrid.vue` по два раза); перезамерено 2026-11-29 — две константы в самом коде (`core/toolbar-tiers.ts:15`, `shared/viewer/immersive.ts:24`) всё ещё говорят «12 suites», это устаревший комментарий. Единственное реальное чтение в репо упоминается как легаси — `static/legacy/shared/gallery/gallery.js:285` — но и того файла больше нет (`9a213de`), так что реальных чтений в дереве **0**.
- **Никакого `backdrop-filter` / `backdrop-blur` на поверхности grid или тайлов галереи — запрещено начисто**: bento-зона фото, где это раньше допускалось, удалена вместе с gen2. Больше нигде в галерее не разрешено.
- Tailwind v4 существует ТОЛЬКО в lightbox и content-mgmt. Никаких `tailwind.config.*`, никаких `postcss.config.*`, никаких `@theme` где-либо: v4 — zero-config, а слой токенов сделан вручную. Никогда не добавляй Tailwind в mediavault / admin / settings / portal.
- **Никакой новой npm-зависимости без явного одобрения пользователя.** `@ibm/plex-sans` + `@fontsource/unbounded` уже в `package.json`, и их использование теперь **ратифицировано**, это не открытый вопрос: владелец решил 2026-10-08, что mediavault — целостная двухсемейственная система — **IBM Plex Sans для текста, Unbounded для заголовков** (`--font` / `--font-display`, Unbounded первым). Пиннит `__tests__/MediaVaultFonts.test.ts`. Остальные четыре сборки берут шрифты из npm-пакетов через Vite (`static/fonts/` УДАЛЁН 2026-11-15 вместе с
`static/css/base.css` — единственным его потребителем); не «унифицируй» их.
- Не копируй хелпер из `shared/` в папку отдельного SPA; чини его в `shared/`. Не удаляй и не переименовывай токены `:root`, помеченные `Do not remove.`
- Не анимируй без гейта reduced-motion, даже fade. Не используй value-`import` для типа. Не коммить `dist/`. Не трогай гард арности fetch в `api.ts`; не переименовывай селекторы, которые ассертит `cssBlock()`, не пропатчив тесты.
- Не ломай контракт `window.Lb` / `window.MediaVaultLightbox`: живой потребитель — `lightbox/mount.ts` и SPA-входы, которые его монтируют; легаси-стек в `src/shell/` с 2026-11-15 урезан до `logger.ts` + `bootConfig.ts` (`window.Shared`/`window.MediaVaultTags` больше не существуют, `window.Lb` к ним никогда не относился).
