# content-mgmt SPA (`static/vue/src/content-mgmt/`)

**40 код-файлов / 12836 LOC** (39 `.ts`/`.vue` = 12122 LOC, плюс `content-mgmt/style.css` 714), перезамерено
`find` + `wc -l` на диске 2026-11-04 после прохода «общий хром» (`components/common/GlyphIcon.vue` и
`glyphs.ts` добавились; до него 38 / 12084, ещё раньше 39 / 12327 до удаления фичи tag-aliases).
Раскладка: 7 маршрутируемых вьюх, 16 компонентов, 10 композаблов (1 под `composables/fx/`), 1 хранилище + 1 со-расположенный тест хранилища, 1 api-клиент, 4 корневых файла + `glyphs.ts`, 1 таблица стилей. Сборка `vite.content-mgmt.config.ts` -> `dist/content-mgmt/assets/content-mgmt.{js,css}`, отдаётся через `templates/content-mgmt.html`. Вход `content-mgmt.ts` (18 строк): СНАЧАЛА `mountLightbox()` (`:11`, чтобы content-search мог водить общий лайтбокс), затем `createApp(ContentMgmtApp)` -> `createPinia()` -> общий `i18n` -> router -> `MotionPlugin` -> `mount('#app')` (`:18`). Шелл `ContentMgmtApp.vue` (524): атмосфера (`.cm-bg` + `.cm-grain`) + сайдбар + стеклянный топбар + `<RouterView/>`. Пара с бэкендом: `routes/tagfetch.py` + `routes/comics/` + `routes/tagfetch_comics.py`.

## ТОКЕНЫ: `content-mgmt/style.css` — белая ворона

Это одна из всего лишь двух сборок на Tailwind v4 (`@import "tailwindcss"` в `content-mgmt/style.css:1`, плагин `tailwindcss()` в `vite.content-mgmt.config.ts`). Нигде в репо НЕТ `tailwind.config.*`, НЕТ `postcss.config.*`, НЕТ `@theme`: v4 — zero-config, а дизайн-токены сделаны вручную в ТОМ ЖЕ файле, под импортом.

`content-mgmt/style.css`: `:root` на `:25-69` = **38 переменных**, только-цветовой `[data-theme="light"]` на `:72`. Токены этой сборки РАСХОДЯТСЯ с остальными четырьмя:
- `--accent:#f59e0b` (`:32`) — янтарь, единственный в дереве. mediavault / admin / settings все `#64b5f6`, портал `#6366f1`. Никогда не копируй hex акцента между сборками.
- ЕДИНСТВЕННАЯ сборка, определяющая `--shadow` и `--overlay`, и единственная с z-лестницей: `--z-sticky` / `--z-dropdown` / `--z-overlay` / `--z-modal` / `--z-lightbox` / `--z-toast` (`:64-69`).
- радиус — ШКАЛА, а не одно значение: `--radius-hero:14px` (`:55`), `--radius:8px` (`:56`), панели 12, карточки 10, чипы 6. «Пилюли» `999px` — ТОЛЬКО СЧЁТНЫЕ БЕЙДЖИ. Портал, напротив, 20px + `--radius-sm:12px`.
- текстовые токены — `--text` / `--text2`; один лишь портал использует `--fg` / `--fg-dim`.

**Добавленный блок (2026-11-04, ТОЛЬКО добавление):** шкала радиусов была ОПИСАНА выше, но токенами жили лишь
`--radius-hero` и `--radius`, поэтому каждая поверхность писала литерал руками. Второй `:root` (сразу после
светлой темы glass) заводит `--radius-chip:6px` / `--radius-card:10px` / `--radius-panel:12px` /
`--radius-pill:999px` и `--accent-contrast` (`#121212` тёмная, `#ffffff` светлая — текст, который читается НА
янтарной заливке; `#f59e0b` под белым = 2.2:1, поэтому `var(--bg)` тут не годится). Значения — документированные,
ничего не переименовано и не удалено. Единственное исключение, где литерал `#121212` остаётся намеренно:
источниковый бейдж комикса (`.cm-comic-source`), чья заливка — ФИКСИРОВАННЫЙ цвет данных (`SOURCE_COLORS`), а не
тема, так что и чернила фиксированы.

