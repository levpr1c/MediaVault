# MediaVault SPA (`static/vue/src/mediavault/`)

Галерея + комиксы + оболочка поиска. Своя сборка (`vite.mediavault.config.ts` -> `dist/mediavault/assets/*`), отдаётся через `templates/mediavault.html`. Вход `mediavault.ts`: `mountLightbox()` -> `createApp(MediaVaultApp)` -> pinia -> общий `i18n` -> router -> `MotionPlugin` -> `mount('#app')`. Без Tailwind (он есть только у сборок lightbox + content-mgmt).

**ПЕРЕЗАМЕРЕНО 2026-10-16.** Каждая цифра ниже снята с файловой системы той датой. Прошлая редакция этого файла описывала **шов на 147 строк, монтирующий `GalleryToolbar` и `GalleryWall`** — ни одного из этих компонентов больше нигде в дереве нет, и всё это описание заменено.

> ✅ **Живая галерея В GIT — с `d24c926`.** До того коммита `git ls-files static/vue/src/mediavault/views/gallery` выдавал **0**, а все 33 файла существовали только на диске, так что один `git clean -fd` уничтожил бы галерею без единой записи в reflog. Угроза закрыта; остаётся обычное правило — читай `git status` перед любым `git clean` / `git stash` / blanket `git checkout`.

## РАЗМЕР — замерено ПОСЛЕ коммита дерева, так что `git ls-files` снова честен

| Замер | Значение |
|---|---|
| `.ts` + `.vue` на диске = в git | **51 файл / 15539 LOC** (нечего «не в git» здесь больше нет) |
| `style.css` | 498 строк |
| `views/gallery/` | 28 `.ts`/`.vue` + 5 `.css` / **9749 LOC** `.ts`/`.vue` — в git с `d24c926` |
| сьюты галереи под `src/__tests__/` | `GalleryUi*`, `GalleryCore*`, `GalleryTile*`, `GalleryPort*` и остальная семья `Gallery*` — **46 файлов**, в git с того же коммита |

С 2026-10-04 по 2026-10-16 эта директория была причиной, по которой `git ls-files` нельзя было считать правдой: он
перечислял **69** путей `.ts`/`.vue`, из которых **46 на диске больше не существовали** (мёртвая генерация `views/gallery-v2/`,
`components/gallery/{GalleryTagChips.vue,galleryTags.ts}`, `composables/useGalleryTags.ts`)
и **пропустил 28** из 51 живых файлов. Обе ошибки взаимно погасились в `d24c926`; если будущее дерево снова окажется грязным,
та же осторожность в силе — **используй `find`, используй `ls`, используй файловую систему.**

```
mediavault/
├── mediavault.ts        entry (18)
├── router.ts            54 lines; 5 routes, ONE of them a gallery
├── MediaVaultApp.vue    shell (102): AppHeader app="mv" + RouterView - owns the ONLY AppHeader
├── style.css            498, LIVE token layer for this build
├── corners.css, tile-shadow.css
├── stores/              useGallery.ts 593 - the single Pinia store (committed in d24c926)
│                        + useMediaVaultStore.ts 67
├── utils/               shellAuth.ts 161 (fails OPEN by design)
├── hooks/               useSearch 385 / useDownload 241 / usePlugins 82
├── components/          ComicViewerModal.vue 370 + 5x ContentSearch*.vue + gallery/
│   └── gallery/         density.ts 103 + useLightboxBridge.ts 444 - both still tracked-and-present
└── views/
    ├── ComicsCatalogView.vue 613, ComicReaderView.vue 261
    ├── search/          SearchView.vue 10 + ContentSearchShared.ts 53
    └── gallery/         THE ONLY Vue gallery - 33 files - tracked since d24c926
        ├── GalleryView.vue     21   re-export only
        ├── ui/                 22   the real chrome (GalleryView.vue 599, GalleryTile.vue 1550)
        └── core/               10   no Vue, no DOM, no timers:
                                     data/media.ts, layout/{masonry,use-grid-layout,density}.ts,
                                     lightbox/bridge.ts, pagination/window.ts,
                                     preview/{thumb-ratio,use-hover-preview}.ts, store/prefs.ts, types.ts
```

## РОУТЫ — 6 маршрутов, ОДНА галерея

`router.ts` — фабрика (`createMediaVaultRouter(history = createWebHistory('/mediavault/'))`), все вьюхи ленивые, **ни на одном маршруте нет `meta`**.

| Путь | Компонент | Состояние |
|---|---|---|
| `/` и `/comics/` | `views/ComicsCatalogView.vue` | live |
| `/comics/:id` | `views/ComicReaderView.vue` | live |
| `/search` | `views/search/SearchView.vue` | live |
| `/new` (`router.ts:44`) | `views/new/NewSearchView.vue` | live — поиск v2, РЯДОМ с `/search`, не вместо него |
| `/gallery` | `views/gallery/GalleryView.vue` | единственная Vue-галерея; `/gallery-v2` и `/gallery-vue` УДАЛЕНЫ из роутера (`98e786b`), а не перенаправлены |

