# shared/ кросс-сборочный слой (`static/vue/src/shared/`)

**По `git ls-files`: 17 файлов в git / 1929 LOC / 4 подкаталога / 12 `.ts` + 5 `.vue`** — теперь закоммичены, включая `shared/cdnProxy.ts` (840 B, импортируется mediavault), `shared/fx/ripple.ts` и `shared/galleryCardStyle.ts`, которые до 2026-10-16 были `??`. Общий ИСХОДНИК, а не бандл: каждая из ШЕСТИ сборок компилирует свою копию, так что изменение здесь попадает сразу в до шести выходов сборки.

```
shared/
├── AppHeader.vue        255   MV+CM+settings top bar; theme + lang toggles
├── BrandWordmark.vue     59   the ONE gradient wordmark
├── api.ts                72   canonical fetch (ApiError, requestJson, postJson...)
├── color.ts              69   CATEGORY_COLORS + chipBg/chipStyle/hexToRgba
├── perms.ts              94   hasPerm mirror of the backend gate
├── tags.ts               15   parseTags / esc
├── fx/themeWave.ts       94   the single theme-wave transition
├── modal/ModalShell.vue  61   overlay + panel + opt-in Esc/backdrop/scroll-lock
├── notify/               270   index.ts 3 + useNotify.ts 38 + NotifyHost.vue 229
└── viewer/               ComicViewer.vue 995 + spreadLayout.ts 52 + types.ts 20 +
                              mobileFocal.ts 127 + holdFirstPage.ts 52 (the decode hold: the
                              reader's first frame is the page, not an empty plate)
```

## РАДИУС ПОРАЖЕНИЯ — ДО НЕГО ДОТЯГИВАЮТСЯ ВСЕ ШЕСТЬ, очень неравномерно

| Сборка | Доходит до shared/ через |
|---|---|
| portal | ТОЛЬКО `BrandWordmark.vue` + `fx/themeWave` |
| settings | ТОЛЬКО `api` + `AppHeader.vue` + `notify` |
| content-mgmt | 8 модулей: `api`, `AppHeader`, `BrandWordmark`, `color`, `fx/themeWave`, `modal/ModalShell`, `tags`, `viewer/ComicViewer` + `viewer/types` |
| admin | `api`, `BrandWordmark`, `fx/themeWave`, `modal/ModalShell`, `notify`, `perms`, `viewer/*` |
| mediavault | весь набор, включая `AppHeader`, `cdnProxy` |
| **lightbox** | **МИМО всякой папки приложения.** Шага `BUILD_STEP=lightbox` больше нет (2026-11-15), но цепочка живая: `mediavault.ts` / `content-mgmt.ts` -> `lightbox/mount.ts:4` -> `components/Lightbox.vue:7-8` -> `shared/color` + `shared/tags` (+ `shared/perms` для admin-гейта) |

Строка lightbox — та, что кусается: `shared/color.ts` или `shared/tags.ts` компилируются в IIFE-бандл независимо от того, трогал ли ты lightbox. `AppHeader.vue` НЕ универсален: admin и portal его не используют.

**shared/ не лист.** `viewer/ComicViewer.vue:45-46` импортирует `../../composables/useReaderMode` и `useReaderZoom`, а те импортируются назад в `shared/viewer/` (`composables/useReaderMode.ts:2-3`, `composables/useReaderZoom.ts:2`). Цикл уже существует; небрежный импорт `src/composables/*` втягивает тот композабл во все шесть сборок.

## ГДЕ СМОТРЕТЬ

| Задача | Расположение |
|---|---|
| Оболочка диалога (5 потребителей) | `modal/ModalShell.vue:54-55` ставит `role="dialog"` + `aria-modal` ТОЛЬКО когда `dialogLabel !== null`; все 4 поведения на `:20-25` по умолчанию выключены, так что миграция нейтральна к поведению |
| Тосты | `notify/NotifyHost.vue:58` захардкожен `z-index: 10002`; 4 нетокенизированных цвета в `typeColor` `:7-12` (`#34d399` `#ef4444` `#f59e0b` `#6366f1`) повторены как оттенки границ на `:139` `:143` `:147` `:151`. `useNotify.ts:26` = 6000 мс для error/warn, 4000 мс иначе |
| Волна темы | `fx/themeWave.ts:35-41` — гейт: reduced-motion ИЛИ отсутствие `document.startViewTransition` -> `onWavePeak()` и `return` на `:40`, никогда не доходя до `:50`. Координаты клика уходят в `--x`/`--y` на `:44-45` ДО снапшота. Таймеров JS нет; длительности живут в CSS `::view-transition-*` каждой сборки |
| Пермиишены | `perms.ts:84-94` `hasPerm(role, permissions, perm)` зеркалит `src/app/routes/admin.py` (докстринга `:2`). Роли `:19`, пресеты `:21-26`, `ASSIGNABLE_ROLES` `:28` исключает `god`. `parsePermissions` `:37` принимает JSON-строку, объект или массив; неизвестная роль -> пресет user `:76` |
| Читалка | `viewer/ComicViewer.vue` только проп-ы: `pages` / `title` / `initialPage` (`:48-55`), эмитит `page-change` (`:57-59`). Режимы lightbox / spread / scroll; видео-страницы детектятся по РАСШИРЕНИЮ согласно `src/app/config.py _VIDEO_EXTS` |
| Правила спредов | `viewer/spreadLayout.ts:30` чистая функция: страница 0 одна, дальше пары, `N === 2` — ОДИН спред `:34-36` |
| Бренд | `BrandWordmark.vue:23` объявляет `--prism-gradient` внутри блока `<style scoped>`, поэтому снаружи он недостижим |

