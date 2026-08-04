# static/vue/ — Vue 3 Frontend

**Lightbox + ContentSearch + Admin panel** | **Стек:** Vue 3 + TS + Vite + Tailwind CSS v4

## Структура

```
static/vue/
├── package.json        # vue, @phosphor-icons/vue, @primeicons/vue, @yeger/vue-masonry-wall, vue-router
├── vite.config.ts      # Build: IIFE → ../dist/lightbox.js, base=/static/dist/
├── vitest.config.ts    # happy-dom, src/**/*.{test,spec}.{js,ts}
├── tsconfig.json       # Strict TS, ES2020, bundler resolution, @/ alias
├── src/
│   ├── main.ts         # Entry: Lightbox singleton + conditional mounts
│   ├── App.vue         # Placeholder root
│   ├── style.css       # Global styles (Tailwind + custom)
│   ├── globals.d.ts / env.d.ts
│   ├── components/     # Lightbox split: Lightbox.vue + Shell/Panel/Toolbar/Gallery/Manga,
│   │                   # ContentSearch.vue, masonry-wall.vue
│   ├── admin/          # Vue admin subapp: AdminApp.vue, router.ts, views/PingTest.vue,
│   │                   # composables/usePingTest.ts, style.css
│   ├── composables/    # useMasonry.ts, useMediaUrl.ts
│   ├── hooks/          # useDownload.ts, usePlugins.ts, useSearch.ts
│   └── __tests__/      # 7 тестов: Lightbox, LightboxShell/Panel/Manga, lb-api, ContentSearch, smoke
└── tests/
    └── e2e/            # Playwright: lightbox.spec.ts, playwright.config.ts
```

## Entry Point — `src/main.ts`

Vue **не полный SPA** — **singleton-паттерн**:

```
1. Lightbox singleton: <div data-v-lightbox> → window.Lb.open/close, state через reactive()
2. ContentSearch (conditional): #mv-content-search → ContentSearch.vue, lazy import
3. Admin (conditional): #mv-admin → admin/AdminApp.vue + vue-router
4. Legacy JS грузится параллельно (static/legacy/)
```

## Admin Vue под-app (минимальный)

Админ-панель — **отдельный минимальный Vue под-app**, у него своя точка входа и свой Vite build (НЕ часть main.ts):

```
static/vue/src/admin/
├── admin.ts                    # Свой entry: createApp(AdminApp) + router + mount('#mv-admin-app')
├── AdminApp.vue                # Корневой компонент, <router-view>
├── router.ts                   # vue-router, history base '/admin-vue/', единственный роут /ping
├── views/PingTest.vue          # Единственный view — проверка источников (health check)
├── composables/usePingTest.ts  # Логика тестов: fetch /api/admin-vue/sources + /api/admin-vue/source-test
└── style.css
```

- **Монтирование:** не через `main.ts` — отдельный `src/admin/admin.ts` (`createApp(AdminApp)`, `app.use(router)`, `mount('#mv-admin-app')`). Контейнер `#mv-admin-app` живёт в `admin.html` → шаблон `templates/admin-vue.html`. Сборка — `vite.admin.config.ts` (base `/static/dist/admin/`, outDir `../dist/admin`, ES-формат).
- **Роутер:** `createWebHistory('/admin-vue/')`, `/` редиректит на `/ping`. Один lazy-роут: `/ping` → `views/PingTest.vue`.
- **PingTest.vue** — эталонный минимальный admin-компонент: UI health-check источников (Rule34/Danbooru/плагины). Через `usePingTest` загружает список источников, гоняет набор тестов (`ping`, `ping_mirror`, `search`, `preview`, `details`), показывает сегментированный прогресс-бар, раскрываемые строки с деталями шага (latency, HTTP-статус, размер, скорость), чекбоксы выбора источников/тестов, Run Test / Cancel / Retry.
- Паттерн нового view: роут в `router.ts` + lazy `() => import('./views/X.vue')`.

## Build — Vite

- **Output:** `static/dist/lightbox.js` (IIFE, инлайнит динамические импорты)
- **Admin build:** `vite.admin.config.ts` → `static/dist/admin/assets/admin.js` (модульный, base=`/static/dist/admin/`, вход `admin.html` → шаблон `templates/admin-vue.html`)
- **CSS:** `static/dist/mediavault-vue.css` (Tailwind styles)
- **Base URL:** `/static/dist/`, **Aliases:** `@` → `./src`
- **`static/dist/` в репозитории ОТСУТСТВУЕТ целиком** — это не пустая директория, её нет на диске (`ls static/dist/` → «Нет такого файла или каталога»). Артефакты сборки не коммитятся: `.gitignore:44` (`static/dist/`) и `.gitignore:28` (`dist/`), подтверждено `git check-ignore -v static/dist/lightbox.js` → `.gitignore:44`. `git ls-files static/dist` пуст — не трекается. Это намеренно: сборка идёт по требованию (`npm run build` / admin build), бандлы генерируются в `static/dist/` при локальном билде и раздаются FastAPI по base `/static/dist/`.

## API Communication

Нет выделенного API-клиента — прямой `fetch()`:
- Lightbox: пропсы `onSaveTags`, `onDownload`, `onNavigate` — коллбэки от vanilla JS
- ContentSearch: fetch `/api/content-mgmt/search`
- Admin: fetch `/api/admin-vue/*`

## Конвенции (этот модуль)

- **TypeScript strict** — `noEmit`, `verbatimModuleSyntax`
- **Иконки:** `@phosphor-icons/vue` + `@primeicons/vue` (шрифт иконок), стили — Tailwind
- **Нет Pinia** — state через `reactive()` в `main.ts`
- **CSS Modules** — `camelCaseOnly`

## Антипаттерны (этот модуль)

- **Lightbox-компоненты крупные** — split идёт, но Shell/Panel всё ещё большие
- **vue-router** в package.json, но используется только admin/
- **Legacy import в main.ts** — импортирует `.ts` из `legacy/` (cross-boundary)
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
