# static/legacy — Vanilla JS UI

## OVERVIEW
Легаси-интерфейс на чистом JS (~4900 LOC, 30 файлов), без бандлера: галерея, tagfetch, mediavault, find-originals, home-bg (three.js). Вытесняется Vue; comics/tags-manage/tagfetch-view/ContentSearch уже мигрированы. Подключается порядком скриптов из templates/base.html.

## STRUCTURE
```
static/legacy/
├── shared/
│   ├── logger.js            # __MV_LOG_LEVEL из window/localStorage
│   ├── utils.js             # Shared.*: hexToRgba/parseTags/getColumnCount/reorderGalleryDOM (1075)
│   ├── api.js · icons.js (SiteIcons inline SVG) · mobile-search.js · init.js (бутстрап, грузится ПОСЛЕДНИМ)
│   ├── grid/shared-grid.js 143          # masonry-рендер
│   ├── gallery/gallery.js 908 · tags.js 224 · lightbox.ts 125 (ЗАМЕНЁН Vue — не развивать)
│   ├── find-originals.ts 464           # unbundled .ts
│   └── home-bg.js 145                  # three.js canvas
├── mediavault/   # mediavault.js 288 + api.js + db.js
└── tagfetch/     # auto/auto.ts 410 · manual/manual-v2.js 676 · api.js · tagfetch.js
```

## CONVENTIONS
- **LOAD ORDER = контракт** (base.html): logger(head) → utils → mobile-search → api → shared-grid → [body:] tagfetch(api→manual→tagfetch) → mediavault/api → gallery(tags→gallery) → **dist/lightbox.js (Vue, середина стека)** → mediavault/db → mediavault.js → init.js LAST. Новый скрипт вставлять в правильное место.
- i18n: глобальный `_i18nData`, ключи живут в src/app/i18n.py.
- Иконки только SiteIcons.getIcon; утилиты только Shared.* — не дублировать локально.
- Мобильная детекция: CSS-классы .desktop-only, не window.innerWidth.
- Свободные .ts (lightbox.ts, auto.ts, find-originals.ts) поставляются без сборки; TS проверяется только vue-сборкой (`cd static/vue && npm run build`).

## ANTI-PATTERNS
- window.innerWidth в gallery/gallery.js и home-bg.js — не мигрировать до замены легаси; НОВЫЙ Vue-код обязан использовать useMediaQuery/useViewportSize.
- MobileSearch.register() бросает "is not a function" — обёрнуто try-catch, так оставить.
- lightbox.ts заменён Vue-компонентом — легаси-путь не развивать.
- Нетипизированные глобалы: window.Lb, window.Shared, _i18nData.