## СОГЛАШЕНИЯ

- Ничего нового не токенизируй внутри `NotifyHost`. Его 4 цвета — нарочно, и `desing-v2.md:96` запрещает их переносить.
- У `NotifyHost.vue` ДВА стилевых блока: scoped `:53-178`, затем второй НЕ-scoped блок `:181`, потому что scoped-стили Vue 3 ломают сопоставление имён `@keyframes` (комментарий на `:180`). Не сливай их.
- `--prism-gradient` объявляется заново, дословно, в каждой сборке, потому что общая копия scoped: `content-mgmt/style.css:59`, `settings/style.css:53`; портал несёт свои prism-кейфреймы. `BrandWordmark.vue:5-8`говорит это прямо. Градиентный ТЕКСТ принадлежит вордмарку и больше никому.
- `viewer/types.ts:4-7`: общей читалке нельзя импортировать из папки SPA. Данные страниц приходят через проп-ы; сторона mediavault реэкспортирует тип.
- Ключи i18n — простые метки; имена токенов никогда не локализуются.
- 11 vitest-файлов под `src/__tests__/` гоняют этот слой (`AppHeader`, `ComicViewer`, `ComicViewerSpread`, `ComicPageViewer`, `themeWave`, `AccessView`, `ContentSearch`, `DashboardViewFileViewer`, `SettingsApp`, `SettingsB`, `legacy-xss`). `spreadLayout` чист и покрыт `ComicViewerSpread.test.ts`.

## АНТИ-ПАТТЕРНЫ — ЭТОТ ПРОЕКТ

- Никогда не строй второй слой уведомлений и второй хост тостов. `NotifyHost` владеет `z-index: 10002`; `desing-v2.md:96` и `:354` оба запрещают конкурента.
- Никогда не выноси градиентный текст из `BrandWordmark.vue`.
- Никогда не отфоркивай заново `ModalShell`, `NotifyHost`, `themeWave`, `perms.ts`, `color.ts`, `tags.ts` или читалку в папку SPA. `themeWave.ts:25-27` записывает, что идентичные копии в `admin/composables/fx/` и `content-mgmt/composables/fx/` уже удалялись ровно по этой причине.
- Никогда не давай общему модулю импортировать из `admin/ mediavault/ content-mgmt/ settings/ portal/ lightbox/`.
- Никогда не добавляй импорт `src/composables/*` в `shared/*`, не проверив, какие сборки теперь его тянут.
- Никогда не считай, что размеры страницы приходят от читалки. У `ComicViewer.vue` НОЛЬ `aspect-ratio` и НОЛЬ `naturalWidth`; страницы — `max-width/height:100%; height:auto`, а размер бокса задаёт ПЛАТА (`.cv-lightbox`, `inset: 0` внутри `.cv-stage`). Резерв первого кадра — не пропорция, а задержка: `holdFirstPage.ts` держит поверхность, пока целевая страница не декодируется (вызывающие — `ComicReaderView` и `ComicViewerModal` — ждут её ПЕРЕД `state='ready'`). Не добавляй `aspect-ratio`/`naturalWidth` сюда.
- `ComicViewer.vue` больше НЕ `position: fixed`: он заполняет `.cv-root`-бокс вызывающего (absolute + `inset: 0`), потому что fixed-корень убегал из любой модалки и из колонки страницы. Каждый вызывающий обязан дать позиционированный бокс (`mediavault`: `.cmv-body` / `.cr-stage`); без него absolute падает на fixed-подложку модалки — ровно то, что admin и content-mgmt делают сегодня.

## КОМАНДЫ

```bash
cd static/vue && npm run build          # vue-tsc --noEmit gates all six, then all six Vite builds
cd static/vue && npm run test           # vitest; shared/ has no co-located suite
grep -rn "from '.*shared/" src --include=*.ts --include=*.vue | grep -v '^src/shared/'
```

## ЗАМЕТКИ

- `shared/api.ts` держит намеренный гард арности fetch; см. `static/vue/AGENTS.md`, прежде чем трогать.
- Не удаляй и не переименовывай токены `:root`, помеченные `Do not remove.`, в потребляющих сборках; см. `static/vue/AGENTS.md` о причине с циклическим `var()`.
- `window.innerWidth` запрещён по всему проекту (5 vitest-файлов ассертят его отсутствие); адаптивная работа — в media-запросах или `useMediaQuery` / `useViewportSize`.
- Не добавляй npm-зависимости без явного одобрения. Незакоммиченный diff `mediavault/style.css` уже гнёт это, переключаясь на `@import '@ibm/plex-sans/...'` + `@fontsource/unbounded`; помечено, не нормализовано.