Комментарий `Do not remove.` над `:root` — ТЕХНИЧЕСКИЙ: вьюхи сами-ссылаются на собственный токен как `var(--x, fallback)`, поэтому отсутствующий `--x` становится ЦИКЛИЧЕСКИМ `var()` -> гарантированно-невалидным -> объявление выбрасывается (прозрачный фон, рамка 0px). Тёмная — базовый `:root`, светлая — опциональный `[data-theme="light"]` ПОСЛЕ него. Никогда `prefers-color-scheme`.

## GLASS (видение 2f, tagfetch): `--glass-*` + `.glass-panel`

Tagfetch держит свои панели стеклянными карточками. Семья ДОБАВЛЕНА, это не перекраска палитры — все 7 значений вычислены из `--surface` / `--accent` / `--warning` / `--shadow`, так что **акцент остаётся янтарным**, и индиго галереи никогда не переносится. Имена зеркало `portal/style.css:32-33` (`--glass-bg` / `--glass-border`), чтобы в кодовой базе держался ОДИН словарь glass; `--glass-blur` совпадает с `gallery-mockup/src/styles/tokens.css:89`.

| Токен | Тёмная (`:root`) | Светлая (`[data-theme="light"]`) |
|---|---|---|
| `--glass-bg` | `--surface` 88% | `--surface` 84% |
| `--glass-bg-warn` | `--warning` 14% | `--warning` 18% |
| `--glass-border` | `--accent` 8% | `--accent` 14% |
| `--glass-border-strong` | `--accent` 22% | `--accent` 34% |
| `--glass-blur` | `12px` | `10px` |
| `--glass-shadow` | `0 1px 2px` + `0 4px 12px` | `0 1px 2px` + `0 6px 18px` |
| `--glass-shadow-lift` | `0 10px 28px` | `0 12px 32px` |

Светлая колонка намеренно НЕ тёмные пропорции: `--accent` там `#b45309`, и 8% почти чёрного янтаря на белом невидимы.

**Один рецепт, один класс.** `.glass-panel` (конец `style.css`) — ЕДИНСТВЕННОЕ место, где рецепт записан; компоненты добавляют класс и снимают собственные `background`/`border`/`box-shadow`. `transition` на нём НЕТ нарочно — анимация собственного `backdrop-filter` контейнера перекрашивает всё позади него каждый кадр, поэтому гейтить под `prefers-reduced-motion` нечего, потому что ничего не движется.

**Glass идёт только на ОБВЯЗКУ. `.arg-card` ЗАПРЕЩЁН.** `AutoResultsGrid.vue` рендерит `MasonryWall` из 220-px карточек, растущий без границ, пока идёт скан; `static/vue/AGENTS.md:81` запрещает `backdrop-filter` на поверхностях grid/тайлов, потому что 30-90 размытых плиток поверх анимированного `.tm-blob` — гарантированный джанк. Те карточки остаются плоскими: `--surface` + волосяная линия от `.file-card`. Обеспечено `__tests__/AutoResultsGridNoGlass.test.ts` — не «полезничай», добавляя glass результатам. Chrome, который glass ПОЛУЧАЕТ: `.asp`, `.afp`, `.fb`, `.fp-dd-list`, `.tf-card`, `.tfm-picker` / `.tfm-file-card` / `.tfm-source` / `.tfm-dbtags` / `.tfm-hpop`, и предупреждающие баннеры. Внутренние контролы (`.fp-root-btn`, `.fb-toolbar`) берут вместо этого плоскую полупрозрачную заливку — они живут ВНУТРИ glass-карточки и не должны становиться второй.

