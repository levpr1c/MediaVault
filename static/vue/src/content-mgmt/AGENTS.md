# AGENTS.md — Vue Content Management SPA (static/vue/src/content-mgmt/)

Дочерний документ static/vue/AGENTS.md. SPA тегирования на `/content-mgmt`: tag manager, категории/алиасы тегов, редактор комиксов, tagfetch manual/auto.

## OVERVIEW
Своя Vite-сборка (vite.content-mgmt.config.ts, es, **Tailwind v4 plugin** + шрифты через npm `@ibm/plex-sans`; в style.css сохранён блок :root токенов «Do not remove»), template content-mgmt.html, entry `content-mgmt.ts` (18): createApp(ContentMgmtApp) + Pinia + i18n + router + MotionPlugin + mountLightbox() → #app. Активная зона разработки (HEAD = glass-morphism redesign в стиле admin).

## ROUTER (7 маршрутов)
| Route | View | LOC |
|-------|------|-----|
| `/` | TagManagerView | 2084 ⚠ монолит |
| /tag-categories | TagCategoriesView | 141 |
| /tag-aliases | TagAliasesView | 244 (пара с routes/tag_aliases.py) |
| /comics-editor | ComicsEditorView | 1475 ⚠ |
| /tagfetch | TagFetchView | 128 (обёртка) |
| /tagfetch/manual | TagFetchManualView | 966 |
| /tagfetch/auto | TagFetchAutoView | 264 |

## SUBTREE
```
content-mgmt/
├── components/
│   ├── ComicPageViewer.vue 196
│   └── tagfetch/   # FileBrowser 477 · AutoFolderPicker 348 · AutoResultsGrid 317 ·
│                   # AutoScanProgress 228 · FolderPicker 233 · auto-types.ts 75 · categoryColors.ts 42
├── composables/    # useAutoScan 250 · useFolderTree 156 · fx/ripple 69
├── utils.ts 75 · style.css · ContentMgmtApp.vue 357
```

## BACKEND PAIRING
- TagFetch* views ↔ routes/tagfetch.py (/api/auto_*, check_status, popular_tags).
- TagAliasesView ↔ routes/tag_aliases.py ↔ tests/test_tag_aliases.py.
- ComicsEditorView ↔ routes/comics.py.

## ANTI-PATTERNS
- TagManagerView.vue 2084 и ComicsEditorView.vue 1475 — крупнейшие монолиты фронтенда; при правках дробить по секциям.
- Glass-morphism дизайн-язык копирует админку — держать токены в style.css синхронно с admin/style.css.
