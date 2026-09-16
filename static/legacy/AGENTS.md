# static/legacy AGENTS.md

Vanilla JS, no bundler, no imports. Globals via `<script>` tags only.

## OVERVIEW

Legacy UI world. Frozen except gallery/tags/mediavault/tagfetch fixes.
Load order contract owned by `templates/base.html` script stack.
`init.js` always LAST, dispatches by `CONFIG.page`.
`Shared.*` namespace is CANONICAL here. Vue mirrors are separate, do not sync.

## WHERE TO LOOK

| Task | File |
|---|---|
| Boot / page dispatch | `init.js` (LAST script, reads `CONFIG.page`) |
| Canonical helpers | `Shared utils` (`Shared.hexToRgba/parseTags/esc/getColumnCount/reorderGalleryDOM`) |
| Fetch wrapper | `SharedAPI` (all legacy fetch goes here) |
| Grid helpers | `SharedGrid` |
| Main gallery UI | `gallery.js` (908 LAST legacy UI: masonry/grid/list, pagination, bulk) |
| Tag chips | `tags.js` |
| Sidebar / search / modal | `mediavault.js` in `db/` |
| Lightbox bundle | `lightbox bundle` (legacy only) |
| Manual tagfetch | `tagfetch/manual-v2.js` + `tagfetch/api.js` (`TagfetchAPI`) |
| Mobile search | `mobile-search` (loaded early, before SharedAPI) |
| Vue bridge only | `find-originals.ts`, `tagfetch/auto/auto.ts` (imported by Vue `main.ts`) |
| Dead, ignore | `gallery/lightbox.ts` (replaced by Vue), `static/lib/three.module.js` (zero refs) |

## CONVENTIONS

- Keep script order: logger, Shared utils, mobile-search, SharedAPI, SharedGrid, gallery/tags, lightbox bundle, db/mediavault, init.js LAST.
- Use `Shared.esc()` for all HTML injection, `Shared.parseTags()` for tag strings.
- Use `Shared.getColumnCount()` / `Shared.reorderGalleryDOM()` for layout, no local clones.
- `TagfetchAPI` delegates to `SharedAPI`, never raw `fetch()`.
- `CONFIG.page` values drive `init.js` dispatch, add new page branch there.
- `.ts` files here are UNBUNDLED, no build step, Vue imports two bridge files directly.

## ANTI-PATTERNS

- NEVER add bundler imports, modules, or build tooling in legacy.
- NEVER develop `gallery/lightbox.ts`, replaced by Vue.
- NEVER re-implement fetch in tagfetch, use `SharedAPI` via `TagfetchAPI`.
- FORBIDDEN `window.innerWidth` for mobile logic, CSS `.desktop-only` only.
- NEVER touch `static/lib/three.module.js`, DEAD code, zero refs.
- NEVER reorder `base.html` script stack without updating `init.js` assumptions.