## ОБЩИЙ ХРОМ: атмосфера, глифы, чипы, стеклянная шапка, 2026-11-04 (финальный проход)

Четвёртый проход порта мокапа закрыл то, что оставили три предыдущих: обвязку, а не экраны.

**Атмосфера — порт `AppBackground.vue`.** `ContentMgmtApp.vue` теперь рендерит `.cm-bg` (fixed, во весь
вьюпорт, `z-index:-1`, фон `--bg`) с ДВУМЯ пятнами `.tm-blob--a` / `.tm-blob--b` (420/380px, blur 48px, дрейф
`--blob-drift-a` 26s / `--blob-drift-b` 34s) и `.cm-grain` (SVG-feTurbulence, `mix-blend-mode: overlay`,
`--grain-opacity` 0.05 / 0.035 светлая, `--z-grain:175` — НОВАЯ ступень между липким хромом 150 и подложкой
200). Второе пятно было ИНДИГО `#6366f1`; оно УДАЛЕНО, а не перекрашено: мокап держит один оттенок («no second
accent blob competing with it»), а индиго — акцент галереи. У `.cm-shell` больше НЕТ `background` (непрозрачный
фон перекрыл бы fixed-слой); у `.cm-main` снят `isolation: isolate` — он был нужен только ради `z-index:-1`
внутри main. Пауза дрейфа по `visibilitychange` в `ContentMgmtApp.vue` по-прежнему ищет `.tm-blob`.

**`GlyphIcon` + `glyphs.ts` — порт набора глифов.** `components/common/GlyphIcon.vue` (один `<svg>`, штрих 1.7,
`currentColor`, сетка 24×24) + `glyphs.ts` (данные; в этой сборке читаются 8 имён: пять пунктов навигации
`tag`/`folder`/`bookOpen`/`plusCircle`/`cloudDownload` и три кнопки футера рельса `sun`/`moon`/`home`). Заменили
фосфоровские `PhTag`/`PhFolderSimple`/`PhBookOpen`/`PhCloudArrowDown`/`PhPlusCircle`/`PhSun`/`PhMoon`/`PhHouse`
в `ContentMgmtApp.vue`; остальные экраны остаются на `@phosphor-icons/vue` — набор расширяется одной строкой в
`glyphs.ts`. Бренд-книжка в шапке НЕ переведена на глиф: она `fill`, а набор штриховой, и перерисовка сменила
бы бренд в mediavault и settings тоже.

**Стеклянная шапка — `chrome`-вариант ОБЩЕГО `shared/AppHeader.vue`.** Новый проп `chrome?: boolean` (по
умолчанию false) навешивает `.app-header--chrome`: `--glass-bg` + хайрлайн `--glass-border` + `blur(--glass-blur)`,
плашку бренда 32px (`--glass-border-strong` + `--accent-glow`) и display-кегль подписи. Ставит его ТОЛЬКО
content-mgmt (`<AppHeader app="cm" chrome>`); mediavault и settings рендерятся как раньше. **Высота 56px не
тронута намеренно**: её читает с диска `__tests__/GalleryUiHeaderClearance.test.ts` и сверяет с отступом фона
галереи. `backdrop-filter` здесь РАЗРЕШЁН — это хром (одна крупная поверхность), запрет из `static/vue/AGENTS.md`
касается сеток и плиток. Наведение/активное состояние пунктов навигации — язык мокапа `.sb-item` (одна заливка
`--accent-glow`, различаются цветом текста и хайрлайном); `fx-underline` с пунктов снят — 2px-полоса рисовалась
второй линией под хайрлайном пилюли.

