# MEDIAVAULT VUE 3 FRONTEND

**Сгенерировано:** 2026-08-09 · Дочерний от корневого AGENTS.md · Package `static/vue/`

## OVERVIEW
Vue 3 + TS + Vite + Tailwind CSS v4. НЕ SPA: пять независимых Vite-сборок в одном пакете. Основной `main.ts` (lightbox-синглтон + условный виджет), отдельные сборки админки (`src/admin/`), mediavault, content-mgmt и настроек (`src/settings/`), CSS-first Tailwind v4 (`@import "tailwindcss"` — файла tailwind.config НЕТ). Внешние deps: `@phosphor-icons/vue`, `vue-router`, `pinia`, `vue-i18n`, `echarts` (Chart.js убран). `@primeicons/vue` и `@yeger/vue-masonry-wall` УДАЛЕНЫ (masonry завендорен в `masonry-wall.vue`).

## STRUCTURE
```
static/vue/
├── src/
│   ├── main.ts            # вход: lightbox-синглтон + условные монтирования
│   ├── App.vue            # корневой компонент (используется admin)
│   ├── style.css          # 1 строка: @import "tailwindcss"
│   ├── components/
│   │   ├── Lightbox.vue           # 1424 строки — монолит, mid-split
│   │   ├── LightboxShell.vue 95 · LightboxPanel.vue 680
│   │   ├── LightboxToolbar.vue 234 · LightboxGallery.vue 515 · LightboxManga.vue 451
│   │   ├── ContentSearch.vue 908 · ContentSearch{Card,JrDialog,Pagination,Results,SearchBar,SourceBar}.vue
│   │   ├── ContentSearchShared.ts · masonry-wall.vue (vendored)
│   ├── admin/             # отдельное суб-приложение → свой AGENTS.md (src/admin/AGENTS.md)
│   ├── settings/          # settings.ts (entry) · style.css (токены-зеркало base.css) · SettingsApp.vue 590 · mount.ts · stores/useSettingsStore.ts (Pinia)
│   ├── composables/       # useMasonry, useMediaQuery, useMediaUrl, useViewportSize
│   ├── hooks/             # useDownload, usePlugins, useSearch
│   ├── i18n/              # index.ts + locales/{en,ru}.json (vue-i18n)
│   └── __tests__/         # 15 vitest-файлов (169 it) — unit-тесты co-located
├── tests/e2e/             # 3 spec: lightbox 20 · admin 4 · metrics 4 (28 тестов)
├── index.html · admin.html · settings.html · vite.config.ts · vite.admin.config.ts · vite.settings.config.ts · vitest.config.ts
└── tsconfig.json · package.json
```

## ENTRY POINTS
- **`src/main.ts` — не SPA.** Всегда: lightbox-синглтон (detached `<div data-v-lightbox>` на body, `reactive()` state, `window.Lb.open/close` + `window.__lbState`). Bridge-импорты 3 legacy-модулей (gallery/lightbox, find-originals, tagfetch/auto) — намеренно, документировано в файле. Условное монтирование: `#mv-content-search` → lazy `ContentSearch.vue`. Настройки в lightbox-бандл НЕ входят (отдельная сборка, см. ниже). `popstate` → закрыть лайтбокс.
- **`src/admin/admin.ts` — свой вход.** `createApp(AdminApp)` + Pinia + i18n + vue-router, `mount('#mv-admin-app')`. В `main.ts` НЕ входит.
- **`src/settings/settings.ts` — свой вход (standalone).** `initSettings()` из `./mount` (`mountSettingsApp`: Pinia + i18n + SettingsApp.vue) + `./style.css` (токены). Рендерит `templates/settings.html` → `/static/dist/settings/assets/settings.js`. В `main.ts` НЕ входит.