**`views/new/` — вторая поверхность поиска, и она не трогает первую.** `/search` монтирует
`components/ContentSearch.vue` и ищет по ЛОКАЛЬНОЙ библиотеке, открывая локальные файлы; `/new` спрашивает
САЙТЫ (`/api/new/top-tags|tags|posts|advance`) и открывает их страницы. Каталог: `api.ts` (единственное
место, где живут пути и `fetch`), `types.ts` (только поля контракта), `use-new-search.ts` (состояние +
sequence-гард от гонки запросов), `advance.ts` (водяной знак — чистая функция), `tags.ts` (набор полосы:
разные категории, порядок по count), `format.ts`, `views/new/components/*`. Мока нет в `src/` вообще:
и тесты, и скриншоты подменяют сеть на границе (`globalThis.fetch` / Playwright `page.route`).

На сервере `src/app/routes/pages.py` отдаёт ДВЕ страничные оболочки галереи/поиска: `/mediavault/gallery` (Vue-галерея) и `/mediavault/new` (поиск v2, та же `mediavault.html` и то же право `search`, что у `/search`). Маршрутов `/mediavault/gallery-vue` и `/mediavault/gallery-v2` больше нет — удалены в `98e786b`, а не перенаправлены; старый букмарк получает 404.

`/mediavault/gallery` (легаси vanilla JS) связана только из навигации (`MediaVaultApp.vue:20`). **Её НИКОГДА нельзя удалять** (владелец: «legacy НЕ удалять ни при каких условиях») — она остаётся фолбэком на неопределённый срок. Никогда не добавляй второй `AppHeader`; `MediaVaultApp.vue` владеет единственным. Слот `#nav` заполняет ТОЛЬКО он (content-mgmt и settings свой слот не передают), поэтому четвёртый пункт «Новое» ни в одну другую сборку не попадает.

## ШОВ СБОРКИ — `views/gallery/GalleryView.vue` это реэкспорт на 21 строку

`views/gallery/GalleryView.vue` — 21 строка: один `import` плюс `<GalleryView/>`. **Настоящий шов сборки — `views/gallery/ui/GalleryView.vue` (599 строк)**, и ничто другое в дереве эту роль не играет.

`ui/GalleryView.vue` монтирует, в этом порядке (импорты `:24-31`, шаблон `:82-218`):

1. `GalleryBackground` — СТАТИЧНЫЙ фон: виньетка варианта C из `.slim/deepwork/foundation/mockups/gallery-backgrounds.html` (центр не тронут, края темнеют), своя ослабленная декларация для светлой темы. Был анимированный дрейф двух блобов + пауза дрейфа на время полёта (`data-drift`) — сняты 2026-11-14; см. `GalleryUiFxMotionGates.test.ts`
2. `GallerySidebar` — теги по категориям (`:123`)
3. `GalleryChrome` — липкая обёртка chrome (`:136`), внутри которой сидит `SettingsToolbar` (`:182`)
4. `GalleryPagination placement="above-wall"` (`:191`) **и** `placement="below-wall"` (`:218`) — тот же компонент дважды, `placement` — весь его контракт
5. `GalleryGrid` (`:203`) — стена
6. `GalleryEmptyState` (`:215`) — сама себя гейтит

**`GalleryToolbar.vue` и `GalleryWall.vue` не существуют.** Работа тулбара переехала в `ui/SettingsToolbar.vue` (909 строк), чьи контролы — **Density / Sort / Grid / Fit** (`:173`, `:191`, `:196`, `:210`), где `GRID_LABELS` = `masonry | fixed` (`:139-140`), а Fit показан только в режиме `fixed`. В нём живёт комментарий, ссылающийся на `GalleryToolbar.vue:74` как на источник текстов меток — ссылка на УДАЛЁННЫЙ файл.

Корень — `<div>`, а не `<main>`: `MediaVaultApp.vue` уже оборачивает маршрутизируемую вьюху в `<main class="mv-main">`, а два ориентиров на одну страницу — дефект доступности. Состояние «сайдбар открыт» держит `ui/use-gallery-sidebar-toggle.ts` (48).

Локальные для вьюхи композиционные хуки, все под `ui/`: `use-gallery-caption-measure.ts` (235), `use-gallery-card-style.ts` (411), `use-gallery-priority-tags.ts` (324), `use-gallery-sidebar-groups.ts` (584), `use-gallery-sidebar-toggle.ts` (48), плюс `chrome-shape.ts` (335). Прежние `useGalleryWall` / `useGalleryDensity` / `useGalleryHoverOverlay` / `useGalleryMetaStrip` / `useGalleryToolbar*` / `useGalleryWall*` хуки **исчезли**; любое упоминание их игнорируй.