**Чипы: один рецепт `.cm-chip` вместо четырёх копий.** `style.css` заводит `.cm-chip` + `--drag` / `--static` /
`--dense` / `--overflow` + контейнеры `.cm-chips` / `.cm-chips--dense`. Скоупед-копии удалены из
`TagsSidebarPanel.vue` (`.tm-chip`), `tabs/FilesTab.vue` (`.tm-chip`, вторая копия), `ComicPageViewer.vue`
(`.cpv-chip`) и `tagfetch/AutoResultsGrid.vue` (`.arg-chip`, плотный ярус 10px/1px 6px — размер чипа самого
мокапа). Цвет по-прежнему ДАННЫЕ: каждый вызов передаёт `:style="chipStyle(color)"` из `shared/color.ts`.
Фокус-кольцо чипов — `outline: 2px solid var(--accent)` (не `--focus-ring`: тёмное 2px-кольцо `var(--bg)` на
`#121212` слабее аутлайна). Тесты, ассертившие старые селекторы, поправлены: `FilesTabCategory` и
`AutoResultsGridCategory` (`.cm-chip`), `AutoResultsGridVideoBadge` (радиус читается из `.cm-chip` в `style.css`).

**Токены (только добавление, второй `:root` после radius-тиров):** `--transition-fast` 0.15s · `--transition-slow`
0.3s · `--spin-fast` 0.8s linear · `--sweep` 1.6s linear · `--focus-ring` = прежний литерал
`.action-btn:focus-visible` (теперь единственное его место) · `--blob-drift-a/-b` · `--grain-opacity` · `--z-grain`.
`--sweep` и `--spin-fast` пока НИКЕМ не прочитаны: литералы `1.6s`/`0.8s` стоят в файлах вне этого прохода
(у прогресс-полосы к тому же `ease-in-out`, а не `linear`).

**Замер цены атмосферы** (headless Firefox, программный рендер без GPU, 1440x900, дельты `requestAnimationFrame`,
180-240 кадров, страница `/content-mgmt/tags`): без дрейфа и без зерна 16.6 ms/кадр; зерно ОДНО — 16.6 ms (то есть
бесплатно, `mix-blend-mode: overlay` не стоит ничего); прежний рецепт (пятна 320/280 внутри main) 47.1 ms; новый
(420/380 fixed + зерно) 54-56 ms; дрейф БЕЗ `scale()` 41.2 ms. Отдельно: анимация `BrandWordmark` уже стоила
~14 ms сама по себе (16.6 → 31.1 ms без неё). Вывод: доминирует перерастеризация размытых пятен при `scale()`,
а не зерно; `will-change: transform` не помог. Абсолютные числа пессимистичны (софтверный рендер), отношение —
наблюдение.

## КОМИКСЫ: vision 2f (порт мокапа tagfetch), 2026-11-04

Экраны комиксов (`views/ComicsEditorView.vue`, `components/ComicPageViewer.vue`) переведены на визуальный язык
мокапа tagfetch — **без его рельса**: навигация этой сборки живёт в шапке (`ContentMgmtApp.vue:138`, слот `#nav`
над `headerNavItems`), второй шелл не вводился и пункт навигации не переезжал. `ComicsWizardView.vue` НЕ тронут:
`PageFilmstrip.vue` общий с визардом, поэтому он тоже не менялся.

Что перенято: панель вида = один `.glass-panel` с `--radius-panel`; капсовый заголовок секции (15px, `--font-heading`,
`letter-spacing .06em`) над волосяной линией; count-бейджи — пилюли на `--surface2`, НИКОГДА не заливка акцентом;
карточки остаются ПЛОСКИМИ (`--surface` + хайрлайн) — стекло только на обвязке; оверлейные плашки (hover-тулбар,
кружок merge) — полупрозрачные смеси `--bg` БЕЗ второго `backdrop-filter`; состояния loading / error / empty —
иконка над текстом по центру; один словарь движения (`--transition`) под общим гейтом reduced-motion.

