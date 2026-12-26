# MediaVault SPA (`static/vue/src/mediavault/`)

- Точка входа `mediavault.ts`; маршруты: `/` (каталог комиксов), `/comics/`, `/comics/:id` (reader), `/search`, `/new`, `/gallery` (одна галерея). Адрес галереи — `/mediavault/gallery`; `/gallery-v2`, `/gallery-vue`, `/gallery-legacy` удалены (404 by design).
- 89 code-файлов / 35 468 LOC. Шов сборки: `views/gallery/GalleryView.vue` — реэкспорт `ui/GalleryView.vue` + `MotionConfig` + `data-gv-theme="obsidian"` (тема scoped на маршрут галереи).
- Галерея (`views/gallery/`): row-major, абсолютные боксы (`core/layout/masonry.ts`); live-режимы `masonry` и `fixed`; клиент грузит всю коллекцию (`core/data/media.ts`) и пагинирует сам (`per_page` сервера ≤ 200, 15 запросов на 2832 строки). Сайдбар/тулбар/пагинация — `ui/`, store — `stores/useGallery.ts` (read-only для view-кода).
- Текущий редизайн: Obsidian-палитра `#050506/#17191D/#3B3F46/#8A8F98/#D8DBE0`; фон — простой радиальный градиент; `--ob-*` объявлены на `html[data-gv-theme='obsidian']`; чипы тегов в сайдбаре, плитках и лайтбоксе используют `tagChipWash` (alpha 0.12, stroke 0.5px); порядок категорий в галерее `copyright → character → artist → general → meta`; формы лайтбокса — старые скругления. Дизайн ещё не заморожен.
- Лайтбокс — общие `src/components/Lightbox*.vue` (+ `src/lightbox/mount.ts`, `window.Lb`); Obsidian-переменные применяются на галерее, на других маршрутах fallback-цвета.
- Токены: цвета всех сборок живут в `src/shared/theme/theme.css` (`--th-*`; Obsidian-палитра, категории, M3/индиго); `mediavault/style.css` только алиасит их в `--v2c-*`/`--ob-*`/`--bg/--accent/…`, плюс `corners.css`, `tile-shadow.css` (геометрия/тени). `--v2c-*` защищены тестами. `desing*.md`/`DESIGN.md` удалены — не восстанавливать. `views/gallery-v2/`, `FlowGrid`, `V2MasonryGrid`, `GalleryToolbar.vue`, `GalleryWall.vue`, `GalleryHoverOverlay.vue` — удалённые поколения.
- SFW: общий `shared/sfw` + `data-sfw` на `<html>`, маска на плитках/в лайтбоксе; теги не маскируются. Шапка — `shared/AppHeader.vue` (8 controls на телефоне, `⋯`-плашка). Мобильный chrome — `ui/MobileChrome.vue/.css`.
- Тесты галереи: `src/__tests__/Gallery*.test.ts` / `MediaVault*.test.ts` — много контрактных CSS/селекторных пинов; проверки поведения — отдельные. `bunx vitest run` (199 файлов/2602 passed), `bun run type-check`, `bun run build`.
- Хрупкие места: `GalleryChrome` SVG-вырез (карточка пагинации внутри выреза не должна получать фон), `GalleryTile` геометрия чипов зарезервирована пакуером, `MotionPluginWiring` читает `package-lock.json`, `MediaVaultCorners` пинит радиусы `:root`.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Не создавать новое поколение галереи и не возвращать column-dealing упаковку (row-major sacred).
- Не менять запиненные токены/селекторы без осознанной правки контрактных тестов.
- Никаких `window.innerWidth`, `backdrop-filter` на сетке/плитках, `prefers-color-scheme`; новые анимации — через motion-v с `useReducedMotion()`.
- Команды: `bun run build`, `bun run test`, `bun run test:e2e` (нужен живой :5050).