## РАСКЛАДКА — row-major, доставленный АБСОЛЮТНЫМИ БОКСАМИ

**ROW-MAJOR ОБЕСПЕЧЕН.** Владелец объявил его священным 2026-09-19 («ROW-MAJOR sacred, самая важная часть»). Каждая более ранняя генерация его срывала, раздавая карточки по JS-колонкам с `i % cols` (легаси `gallery.js:348`, gen1 `FlowGrid.vue`, gen2 `V2MasonryGrid.vue`), так что первая карточка каждой колонки сидела на DOM-индексе 0 / 567 / 1134 / 1700 / 2266 — **шаг в 567 узлов**: порядок Tab и скринридера проходил 567 карточек по колонке 1, прежде чем добраться до колонки 2. Те файлы удалены; замер сохранён, чтобы никто не вернул упаковщик, работающий по колонкам.

Живой упаковщик — `views/gallery/core/layout/masonry.ts` (**244 строки**):

- он вычисляет `const column = index % columns` и пушит размещения **в порядке индекса**, каждое несёт абсолютные `x` / `y` / `width` / `height` (`x = column * (colWidth + gap)`, `:225-231`).
- `ui/GalleryGrid.vue` (**383**) рендерит `v-for="entry in tiles"` прямо по тому массиву и позиционирует каждую плитку абсолютно. **Порядок DOM == порядок элементов == визуальный порядок слева направо**, без обёрток по колонкам, воссоздающих шаг.
- Курсор продвигается на **ЗАНЯТУЮ** высоту, а не на высоту бокса: `height` остаётся боксом медиа, в который плитка рисуется, а `extraHeightAt` добавляет всё, что свисает ниже него (пластина подписи `below`), прежде чем в той же колонке будет размещён следующий элемент. При опущенном `extraHeights` она нулевая, так что закреплённые размещения не меняются.
- Второй режим, `fixed`, живёт в `core/layout/use-grid-layout.ts` (**508**): жёсткая квадратная сетка на **4 дорожки** (`:14`), `ratio` намеренно никогда не читается, потому что fixed-ячейки квадратны по определению. Тот же файл владеет решением `objectFit` — в masonry всегда `'cover'`, в fixed — `fit` из хранилища (`cover | contain`).
- `core/layout/density.ts` (**35**) владеет `DENSITY_WIDTHS` S 160 / M 220 / L 300 и `DENSITY_TARGET_WIDTH` (реэкспорт хранилища на `stores/useGallery.ts:156`).
- `core/pagination/window.ts` (115) вычисляет оконный пейдж; `core/preview/{thumb-ratio.ts 70, use-hover-preview.ts 435}` владеют фолбэком пропорций и hover-превью.

`static/vue/src/components/masonry-wall.vue` (383 строки) всё ещё имеет **два режима**, выбираемых проп-ом `layout` — но **галерея больше не использует этот компонент вовсе**:

| режим | проп | потребители | состояние |
|---|---|---|---|
| `column` | по умолчанию | **5 продакшн-файлов, 6 точек монтирования**: `content-mgmt/components/tabs/FilesTab.vue`, `content-mgmt/components/tabs/ComicsTaggerTab.vue`, `content-mgmt/components/tagfetch/AutoResultsGrid.vue`, `content-mgmt/views/ComicsEditorView.vue`, `mediavault/components/ContentSearchResults.vue` | **НЕ ТРОГАТЬ** — замер по кратчайшей колонке, пиннит `__tests__/MasonryWallColumnMode.test.ts` |
| `grid-span` | `layout="grid-span"` | **0 продакшн-потребителей** | галерея переехала на `GalleryGrid` + `core/layout/`. Его упоминают только сам `masonry-wall.vue`, `masonryWallLayout.ts` и `composables/useMasonry.ts` |

Вся арифметика `grid-span` по-прежнему живёт в `static/vue/src/components/masonryWallLayout.ts` (**264 строки** — более ранняя редакция этого файла говорила 191, снято до того, как приземлилась in-flow полоса подписи) и по-прежнему чистая и полная — у неё просто не осталось галерейного потребителя:

- `ASPECT_MIN = 0.55`, `ASPECT_MAX = 2.3333` — граница кропа 21:9
- `ROW_UNIT_FALLBACK = 20`; pitch = `20 + 12 = 32px`
- `maxSpan = max(1, floor(colWidth * MAX_TILE_ASPECT / pitch))` с `MAX_TILE_ASPECT = 1.8`
- `rowSpanFor` (`:161`) больше не ОКРУГЛЯЕТ: он ищет среди `1..cap` спан, чей бокс по пропорциям ближе всего к пропорции пейлоада **в лог-пространстве**, потому что округление минимизировало линейную ошибку и несоразмерно вознаграждало короткую сторону (`:139-160` хранит замер по 2832 строкам: средняя видимая площадь 93.41% → 95.01%). `rowGap` стал ОБЯЗАТЕЛЬНЫМ аргументом ровно затем, чтобы старый `round(colWidth/aspect/pitch)` не вернулся — он выбрасывал член `rowGap` и выходил на 12px короче на каждой плитке
- `resolvedColWidth` меряет РЕАЛЬНУЮ дорожку, а не плотностную цель
- `clampAspect` возвращает 1 для `NaN` (гард `> 0` его не ловит — каждое сравнение ложно)
- `rowSpanFor` несёт явные гарды `Number.isFinite` (`:171`, `:173`, `:188`)
- `captionSpanFor` (`:132`) добавляет дорожки in-flow полосы подписи, с clamp по `SPAN_SEARCH_LIMIT = 512` (`:117`); `planGrid` размещает монотонным курсором и берёт ту полосу как `extraSpan` (`:207-217`); `dense` намеренно отсутствует (`:194-199`)

Правила, за каждым стоит записанный провал:

- **`grid-auto-flow: dense` остаётся ВЫКЛ.** `masonryWallLayout.ts:194-199` (и повторение на `:234`) объясняет почему: dense достраивает ранее возникшие дыры — это ровно та расходимость визуального/DOM-порядка, для устранения которой этот режим и существует. По-прежнему ассертится для пути `masonry-wall`.
- **`grid-auto-rows` — это `var(--row-unit, 20px)`, и `--row-unit` выбрасывается из JS** (`gridWallStyle`, `:162-177`), так что JS-овая и реальная дорожка не могут разойтись никогда. Форма «голого» var без фолбэка переполняла высокие тайлы в gen1. Это про `masonry-wall.vue`; живая галерея позиционирует абсолютно и никаких дорожек рядов не использует.
- **Никакого `max-width` ни на вьюхе, ни на стене.** Full-bleed: кап `min(1060px, …)` убил gen4, и gen1 боролся с тем же капом; гард-сьюты отзывчивости запрещают и кап, и `100vw`/`100vh`.
- **Разрешай тайл по `data-path`, никогда по индексу соседа.** Группировка masonry по колонкам уничтожила тождество индексов.

## ХРАНИЛИЩЕ / ПУТЬ ДАННЫХ / ПЛОТНОСТЬ / ПЕРМИШНЫ / ЛАЙТБОКС

`stores/useGallery.ts` (**593 строки**, закоммичена в `d24c926`) — ЕДИНСТВЕННОЕ Pinia-хранилище галереи и **ДЛЯ КОДА ЛОКАЛЬНОГО К ВЬЮХЕ РЕАД-ОНЛИ**; отличающееся поведение — в локальный хук под `views/gallery/`. Целостный spread хранилища втягивает состояние выбора назад в общий инстанс. Он реэкспортирует `DENSITY_TARGET_WIDTH` из `views/gallery/core/layout/density` (`:156`), чтобы у вьюх был единственный импортный адрес.

- **Живой путь загрузки тянет ВСЮ коллекцию, страницами по 200, и пагинирует накопленный массив на клиенте.** `views/gallery/core/data/media.ts` (281) записывает решение и его причину на `:14-21`: сервер ограничивает `per_page` до 200, так что 2832 строки прибывают ~15 последовательными запросами. Хранилище моделирует это как feed — `total` / `complete` (`useGallery.ts:141-143`, `complete: rows.length >= total` на `:374`) — и каждый нисходящий computed (`filtered` → `sorted` → `paged`, `pageCount`, а равно и `GalleryPagination`, и `GalleryEmptyState`) сохраняет смысл только потому, что видит всю коллекцию. **«Fetch-all запрещён» — СТАРОЕ правило, и здесь оно больше не держится** — прочти `core/data/media.ts`, прежде чем «починить» обратно.
- Сервер ТЕПЕРЬ принимает серверные фильтры `tagged` / `untagged`, применённые как SQL-предикаты, так что `total` и `pages` считают ФИЛЬТРОВАННЫЙ набор, и отдаёт построчный флаг `fetched` (`_has_non_meta_tags`, определён в `src/app/database.py:187`). Старый дефект `fetched`-только-у-клиента закрыт — см. KNOWN GAPS.
- `setPerPage` зажимает (`:489`). `gridMode`, `density` и `fit` живут в `core/store/prefs.ts` (194), который валидирует каждое персистимое значение через `oneOf(...) ?? fallback`, так что один испорченный ключ не уносит сохранённое значение другого. Дефолты: `gridMode: 'masonry'` (`:120`), `density: 'm'` (`:121`), `GRID_MODES = ['masonry','fixed']` (`:102`).
- Плотность намеренно НЕ забота цвета/токена: `components/gallery/density.ts:11` `DENSITY_WIDTHS` S 160 / M 220 / L 300 → `--thumb-col-width`, персистится под `mediavault_thumb_size`, храня ЧИСЛОВУЮ СТРОКУ ШИРИНЫ ('160'|'220'|'300', `:64`), чтобы легаси-JS-галерея читала то же значение. Никогда не храни букву. Файл — 103 строки и по-прежнему таскает `BENTO_DENSITY` / `DENSITY_TARGET_H` от удалённой gen2; живая часть — masonry-лестница.
- `components/gallery/useLightboxBridge.ts` (444, в git и присутствует) мостит в `window.Lb`; `views/gallery/core/lightbox/bridge.ts` (130) — половина на стороне галереи. `mediaUrlFor()` строит `/api/media?path=` = ОРИГИНАЛЬНЫЙ ФАЙЛ; корректно только для hover-превью `<video src>` и анкеров скачивания. **Карты обязаны ходить по `/api/thumbnail?path=`.**
- `utils/shellAuth.ts` (161) читает `data-role` / `data-permissions` с `#app` и **fall'ит OPEN по дизайну**: пустой атрибут = разрешено, потому что настоящий гейт — бэкенд. Не «чинь» его в deny-by-default.