Модалка и читалка: `background: color-mix(--bg 88%)` + `blur(--glass-blur)` у подложки (88%, а не 62% мокапа: под
ними не плоская панель, а стена ярких обложек), панели — `--glass-bg` + `--glass-border-strong` +
`--glass-shadow-lift`. У читалки это ЕДИНСТВЕННОЕ, что делает её панелью: раньше `background: var(--bg)` совпадал
с подложкой и краёв не было видно.

**Пикер комиксов: фиксированный кадр 124px, а не `aspect-ratio`.** Замерено в Firefox на 1440x900 против живого
сервера: `<button>`-элемент grid'а в этой панели отдаёт в DOM бокс 137px, а рисуется полосами ~6-7px на строку, и
`padding-top`-ratio-бокс внутри него не даёт высоты вообще. Явная высота + `object-fit: cover` спорит с браузером
о меньшем и честно кропит 21:9-миниатюры.

## TAGFETCH: тот же словарь 2f, доведённый до уровня комиксов, 2026-11-04

Экраны tagfetch (`views/TagFetch{,Auto,Manual}View.vue` + `components/tagfetch/*`) уже были частично переведены на
2f раньше; этот проход дотянул их до того же словаря, что и комиксы, **не меняя поведения**: те же эндпоинты,
`useAutoScan` / `useManualSave`, SSE-прогресс, обход папок. Мокап снова взят как ВИЗУАЛ, не как оболочка — рельс
`AppSidebar.vue` не портирован.

Что добавлено:
- **Капсовый заголовок секции над волосяной линией** — `.tfa-section-head` / `.tfa-section-title` в авто-экране
  (15px, `--font-heading`, `.06em`), ровно рецепт `.cm-comics-head`. Дубликат счётчика в тулбаре удалён: он же
  стоял на 12px выше. `.tfa-folder-badge` переехал в этот заголовок и стал пилюлей на `--surface2` — раньше это
  была заливка акцентом с `#fff` (= 2.2:1).
- **Иконка над текстом** во всех состояниях: loading (`PhCircleNotch` + текст) в `.afp-loading` / `.fb-loading` /
  `.fp-dd-loading`, empty (`.fb-empty`, `.arg-empty`), предупреждения (`.tfa-warning` / `.tfm-warning` получили
  `PhWarningCircle` и строковую раскладку), «нет превью» (`.tfm-noimg` — колонка).
- **Пустой зал скана = пунктирная плита** (`.arg-empty`: `height:100%` + dashed `--border` + `--radius-panel`),
  иначе под пикером оставалась чёрная пустота.
- **Пикер папок ограничен 620px** (`.tfa-picker-section`), как `.av-picker` мокапа: дерево во всю ширину 1440
  читается как сломанная таблица, а зал результатов хочет полную ширину.
- **Линейка радиусов вместо литералов**: `--radius-chip` / `--radius-card` / `--radius-panel` / `--radius-pill`
  в `.fb`, `.fp-dd-list`, `.tfm-*`, `.arg-*`, `.asp`, `.afp`, `.tf-card`. Было 4/6/10/12 руками (и `4px` вне шкалы
  у крошек — теперь chip-ярус). `__tests__/AutoResultsGridVideoBadge.test.ts` ассертил литерал `border-radius: 6px`
  у `.arg-chip`; теперь он принимает и `var(--radius-chip)` (значение то же).
- **Одно движение**: полоса прогресса `--working` мазком (`asp-sweep`, 1.6s) пока идёт скан; head-полосы
  `.tfm-source-head` / `.fb-toolbar` — полупрозрачная заливка `--surface`, чтобы blur панели читался.
- **Фокус-кольца акцентом** у `.afp-checkbox` / `.afp-expand` / `.fb-crumb` / `.fp-root-btn` / `.fp-crumb` /
  `.fp-dd-item` / `.tfm-filter-chip` / `.tfm-thumb` / `.tf-card` (`outline: 2px solid var(--accent)`).

НЕ перенесено: нижней панели-каталога нет (стек панелей — форма мокапа и верна для этих экранов); секция
результатов осталась без капсового заголовка, потому что i18n-ключа под «Results» нет, а словари в этот момент
чистит другой проход — ключ не заводился.

