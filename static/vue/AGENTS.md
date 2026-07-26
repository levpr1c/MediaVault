# static/vue/ — Vue 3 Frontend

**Lightbox + ContentSearch компоненты** | **Стек:** Vue 3 + TypeScript + Vite + Tailwind CSS v4 + PrimeVue

## Структура

```
static/vue/
├── package.json        # npm deps: vue, primevue, masonry-layout, vue-router
├── vite.config.ts      # Build: IIFE → ../dist/lightbox.js, base=/static/dist/
├── vitest.config.ts    # Unit tests: happy-dom, src/**/*.{test,spec}.{js,ts}
├── tsconfig.json       # Strict TS, ES2020, bundler resolution, @/ alias
├── index.html          # Vite entry (SPA HTML)
├── src/
│   ├── main.ts         # Entry: Lightbox singleton + conditional ContentSearch mount
│   ├── App.vue         # Placeholder root component
│   ├── style.css       # Global styles (Tailwind + custom)
│   ├── globals.d.ts    # Global type declarations
│   ├── env.d.ts        # Vite env types
│   ├── components/
│   │   ├── Lightbox.vue          # Main lightbox (1673 строки) — zoom, tags, nav, download
│   │   └── ContentSearch.vue     # Content search widget (1631 строка) — R34/Dan/NH/EH
│   ├── composables/
│   │   └── useMasonry.ts         # Masonry layout composable
│   ├── hooks/
│   │   ├── useDownload.ts        # Download logic
│   │   ├── usePlugins.ts         # Plugin source management
│   │   └── useSearch.ts          # Search state management
│   ├── viewers/
│   │   ├── gallery-viewer.ts     # Gallery viewing mode
│   │   └── manga-viewer.ts       # Manga/comics viewing mode
│   └── __tests__/
│       ├── Lightbox.test.ts      # Lightbox unit tests
│       ├── lb-api.test.ts        # window.Lb API tests
│       └── smoke.test.ts         # Smoke tests
└── tests/
    └── e2e/
        ├── lightbox.spec.ts      # Playwright e2e tests
        └── playwright.config.ts  # Chromium, baseURL=localhost:5050
```

## Entry Point — `src/main.ts`

Vue **не используется как полный SPA**. Это **singleton-паттерн**:

```
1. Lightbox singleton:
   - Создаёт <div data-v-lightbox>, монтирует LightboxComponent
   - Экспортит window.Lb.open(index, data, opts) / window.Lb.close()
   - Reactive state через Vue 3 reactive()

2. ContentSearch (conditional):
   - Если на странице есть #mv-content-search — монтирует ContentSearch.vue
   - Lazy import через dynamic import()

3. Legacy JS загружается параллельно:
   - static/legacy/shared/gallery/lightbox.ts (замещается Vue-компонентом)
   - static/legacy/shared/find-originals.ts
   - static/legacy/content/main.js (CM SPA роутер)
   - static/legacy/tagfetch/auto/auto.ts
```

## Build — Vite

- **Output:** `static/dist/lightbox.js` (IIFE, инлайнит все динамические импорты)
- **CSS:** `static/dist/mediavault-vue.css` (Tailwind + PrimeVue styles)
- **Base URL:** `/static/dist/`
- **Aliases:** `@` → `./src`

## API Communication

Нет выделенного API-клиента. Компоненты используют `fetch()` напрямую:
- Lightbox: пропсы `onSaveTags`, `onDownload`, `onNavigate` — коллбэки от vanilla JS
- ContentSearch: прямые `fetch('/api/content-mgmt/search')` внутри компонента

## Конвенции (этот модуль)

- **TypeScript strict** — `noEmit: true`, `verbatimModuleSyntax: true`
- **PrimeVue unstyled** — `app.use(PrimeVue, { unstyled: true })`, стили через Tailwind
- **Props через пропсы** — нет Pinia/Vuex, state через `reactive()` в `main.ts`
- **CSS Modules** — `localsConvention: camelCaseOnly`, scoped имена

## Антипаттерны (этот модуль)

- **Lightbox 1673 строки** — монолитный компонент, нужен split на sub-компоненты
- **Нет Vue Router** — `vue-router` в package.json, но не используется
- **Legacy import в main.ts** — импортирует `.ts` из `legacy/` напрямую (cross-boundary)
- **window.Lb API** — глобальный объект, нет type-safe интеграции

## Команды

```bash
cd static/vue
npm run build          # vue-tsc --noEmit && vite build → ../dist/lightbox.js
npm run dev            # Vite dev server
npm run test           # vitest run (unit tests)
npm run test:watch     # vitest (watch mode)
npm run test:e2e       # playwright test
npm run type-check     # vue-tsc --noEmit
```
