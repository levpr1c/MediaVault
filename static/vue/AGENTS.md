# static/vue — фронтенд (Vue 3 + TS + Vite 8, Bun)

- Пакетный менеджер: **Bun 1.4.5** (`bun.lock`, `bun install --frozen-lockfile`). `package-lock.json` не используется для установки, но читается `src/__tests__/motionPluginSources.ts` — не удалять.
- Одна сборка: `bun run build` = `vue-tsc --noEmit && vite build && BUILD_STEP=shell vite build`; единый `vite.config.ts`. Старые `vite.*.config.ts` удалены. `static/dist` gitignored, в Docker собирается в образе.
- Точки входа (`BUILD_STEP=apps`): `src/admin/admin.ts`, `src/content-mgmt/content-mgmt.ts`, `src/mediavault/mediavault.ts`, `src/portal/portal.ts` (+ `mount.ts`), `src/settings/settings.ts`; `shell` — `src/shell/prepaint.ts` → `dist/shell/boot.js`.
- Версии (2026-12-25): vue 3.5.48, vue-router 5.7.7, pinia 4.1.1, vue-i18n 11.6.0, motion-v 2.15.0, vite 8.4.6, vitest 5.1.2, vue-tsc 3.4.4, **TypeScript 6.0.3** (TS 7.1.2 несовместим с vue-tsc 3.4.4).
- `motion-v`: `MotionPlugin` ставится ровно один раз в каждой точке входа; обязательны `MotionConfig reduced-motion="user"` + `useReducedMotion()`; `setupHappyDom.ts` — два шима для happy-dom 21 (eager `Animation.finished`, привязка `onfinish`/`oncancel`) под motion-dom 15.
- Токены у каждой сборки свои (`*/style.css`); `--v2c-*` (10), радиусы 4/8/12/16/20, шрифты `Unbounded` (заголовки/лого) + `Medeo Sans` (тело) запинены тестами (`MediaVaultTokens`, `MediaVaultCorners`, `MediaVaultLightContrast`, `GalleryUiStyleTokens`). `--v2c-accent` запрещён; светлая тема — только цвета после `:root`, без `prefers-color-scheme`.
- Запрещено: `window.innerWidth` в коде (только CSS media queries/composables), `backdrop-filter` на сетке/плитках, Tailwind в mediavault (Tailwind v4 — только content-mgmt/lightbox; в lightbox-сборку удалена).
- Удалённые артефакты: `src/App.vue`, `src/main.ts`, `templates/base.html`, `static/css/`, `static/fonts/`, `static/legacy/`, `views/gallery-v2/`, `vite.*.config.ts`, `src/lightbox/mount.ts` как entry.
- `src/shell/{boot,csrfFetch,prepaint}.ts` — живые (IIFE entry `dist/shell/boot.js`); `index/logger/bootConfig` удалены как мёртвые (2026-12-25).
- Тесты: `bunx vitest run` — 199 файлов / 2602 passed / 2 expected-fail; Playwright — `bun run test:e2e` (нужен живой :5050, в CI не запускается). happy-dom без layout — зелёный vitest не доказывает геометрию/пиксели.
- i18n: `src/i18n/locales/{en,ru}.json` синхронизировать с `src/app/i18n.py`.
- Разделы: `src/mediavault/` (галерея/поиск/комиксы/новое; см. свой KB), `src/admin/`, `src/content-mgmt/`, `src/portal/`, `src/settings/`, `src/shared/`.