## ДВЕ СВОИ НАСТРОЙКИ — шрифты и стиль карточки

**Шрифты: Medeo Sans для текста, Unbounded для заголовков.** Решение владельца датировано **2026-10-08**. `style.css:7` импортирует `@ibm/plex-sans`, `:15-17` импортируют `@fontsource/unbounded` на 400/600/700. `--font` = `'Medeo Sans',sans-serif` (`:66`), `--font-display` = `'Unbounded','Medeo Sans',system-ui,sans-serif` (`:76`) — **Unbounded первым**, потому что перестановка порядка молча убивает иерархию заголовков. Вордмарк в шапке берёт `var(--font-display)`. У обоих шрифтовых токенов намеренно нет светлых переопределений: шрифты остаются нейтральными к теме. Пиннит `__tests__/MediaVaultFonts.test.ts`. Это ратифицированная двухсемейственная система, а не остаточный дрейф.

**Стиль карточки против simple (против below): один владелец, существующий ключ `show_gallery_tags`, тумблер в SETTINGS.**

- Бэкенд: `src/app/config.py:199` поставляет его как `False`, `:254` делает `setdefault`; `src/app/services/settings_ops.py:27` / `:38` перечисляют его в принимаемых и `:50-62` нормализуют как **`bool | 'card' | 'simple' | 'below'`** — он больше НЕ простой bool. (Комментарий в `settings_ops.py:55`, ссылающийся на `config.py:186`, устарел; настоящий дэфолт — `:199`.)
- Владелец: `static/vue/src/settings/components/GalleryCardStyleToggle.vue` через `settings/stores/useSettingsStore.ts:75-123`, который пишет ТОТ ЖЕ ключ (`save({ show_gallery_tags: style })`). Общий словарь живёт в `src/shared/galleryCardStyle.ts`.
- Галерея — ЧИТАТЕЛЬ: `views/gallery/ui/use-gallery-card-style.ts` (**411**) делает один `GET /api/settings` на загрузку SPA, строго разруливает на `=== true` и приземляется в `simple` при отсутствии, `null`, `false`, офлайне, 401 и битом теле. `card` = постоянная полоса мета; `simple` = только полоса по hover/focus; `below` = пластина подписи под тайлом. Дэфолт `False`, значит — **simple**.

НЕ клади это в тулбар. «Grid»-контрол тулбара — это `gridMode` хранилища (`masonry | fixed`) — АЛГОРИТМ УПАКОВКИ, другая настройка с другим владельцем.

## ДИЗАЙН-ТОКЕНЫ — `style.css`

`mediavault/style.css` — живой слой токенов этой сборки. Замерено сегодня: `:root` = **строки 42-131, 51 токен**; `[data-theme="light"]` = **строки 137-194, 33 токена**, объявлен после `:root` при той же специфичности, решает порядок в исходнике. Тёмная — дэфолт; никакого `prefers-color-scheme` нигде нет.

«Do not remove» — техническое: вьюхи сами-ссылаются на собственный токен как `var(--x, fallback)`, так что удаление делает объявление ЦИКЛИЧЕСКИМ, и браузер выкидывает его целиком.

**ПОД ЗАЩИТОЙ, никогда не переименовывать и не удалять:** 10-токенная M3-индиго шкала `--v2c-*` (`:77-86`, светлые переопределения `:162-171`), `--glass-bg`/`--glass-border`, `--input-bg`/`--input-border`, `--font`, `--font-display`. **ДОБАВЛЯЙ токены, никогда не переименовывай и не удаляй.** `--v2c-primary` теперь ЕДИНСТВЕННЫЙ `--v2c-*`, У КОТОРОГО ЕСТЬ светлое переопределение (`style.css:151-163` хранит решение); утверждение родительской KB, что его нет, устарело.