## BUILD
Пять конфигов, все обязательны. Вывод → `../dist` (= `static/dist/`, gitignored; сейчас собран: lightbox.js, mediavault-vue.css, admin/, mediavault/, content-mgmt/, settings/).
- **`vite.config.ts`**: base `/static/dist/`, формат **iife** + `inlineDynamicImports` → один `lightbox.js`; `cssCodeSplit: false` → `mediavault-vue.css`; CSS modules `camelCaseOnly`; Tailwind-плагин.
- **`vite.admin.config.ts`**: base `/static/dist/admin/`, формат **es** (code-split), вход `admin.html` → `assets/admin.js`; Tailwind-плагина НЕТ — админка на ручных CSS-переменных; `src/admin/style.css` дублирует :root-токены намеренно (комментарий "Do not remove").
- **`vite.mediavault.config.ts`**: base `/static/dist/mediavault/`, формат **es** (code-split), вход `mediavault.html` → `assets/mediavault.js`; Tailwind-плагина НЕТ.
- **`vite.content-mgmt.config.ts`**: base `/static/dist/content-mgmt/`, формат **es** (code-split), вход `content-mgmt.html` → `assets/content-mgmt.js`; Tailwind-плагина НЕТ.
- **`vite.settings.config.ts`**: base `/static/dist/settings/`, формат **es** (code-split), вход `settings.html` → `assets/settings.js`; Tailwind-плагина НЕТ — зеркало admin-сборки; `src/settings/style.css` дублирует :root-токены base.css намеренно (комментарий "Do not remove").
- `npm run build` = `vue-tsc --noEmit && vite build && vite build --config vite.admin.config.ts && vite build --config vite.mediavault.config.ts && vite build --config vite.content-mgmt.config.ts && vite build --config vite.settings.config.ts`.

## TS / TESTS
- **tsconfig**: `strict`, `verbatimModuleSyntax` (`import type` обязателен), `isolatedModules`, `allowImportingTsExtensions`, `noEmit` (проверяет vue-tsc), target ES2020, `moduleResolution: bundler`, alias `@/* → ./src/*`. `tests/e2e/` НЕ в `include` (в typecheck не попадает).
- **vitest 4**: happy-dom, `globals: true`, include ТОЛЬКО `src/**/*.{test,spec}.{js,ts}` → unit-тесты co-located в `src/__tests__/`.
- **e2e** (`tests/e2e/playwright.config.ts`): baseURL `http://localhost:5050` (или `$BASE_URL`), chromium only, self-skip при недоступном сервере (`test.skip(!ok)`). Требует ЖИВОЙ сервер. Креды e2e = live-DB `admin`/`admin` (≠ pytest `admin`/`admin123`).

## CONVENTIONS
- Синглтон, не SPA. Состояние: `reactive()` в main.ts; Pinia в admin + settings (не в lightbox).
- Иконки — `@phosphor-icons/vue`. Локализация — vue-i18n; backend имеет ОТДЕЛЬНЫЙ LOCALE dict — синхронизировать вручную.
- Новые async-компоненты — lazy-import с условным монтированием по контейнеру.

## ANTI-PATTERNS
- `Lightbox.vue` 1424-строчный монолит (идут в split: Shell/Panel/Toolbar/Gallery/Manga уже выделены). `ContentSearch.vue` 908.
- `hooks/` И `composables/` сосуществуют (React-нейминг протёк в Vue).
- `window.Lb` / `window.__lbState` — глобальный API без type-safe интеграции.
- Legacy-импорты в `main.ts` — кросс-граничный bridge.
- Тесты ассертят сырой CSS через `cssBlock()` — переименование селектора ломает тесты, не ломая UI.

## COMMANDS
```bash
cd static/vue && npm run build        # vue-tsc && vite build && vite build --config vite.admin.config.ts && vite build --config vite.mediavault.config.ts && vite build --config vite.content-mgmt.config.ts && vite build --config vite.settings.config.ts
cd static/vue && npm run dev          # vite dev-сервер
cd static/vue && npm run test         # vitest run (unit, src/__tests__)
cd static/vue && npm run test:e2e     # playwright, НУЖЕН живой сервер на :5050
cd static/vue && npm run type-check   # vue-tsc --noEmit
```
