# MEDIAVAULT VUE 3 FRONTEND

**Сгенерировано:** 2026-08-22 · Дочерний от корневого AGENTS.md

## OVERVIEW
Vue 3 + TS + Vite + Tailwind v4 (CSS-first, tailwind.config НЕТ). НЕ одно SPA: ШЕСТЬ независимых Vite-сборок. Deps: vue-router, pinia 4, vue-i18n 11, echarts, @phosphor-icons/vue, motion-v (MotionPlugin), @ibm/plex-sans. Masonry завендорен (`masonry-wall.vue`).

## STRUCTURE
```
static/vue/
├── src/
│   ├── main.ts              # 14 строк: legacy-bridge импорты + mountLightbox()
│   ├── lightbox/mount.ts    # синглтон lightbox: window.Lb/__lbState, double-mount guard, popstate-close (201)
│   ├── components/          # Lightbox.vue 1424 (монолит!) + Shell 95/Panel 680/Toolbar 234/Gallery 515/Manga 451; masonry-wall
│   ├── mediavault/          # SPA галереи (~5.5k): MediaVaultApp 102, router 43, stores/useMediaVaultStore 67,
│   │                        #   hooks/ (useSearch 388, useDownload 241, usePlugins 82),
│   │                        #   views/ (ComicsCatalogView 613, ComicReaderView 261, search/SearchView 10),
│   │                        #   components/ (ContentSearch 898 + Card/SearchBar/SourceBar/JrDialog/Pagination/Results, ComicViewerModal 373)
│   ├── content-mgmt/        # SPA тегирования (~6k) → СВОЙ AGENTS.md
│   ├── admin/               # SPA админки → СВОЙ AGENTS.md (src/admin/)
│   ├── portal/              # login/home/setup SPA (~3.6k): SetupApp 721, HomeApp 332, LoginApp 117, routes.ts, store.ts;
│   │                        #   ⚠ setup-wizard-example.html 997 LOC — мёртвый артефакт
│   ├── settings/            # standalone настройки: SettingsApp 433, stores/useSettingsStore 123
│   ├── shared/              # кросс-апп: viewer/ComicViewer.vue 1030 (+types, spreadLayout), AppHeader 272,
│   │                        #   notify/ (NotifyHost 229, useNotify), fx/themeWave 94
│   ├── composables/         # useMasonry, useMediaQuery, useMediaUrl, useViewportSize
│   ├── i18n/                # index.ts + locales/{en,ru}.json (vue-i18n)
│   └── __tests__/           # 34 vitest-файла, ~355 it()
├── tests/e2e/               # playwright: lightbox 20 · admin 4 · metrics 4 · spa-smoke 4 (=32)
├── vite.config.ts           # lightbox (root): iife + inlineDynamicImports → lightbox.js; Tailwind ЗДЕСЬ
└── vite.{admin,mediavault,content-mgmt,settings,portal}.config.ts  # es/code-split; Tailwind ТОЛЬКО в content-mgmt (остальные 4 — ручные CSS-переменные)
```

## ENTRY POINTS & MOUNTING
| Bundle | Вход | Template | Контейнер |
|--------|------|----------|-----------|
| lightbox.js | main.ts → lightbox/mount | templates/base.html (середина script-стека) | detached div, window.Lb |
| admin | src/admin/admin.ts | admin.html (standalone) | #mv-admin-app |
| mediavault | src/mediavault/mediavault.ts | mediavault.html (standalone) | #app; роут /mediavault/search оборачивает ContentSearch |
| content-mgmt | content-mgmt.ts | content-mgmt.html (standalone) | #app |
| settings | settings/settings.ts | settings.html (standalone) | #app |
| portal | portal/portal.ts | login.html + home.html + setup.html (standalone) | #app |