Замеренные дефекты этого слоя, все ещё открыты:
- **`--primary`, `--primary-alpha`, `--primary-hover` читаются 21 раз в этой сборке и НЕ ОПРЕДЕЛЕНЫ НИГДЕ.** Все 21 чтения — в пяти файлах `components/ContentSearch*.vue` — фича content-mgmt по происхождению, переехавшая в эту директорию. Каждое чтение молча разрешается ни во что.
- **`--shadow` и `--overlay` здесь НЕ ОПРЕДЕЛЕНЫ.** Что есть — `--v2c-shadow`, `--tile-shadow`, `--tile-shadow-hover`. content-mgmt свои `--shadow` / `--overlay` определяет, но имена между сборками не переносимы.
- **18 токенов `:root` БЕЗ светлого переопределения** (51 объявлен в `:root`, 33 в light): `--font`, `--font-display`, `--radius`, `--radius-{sm,md,lg,xl,chip}`, `--transition`, `--theme-transition`, `--danger`, `--success`, `--warning`, и все 5 `--pt-*`.
- Нет лестницы отступов, нет шкалы теней, нет z-лестницы.
- Утилиты `.fx-*` (shine, underline, spring, stagger, ripple-ink) шипятся здесь, гейтнутые одним блоком `@media (prefers-reduced-motion: reduce)`.
- `--gv4-*` — ОСИРОТЕВШИЙ неймспейс: 68 упоминаний в `desing-v2.md`, 0 в `src/`, имплементация ревертирована через 36 минут после того, как приземлилась.
- `--ds-*` (50 токенов) и классы `.ds-*` существуют ТОЛЬКО в `desing.md`. **НИЧЕГО не имплементировано.** Оба дизайн-файла теперь удалены на диске И в git (удаление владельца и намеренное) — см. корневую KB.
- У `--v2c-*` **189 живых чтений `var(--v2c-…)`** (прежнее «76» было недосчётом), **73 из них в `portal/style.css`** одном. `__tests__/GalleryV2Chrome.test.ts` и `__tests__/GalleryV2Motion.test.ts`, ранее цитировавшиеся как пинящие шкалу «сырой» строкой, **удалены**; сегодняшний пин — `__tests__/MediaVaultTokens.test.ts`.

## ФАКТЫ ДАННЫХ, КОТОРЫЕ ОГРАНИЧИВАЮТ ЛЮБОЙ UI ЗДЕСЬ

Замерено по живой БД на 2026-10-16 (2832 файла: 2747 image, 85 video).

- Эндпоинт галереи уже SELECT'ит `width` / `height` (`media_gallery.py:149` постранично, `:155` fetch-all), так что раскладка, корректная по пропорциям, стоит ноль дополнительных запросов. Их потребляют распределители в `core/layout/masonry.ts` и `core/preview/thumb-ratio.ts`.
- **`0/0` — НОРМА**: дэфолт колонки 0, а `get_image_dimensions` при провале PIL возвращает `(0, 0)` (`media_helpers.py:245`). `aspect-ratio: 0/0` — невалидный CSS, отсюда гарды `Number.isFinite` + `<= 0` у `getThumbRatio`, возвращающие `DEFAULT_RATIO = 1` (`core/preview/thumb-ratio.ts:49`, `:68-69`). **У 2746 из 2747 изображений реальные размеры**; ровно 1 image — `0/0`. ⚠ **Все 85 видео теперь несут РЕАЛЬНЫЕ размеры** — старая строка «все 85 видео — 0/0» устарела; их пробирует ffprobe.
- Тумбнейлы **ОБРЕЗАЮТСЯ ПО ЦЕНТРУ под 21:9** вне AR [0.4286, 2.3333] (`src/app/services/thumbnail.py:34-58`; граница — `_THUMB_RATIO_LIMIT = 21/9` в `src/app/config.py:157`, комментарий с обоснованием `:148-156`. `config.py:45` — ДРУГОЕ: `ASPECT_RATIO_RE`, парсящий СТРОКИ вида «16:9»), поэтому отданная пропорция может ОТЛИЧАТЬСЯ от пропорции пейлоада, и `object-fit: cover` обязателен. Не строй раскладку от собственной пропорции загруженного тумбнейла. **16 строк сидят вне границы.** `/api/thumbnail` (`routes/media.py:421`) ещё и фолбэчит на выдачу ОРИГИНАЛА НА ПОЛНЫЙ РАЗМЕР, когда тумбнейл произвести нельзя, и блокирует воркер-поток на холодном кэше (`:440`).
- Корпус: 2832 файла, 80% портретных (AR 0.6-0.95). Вёдра пропорций, ТОЛЬКО ИЗОБРАЖЕНИЯ: `<0.6` 100, `0.6-0.95` 2265, square 74, `1.05-1.6` 268, `>1.6` 39 — Σ 2746. Теги по большей части МЕТА-тег `photo` — исключай через `META_TAGS` (`src/app/config.py:44`), прежде чем рисовать любой чип.
- `folder_type`: `downloads` 2222 / `gallery` 610. `source_site`: NULL 1810, `nhentai` 488, `rule34` 411, `danbooru` 71, `joyreactor` 52. `content_rating` заполнен на **0** строк. Дискриминирующая колонка медиа — `type`, НЕ `kind`.