**Скриншоты до/после (Firefox 1440x900, песочница на :5051):** `.slim/deepwork/foundation/shots/`
`{before,after}-tagfetch-{auto,manual,manual-selected}.png` (BEFORE снят с HEAD-сборки, восстановленной через
`git worktree` + отдельная сборка в `dist`, иначе пара «до/после» была бы нечестной) плюс
`after-tagfetch-{scanning,auto-light,manual-light,landing,landing-light,manual-head-zoom,landing-focus,auto-expanded}.png`.
Проверено живьём: скан (полоса мазком, класс `--working`),
фокус-кольцо карточки (тень `0 0 0 2px --bg, 0 0 0 4px --accent`), резолв токенов (6/10/12/999). **Не проверено:**
загрузочные состояния (нужен медленный `/api/browse`), предупреждающие баннеры (нужен падающий `/api/settings`),
узкие ширины (900px breakpoint колонок и 640px сетки лендинга).

## РОУТЕР: 7 маршрутов + 1 редирект

`router.ts` — ФАБРИКА: `createContentMgmtRouter(history = createWebHistory('/content-mgmt/'))` (`:11`), дефолт-экспорт инстанциирован. Все компоненты ленивые. Ни один маршрут ни в одном приложении не имеет поля `meta`. `/tag-aliases` удалён вместе с фичей алиасов — SPA-путь теперь 404 и на бэкенде (убран из `_LIVE_CM_SPA_PATHS`).

| Путь | name | Вьюха | LOC |
|---|---|---|---|
| `/` | - | redirect -> `/tags` (`:17`) | - |
| `/tags` | `tags` | `TagManagerView.vue` | 282 |
| `/tag-categories` | `tag-categories` | `TagCategoriesView.vue` | 331 |
| `/comics` | `comics` | `ComicsEditorView.vue` | 1419 |
| `/comics/wizard` | `comics-wizard` | `ComicsWizardView.vue` | 1197 |
| `/tagfetch` | `tagfetch` | `TagFetchView.vue` | 136 |
| `/tagfetch/manual` | `tagfetch-manual` | `TagFetchManualView.vue` | 1149 |
| `/tagfetch/auto` | `tagfetch-auto` | `TagFetchAutoView.vue` | 271 |

**Списки путей бэкенда/фронта НЕСИММЕТРИЧНЫ.** `router.ts:8-9` гласит, что легаси-алиасы сняты, и из роутера они ушли, но `src/app/routes/pages.py:26-30` всё ещё перечисляет `tags-manage`, `tags-group` и `comics-edit` в `_LIVE_CM_SPA_PATHS` (3 мёртвые записи бэкенда, 0 мёртвых записей фронта), и его собственный комментарий на `:24` всё ещё зовёт их живыми алиасами `router.ts`. Любой НОВЫЙ путь должен быть добавлен в `_LIVE_CM_SPA_PATHS`, иначе бэкенд отдаст 404 на `pages.py:315`.

## ГДЕ СМОТРЕТЬ

| Задача | Расположение |
|---|---|
| Таблица тегов + табы | `TagManagerView.vue` + `components/tabs/` (`FilesTab.vue` 775, `ComicsTaggerTab.vue` 338, `TabSwitcher.vue` 123) |
| CRUD категорий | `TagCategoriesView.vue` 331 |
| Сетка комиксов + редактор | `ComicsEditorView.vue` + `ComicPageViewer.vue` 627, `comics/PageFilmstrip.vue` 346, `TagsSidebarPanel.vue` 261 |
| Визард загрузки (ingest) | `ComicsWizardView.vue` + `useWizardSteps.ts` (3 шага: source / preview / meta) |
| Ручной fetch | `TagFetchManualView.vue` + `tagfetch/FileBrowser.vue` 444 |
| Автопакет + SSE | `TagFetchAutoView.vue` + `tagfetch/{AutoResultsGrid,AutoFolderPicker,AutoScanProgress}.vue` 431/399/233 |
| Типизированный клиент комиксов | `api/comics.ts` 207, 18 эндпоинтов; инжектит `ComicsApiError extends ApiError` на `:126-136` |
| Цвета чипов | `components/tagfetch/categoryColors.ts` реэкспортирует `chipBg`/`chipStyle` из `src/shared/color` |
| Локальные хелперы | `utils.ts` 62: `errorText`, `notify`, `readApiError`; реэкспортирует `hexToRgba`/`esc`/`parseTags` |

