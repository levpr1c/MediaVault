# static/legacy — Vanilla JS UI

## OVERVIEW
Легаси-интерфейс на чистом JS, без бандлера (30 файлов): галерея, tagfetch, mediavault, админка. Подключается порядком скриптов из `templates/base.html`. Вытесняется Vue (`static/vue/`); комикс-редактор, tags-manage, tagfetch-вью и ContentSearch уже мигрированы. В C6 удалены comics-tags, ContentSearch-страницы и /mediavault/view (см. AGENTS.md root).

## STRUCTURE
```
static/legacy/
├── shared/                  # общий слой, ядро всей легаси
│   ├── logger.js            # __MV_LOG_LEVEL из window/localStorage
│   ├── utils.js             # Shared.hexToRgba/parseTags/getColumnCount/reorderGalleryDOM, 1075 строк
│   ├── api.js               # fetch-обёртка
│   ├── icons.js             # SiteIcons.getIcon, инлайн SVG
│   ├── init.js              # бутстрап страниц, диспатч по CONFIG.page, грузится ПОСЛЕДНИМ
│   ├── mobile-search.js     # MobileSearch.register()
│   ├── grid/shared-grid.js  # masonry-рендер
│   ├── gallery/             # gallery.js 908 + tags.js + lightbox.ts (заменён Vue)
│   ├── find-originals.ts    # unbundled .ts
│   └── home-bg.js           # three.js canvas на главной
├── mediavault/              # mediavault.js 288 + api.js + db.js
├── tagfetch/                # tagfetch.js + api.js + auto/auto.ts + manual/manual-v2.js 676
└── admin/                   # admin.js
```

## CONVENTIONS
- **LOAD ORDER = контракт** (templates/base.html): logger (в head) → utils → mobile-search → api → grid → tagfetch → mediavault → gallery tags/gallery → `/static/dist/lightbox.js` (Vue-бандл В середине стека) → db → mediavault.js → init.js ПОСЛЕДНИМ. Новый скрипт вставлять в правильное место.
- i18n: глобальный словарь `_i18nData`, ключи в `src/app/i18n.py`.
- Иконки: только `SiteIcons.getIcon` (inline SVG), не хардкодить SVG.
- `Shared.*` — единый источник утилит, не дублировать логику локально.
- Мобильная детекция: CSS-классы `.desktop-only`, НЕ `window.innerWidth` (в основном).
- Свободные `.ts`-файлы (lightbox.ts, auto.ts, find-originals.ts) поставляются без сборки, TS проверяется только vue-сборкой.

## ANTI-PATTERNS
- `window.innerWidth` в gallery/gallery.js:285 (мобильный список тегов) и home-bg.js:10/123 (размер canvas). Не мигрировать до замены легаси, но НОВЫЙ Vue-код обязан использовать useMediaQuery/useViewportSize.
- `MobileSearch.register()` бросает "is not a function" — обёрнут в try-catch, так и оставить.
- `lightbox.ts` заменён Vue-компонентом: легаси-путь не развивать.
- Глобалы без типов: `window.Lb`, `window.Shared`, `_i18nData`.
- Нет сборки, нет модулей: порядок скриптов = всё.

## COMMANDS
```bash
# сборки нет. Проверка .ts через vue-сборку:
cd static/vue && npm run build
```