## KNOWN GAPS — записано, НЕ исправлено

**СТАТУС ВЕРИФИКАЦИИ — с оговорённым скоупом.** Галерея БЫЛА прогнана в браузере: **Chromium при 1440x900** против живого сервера на `:5050`, в **2026-10-12**. Найдены и исправлены реальные дефекты (перекрытие заголовка, наследование шрифта форм-контролами), подтверждены сжатие «notch» без пагинации, тумблер сайдбара, все три стиля карточки, включая hover И keyboard reveal, разборчивость `below`-подписи, и `object-fit` превью видео. По порталу в той же сессии: восстановленная hover-анимация, разруленные ключи i18n. **НЕ проверено:** ни одна другая ширина вьюпорта (брейкпоинт `599.98px`, `360px`); пластина `below` на анимированном фоне подтверждена только скриншотом, на одном размере. **Задача 34 (замер живой производительности) ВСЁ ЕЩЁ открыта.** Также заметь: проверенные байты были ревизией **11–12 октября**, а то дерево с тех пор и сдвинулось и было закоммичено — `ui/GalleryTile.vue` переписан 2026-10-14 17:51, `ui/GalleryGrid.vue` 2026-10-14 18:32. Базовая линия сьютов перезамерена **2026-10-16: `npm run type-check` exit 0; `npx vitest run` 132 passed files / 1649 passed tests / 0 failed (2 expected-fail, 1651 collected); `npm run build` exit 0 со всеми шестью бандлами.** Каветка happy-dom по-прежнему в силе: нет layout-движка, значит здесь ничего не доказывает реальную геометрию, реальное переполнение или реальную отрисовку. **С любым визуальным заявлением указывай вьюпорт.**

- ~~**Hover-оверлей недоступен с клавиатуры.**~~ **РЕШЕНО 2026-10-12**, причём механизм был заменён, а не запатчен: `GalleryHoverOverlay.vue` больше не существует. `simple`-призыв висит на ТАЙЛЕ, который является `<button>`, так что на нём срабатывает `:focus-visible` (`ui/GalleryTile.vue:1113`, правило на `:650`, вариант `simple` на `:1168`). Скрытая полоса намеренно НЕ `display: none` / `visibility: hidden`, благодаря чему остаётся в дереве доступности вместо воспроизведения дефекта. Подтверждено в браузере при 1440x900: keyboard reveal работает во всех трёх стилях карточки.
- **При 360px с открытым сайдбаром стена непригодна.** Карточка сайдбара прибита гвоздями на 260px (`ui/GallerySidebar.css:71` `--gsb-column: calc(260px + var(--gsb-inset))`, `:228` `--gsb-panel-width: 260px`) с `flex-shrink: 0`, поэтому стене остаётся всё, что слева от 360px. Фикс принадлежит `GallerySidebar.css`, а не JS-width-sniffing. **Обе цифры всё ещё плановые оценки, а не наблюдения:** 360px НЕ была среди проверенных на 2026-10-12 ширин, а `8px 12px 24px` паддинг колонки, который цитировал старый вход, теперь нигде под `views/gallery/` не появляется.
- **У `sort` нет тайбрейкера `ORDER BY path`** (`media_helpers.py:431-434`: `name COLLATE NOCASE ASC`, `mtime DESC`, `mtime ASC`), поэтому прямая пагинация при равенстве ключей дублирует и пропускает. Бэкенд, вне досягаемости для фронт-работы — и не важно для живой галереи, которая строит свой оконный пейдж на клиенте поверх всей коллекции.
- ~~**Фильтр `fetched` никогда не доходит до сервера.**~~ **РЕШЕНО в живом дереве (2026-10-16).** Хранилище читает `fetched` как построчный флаг пейлоада, который уже считает эндпоинт (`media_gallery.py:167`, `_has_non_meta_tags` из `src/app/database.py:187`), вместо «несобранного» клиентского пере-вывода, И эндпоинт теперь принимает серверные предикаты `tagged` / `untagged`, так что `total` / `pages` описывают ФИЛЬТРОВАННЫЙ набор. Старые ссылки на строки (`:190`, `:374-383`, `:411-412`) смотрят в файл, выросший с тех пор до 593 строк. Собственная докстринга эндпоинта (`media_gallery.py:43-44`) до сих пор рассказывает СТАРЫЙ клиентский дефект как историю — не читай её как текущую.
- **Чтения `--primary*` без определения** — см. секцию токенов выше.
- ~~**Отсутствующий i18n-неймспейс `portal`** рендерит ключи как литеральные строки `portal.setup.next`.~~ **РЕШЕНО 2026-10-12.** Неймспейс жил в `i18n/locales/*.json`, вне этой сборки, и был уронен из рабочего дерева; восстановлен слиянием неймспейса из HEAD в `{en,ru}.json` на исходной позиции (между `mv` и `auth`). Этот пробел и был всеми 27 падениями vitest, замеренными 2026-10-08; сьют теперь **132 файла / 1649 тестов зелёные**.
- Кэш стиля карточки никогда не протухает, так что изменение в другой вкладке требует перезагрузки.
- Строка `role="status"` тулбара опирается только на `loading`, тогда как пустое состояние уровня страницы гейтится отдельно — значит до первого settle в DOM пустого состояния нет вовсе. _(Унаследованное утверждение; на 2026-10-16 не пере-верифицировано.)_