- ContentSearch БОЛЬШЕ НЕ ленивый виджет в main.ts (#mv-content-search удалён) — это роут mediavault SPA (deep-link ?site=/?q=).
- Топ-level `hooks/` УДАЛЁН — переехал в mediavault/hooks/.

## BUILD
`npm run build` = `vue-tsc --noEmit && vite build` (корневая, ЧИСТИТ весь dist/) → затем 5 суб-сборок ПАРАЛЛЕЛЬНО (`concurrently --kill-others-on-fail`; у каждой emptyOutDir только свой `../dist/<sub>/`). ⚠ npm-run-all НЕ использовать — падает на не-semver версии `1.4.7.2`.

## TS / TESTS
- tsconfig: strict, verbatimModuleSyntax (`import type` обязателен), isolatedModules, noEmit, alias `@/* → ./src/*`; tests/e2e вне include.
- vitest 4: happy-dom, globals:true, только `src/**/*.{test,spec}.*`.
- e2e: baseURL :5050 (или $BASE_URL), chromium, self-skip без живого сервера. Креды e2e = live-DB admin/admin (≠ pytest admin/admin123).

## CONVENTIONS
- Lightbox = синглтон (reactive state + window.Lb API), не роут. Pinia: admin/settings/mediavault/portal — но НЕ lightbox.
- Иконки @phosphor-icons/vue; i18n vue-i18n — backend LOCALE отдельная система, синхронизировать вручную.
- Новые async-компоненты — lazy-import по контейнеру. MotionPlugin подключён в lightbox/content-mgmt/mediavault монтах.
- style.css каждого standalone-приложения содержит :root токены-зеркало base.css с пометкой «Do not remove» (без них var()-циклы → прозрачный фон).
- CM restyle-токены (content-mgmt/style.css :root): акцент оранжевый — тёмная тема `--accent:#ff9800` / `--accent-hover:#fb8c00` / `--accent-glow:rgba(255,152,0,.14)`; светлая темнее ради контраста — `#ef6c00` / `#e65100` / `rgba(239,108,0,.14)`. Шкала радиусов: панели 12 / карточки 10 / кнопки 8 (= `--radius`, дефолт большинства компонентов) / чипы 6; 999px — только пилюли-счётчики, точки/круги 50%.
- Анимации через motion-v (^2.3.0; пружины/AnimatePresence): КАЖДАЯ анимация гейтится prefers-reduced-motion — useReducedMotion из motion-v ИЛИ CSS-fallback `@media (prefers-reduced-motion: reduce) { … { transition: none } }`.

## VIDEO BADGE (GALLERY CARDS)
Паттерн бейджа видео на карточках галереи. **Для content-mgmt использовать общий компонент `src/content-mgmt/components/common/VideoBadge.vue`** — `<VideoBadge v-if="isVideo" />` внутри относительно-позиционированного контейнера превью (используется в TagManagerView + AutoResultsGrid). Эталон паттерна: `src/mediavault/components/ContentSearchCard.vue` (markup :144-148, CSS :248-263) — mediavault держит инлайн-копию (сборки независимы, импорт между ними невозможен). **Копировать 1:1 — НЕ редизайнить** (значения выверены).

Разметка (внутри `.cs-card-thumb`, поверх img):
```html
<span v-if="hasVideo(item)" class="cs-vid-badge">
  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
    <polygon points="5,3 19,12 5,21" />
  </svg>
</span>
```

CSS (essentials):
```css
.cs-vid-badge {
  position: absolute;
  z-index: 2;
  top: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
}
```

Photo-first карточка: img `width:100%; height:auto` — натуральные пропорции сохраняются, masonry поглощает разную высоту карточек (рецепт `ContentSearchCard.vue:200-204`).

## ANTI-PATTERNS
- Lightbox.vue 1424 — неразбитый монолит (split начат: Shell/Panel/Toolbar/Gallery/Manga выделены).
- Тесты ассертят сырой CSS через cssBlock() — переименование селектора ломает тесты, не UI.
- portal/src/setup-wizard-example.html — мёртвый артефакт 997 LOC.
- window.Lb/__lbState — нетипизированные глобалы.

## COMMANDS
```bash
cd static/vue && npm run build        # все 6 сборок
npm run build:{admin,mediavault,content-mgmt,settings,portal}  # одиночная
npm run type-check                    # vue-tsc --noEmit
npm run test                          # vitest run
npm run test:e2e                      # нужен живой сервер :5050
```
