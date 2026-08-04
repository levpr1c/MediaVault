# static/legacy/ — Vanilla JS UI

**33+ файлов, без bundler** — gallery, comics, tagfetch, admin, shared-утилиты.
Постепенно заменяется Vue-компонентами, но остаётся основной UI.

## Структура

```
static/legacy/
├── shared/            # Общие модули (9 файлов + подпапки comics/gallery/grid)
│   ├── api.js         # fetch-обёртка
│   ├── icons.js       # SiteIcons.getIcon() — inline SVG
│   ├── utils.js       # hexToRgba, parseTags, getColumnCount, reorderGalleryDOM...
│   ├── init.js        # Инициализация страниц
│   ├── logger.js      # Логирование
│   ├── grid/          # shared-grid.js — masonry/grid renderer
│   ├── gallery/       # gallery.js, tags.js, lightbox.ts (заменён Vue), find-originals.ts
│   ├── comics/        # comics.js, comics-list.js, comics-search.js, picker-bridge.js
│   ├── mobile-search.js, home-bg.js
├── content/           # CM UI: main.js (роутер), tags.js, comics.js, nhentai_search.js,
│                      # tags-manage/, utils.js
├── mediavault/        # MV UI: mediavault.js, api.js, db.js
├── tagfetch/          # tagfetch.js, api.js, auto/auto.ts, manual/manual-v2.js
└── admin/             # admin.js
```

## Конвенции (этот модуль)

- **i18n:** `_i18nData` — глобальный dict (ключи в `src/app/i18n.py`)
- **Иконки:** `SiteIcons.getIcon(name)` — inline SVG
- **Shared утилиты:** `Shared.hexToRgba()`, `Shared.parseTags()`, `Shared.getColumnCount()` — единый источник
- **Mobile:** нет `window.innerWidth` — `.desktop-only` через CSS
- **TS-файлы** (lightbox.ts, auto.ts, etc.) — без bundler, подключаются напрямую

## Антипаттерны (этот модуль)

- **`window.innerWidth/innerHeight` в layout-коде** — используется напрямую (не CSS-media):
  - `shared/gallery/gallery.js:285` — выбор мобильного списка тегов `categorizedTagsMobile` vs `categorizedTagsList` по `window.innerWidth <= 768`
  - `shared/home-bg.js:10/123` — размер канваса фона по `window.innerWidth/innerHeight`
  - Вне scope волны F1 (Vue): не мигрировать, пока legacy не заменён Vue-компонентами. Новый Vue-код обязан использовать `useMediaQuery()`/`useViewportSize()` (см. static/vue/AGENTS.md)
- **`MobileSearch.register()`** — бросает "is not a function", обёрнуто в try-catch
- **lightbox.ts** — заменён Vue-компонентом, legacy-путь не развивать
- **Глобальные объекты** (window.Lb, window.Shared, _i18nData) — нет type-safe
- **Нет сборки** — файлы подключаются через `<script>` в templates/

## Команды

Нет сборки — файлы подключаются через `<script>` в `templates/`