## СОГЛАШЕНИЯ

- D-STORE: `stores/useGallery.ts` РЕАД-ОНЛИ для кода вьюх; отличающееся поведение — в локальный хук под `views/gallery/` (сегодня: `ui/use-gallery-*.ts`).
- `views/gallery/core/` держит НИКАКИХ Vue, никакого DOM и никаких таймеров — только чистые функции, поэтому юнит-тестится без happy-dom.
- Токены ссылаются как `var(--token, fallback)`. Новый цвет / отступ / тень получают НОВОЕ имя токена, никогда переименование.
- Ключи i18n под неймспейсом `mv`; бэкенд `src/app/i18n.py` `LOCALE` синхронится руками ТЕМ ЖЕ коммитом. `ui/SettingsToolbar.vue` — ЕДИНСТВЕННОЕ место, копирующее строки меток вместо вызова `t()`, потому что его метки — от удалённого `GalleryToolbar.vue`.
- Сьюты Vitest ассертят «сырые» строки CSS-селекторов через локальный хелпер `cssBlock()` — переименование селектора или токена ломает тесты.

## АНТИ-ПАТТЕРНЫ

- **`window.innerWidth` ЗАПРЕЩЁН по всему проекту и КОНТРОЛИРУЕТСЯ ТЕСТАМИ**: **12 сьютов** ассертят его отсутствие, а чтений в коде НОЛЬ. Используй ResizeObserver / `useMediaQuery` / `useViewportSize`. Каждое оставшееся вхождение литерала в `src/` — комментарий, говорящий, что он запрещён.
- **Никакого `backdrop-filter` / `backdrop-blur` на поверхности grid или тайлов галереи.** Запрещено начисто: bento-фотозона, к которой это относилось, удалена.
- НЕ добавляй Tailwind в эту сборку.
- НЕ добавляй npm-зависимость без явного одобрения пользователя. `medeo-font` и `@fontsource/unbounded` уже в `package.json` (2026-11-09: `@ibm/plex-sans` удалён — 0 импортёров, проект на `medeo`); двухсемейственное шрифтовое решение выше ратифицировало их использование.
- НЕ мутируй общее хранилище из кода вьюх (D-STORE выше).
- НЕ разрешай тайл по индексу соседа.
- НЕ добавляй кап `max-width` ни к вьюхе, ни к стене.
- НЕ удаляй режим `column` у `masonry-wall.vue`: к нему закреплены пять продакшн-потребителей. (`templates/shared/gallery.html` и `static/legacy/shared/gallery/gallery.js` УДАЛЕНЫ в `9a213de` по решению владельца — «у нас уже галерея v2, так что очищай»; правило про них снято, правило про `masonry-wall` остаётся.)
- НЕ форкай новую генерацию галереи. Правило упаковки установлено (row-major, абсолютные боксы): меняй `core/layout/masonry.ts` и пусть `GalleryGrid` продолжает его использовать.
- ~~**НЕ трогать ничего под `views/gallery/`, пока она не в git.**~~ **РЕШЕНО 2026-10-16** — она в git (`d24c926`), так что `git clean -fd` больше её не удаляет. Обычная осторожность остаётся для любого следующего грязного дерева: сначала читай `git status`.

## КОМАНДЫ

```bash
cd static/vue && npm run type-check          # vue-tsc --noEmit, also gates npm run build
cd static/vue && npm run build:mediavault     # this build only
cd static/vue && npx vitest run              # full suite; see root AGENTS.md for the baseline
cd static/vue && npx vitest run src/__tests__/Gallery src/__tests__/MasonryWall
```

`type-check` — имя скрипта; голого `typecheck` нет. `npm run build:mediavault` существует (`vite build --config vite.mediavault.config.ts`). Вывод сборки падает в **`static/dist/<app>/`** (НЕ `static/vue/dist/`), рядом с `static/dist/lightbox.js`; он игнорируется git'ом, так что свежий клон отдаёт 404 на SPA, пока не выполнен `npm run build`.