Композаблы: `useAutoScan` 377, `useComicsTagging` 333, `useFileFilters` 207, `useFolderTree` 156, `useManualSave` 145, `useComicsJob` 96, `fx/ripple` 69, `useMergeSelection` 55, `useWizardSteps` 46, `useHoverPopup` 42. `fx/ripple.ts` — почти копия `admin/composables/fx/ripple.ts`; файлы РАЗЛИЧАЮТСЯ, не считай их синхронными.

## СОГЛАШЕНИЯ

- Цвета чипов всегда через `chipBg` / `chipStyle` из `categoryColors.ts`. Никогда не хардкодь цвет категории, hex акцента или радиус поверх шкалы.
- Потоки комиксов ходят через `api/comics.ts`. Tagfetch и потоки тегов — НЕ через него (см. анти-паттерны, прежде чем «чинить»).
- `stores/useComicsStore.ts` — эталон, задающий паттерн: `defineStore` в стиле setup, типизированный клиент `api/`, никакого `any`. Читающие экшены записывают `error` и разруливаются; мутирующие ставят `error` И перебрасывают исключение.
- Разбивай по существующим швам: поллинг — в `useComicsJob`, модалки — в `components/comics/`, шаги визарда — в `useWizardSteps` + по источникам. `ComicsEditorView` держит `defineExpose({ openPageViewer, comicThumb })` на `:446` — при выносе держи имена и проп-ы модалок стабильными.
- `FileBrowser.vue` остаётся самостоятельным; `TagFetchManualView` делится только по швам hover-popup / сохранения. `TagManagerView` уже разбит на `components/tabs/`; не трогай.

## АНТИ-ПАТТЕРНЫ

- **«Никакого голого `fetch` во вьюхах» — ЛОЖЬ.** ~40 мест вызова «голого» `fetch` внутри самого content-mgmt (`useComicsTagging` 6, `useManualSave` 4, по 2-3 в `TagManagerView`, `TagFetchManualView`, `TagCategoriesView`, `ComicsEditorView`, `useAutoScan`, `ComicsWizardView`, `useComicsJob`, `FileBrowser`, `AutoFolderPicker`, `FilesTab`). Переноси поток осознанно; не утверждай blanket-правило, которое не соответствует действительности.
- Не хардкодь цвета чипов, hex акцентов или радиусы; используй `categoryColors.ts` + янтарные токены + задокументированную шкалу радиусов.
- Не вешай `backdrop-filter` / `backdrop-blur` на `.arg-card` или что-либо внутри `AutoResultsGrid.vue` — см. секцию GLASS выше и `__tests__/AutoResultsGridNoGlass.test.ts`.
- Не добавляй путь роутера без синка `_LIVE_CM_SPA_PATHS`; гейт на `pages.py:315` отдаёт 404.
- Не переименовывай члены `defineExpose` или пропы модалок при выносе частей `ComicsEditorView`.
- Не импортируй Tailwind v4 в остальные четыре Vue-сборки: скоуп — content-mgmt + lightbox.
- Не удаляй и не переименовывай токены `:root`, помеченные `Do not remove.` (38 переменных в `content-mgmt/style.css`; см. выше причину с циклическим `var()`).
- Не добавляй npm-зависимость без явного одобрения пользователя.
