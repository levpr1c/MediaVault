# shared/ cross-build layer (`static/vue/src/shared/`)

**`git ls-files` based: 17 tracked files / 1929 LOC / 4 subdirs / 12 `.ts` + 5 `.vue`** — committed now, including `shared/cdnProxy.ts` (840 B, imported by mediavault), `shared/fx/ripple.ts` and `shared/galleryCardStyle.ts`, which were all `??` before 2026-10-16. Shared SOURCE, not a bundle: every one of the SIX builds compiles its own copy, so a change here lands in up to six outputs at once.

```
shared/
├── AppHeader.vue        255   MV+CM+settings top bar; theme + lang toggles
├── BrandWordmark.vue     59   the ONE gradient wordmark
├── api.ts                72   canonical fetch (ApiError, requestJson, postJson...)
├── color.ts              69   CATEGORY_COLORS + chipBg/chipStyle/hexToRgba
├── perms.ts              94   hasPerm mirror of the backend gate
├── tags.ts               15   parseTags / esc
├── fx/themeWave.ts       94   the single theme-wave transition
├── modal/ModalShell.vue  61   overlay + panel + opt-in Esc/backdrop/scroll-lock
├── notify/               270   index.ts 3 + useNotify.ts 38 + NotifyHost.vue 229
└── viewer/               782   ComicViewer.vue 710 + spreadLayout.ts 52 + types.ts 20
```

## BLAST RADIUS - ALL SIX REACH IT, VERY UNEVENLY

| Build | Reaches shared/ via |
|---|---|
| portal | ONLY `BrandWordmark.vue` + `fx/themeWave` |
| settings | ONLY `api` + `AppHeader.vue` + `notify` |
| content-mgmt | 8 modules: `api`, `AppHeader`, `BrandWordmark`, `color`, `fx/themeWave`, `modal/ModalShell`, `tags`, `viewer/ComicViewer` + `viewer/types` |
| admin | `api`, `BrandWordmark`, `fx/themeWave`, `modal/ModalShell`, `notify`, `perms`, `viewer/*` |
| mediavault | the full spread incl. `AppHeader`, `cdnProxy` |
| **lightbox** | **NOT through any app folder.** `src/main.ts:1` -> `lightbox/mount.ts:4` -> `components/Lightbox.vue:7-8` -> `shared/color` + `shared/tags` |

The lightbox row is the one that bites: `shared/color.ts` or `shared/tags.ts` is compiled into the IIFE bundle whether or not you touched lightbox. `AppHeader.vue` is NOT universal: admin and portal do not use it.

**shared/ is not a leaf.** `viewer/ComicViewer.vue:45-46` imports `../../composables/useReaderMode` and `useReaderZoom`, and those import back into `shared/viewer/` (`composables/useReaderMode.ts:2-3`, `composables/useReaderZoom.ts:2`). A cycle already exists; a careless `src/composables/*` import drags that composable into all six builds.

## WHERE TO LOOK

| Task | Location |
|---|---|
| Dialog shell (5 consumers) | `modal/ModalShell.vue:54-55` sets `role="dialog"` + `aria-modal` ONLY when `dialogLabel !== null`; all 4 behaviours default off at `:20-25` so migration is behaviour-neutral |
| Toasts | `notify/NotifyHost.vue:58` hardcodes `z-index: 10002`; 4 untokenised colours in `typeColor` `:7-12` (`#34d399` `#ef4444` `#f59e0b` `#6366f1`) repeated as border tints at `:139` `:143` `:147` `:151`. `useNotify.ts:26` = 6000 ms for error/warn, 4000 ms otherwise |
| Theme wave | `fx/themeWave.ts:35-41` is the gate: reduced-motion OR no `document.startViewTransition` -> `onWavePeak()` and `return` at `:40`, never reaching `:50`. Click coords go to `--x`/`--y` at `:44-45` BEFORE the snapshot. No JS timers; durations live in each build's `::view-transition-*` CSS |
| Permissions | `perms.ts:84-94` `hasPerm(role, permissions, perm)` mirrors `src/app/routes/admin.py` (docstring `:2`). Roles `:19`, presets `:21-26`, `ASSIGNABLE_ROLES` `:28` excludes `god`. `parsePermissions` `:37` takes JSON string, object or array; unknown role -> user preset `:76` |
| Reader | `viewer/ComicViewer.vue` props only: `pages` / `title` / `initialPage` (`:48-55`), emits `page-change` (`:57-59`). Modes lightbox / spread / scroll; video pages detected by EXTENSION per `src/app/config.py _VIDEO_EXTS` |
| Spread rules | `viewer/spreadLayout.ts:30` pure fn: page 0 alone, then pairs, `N === 2` is ONE spread `:34-36` |
| Brand | `BrandWordmark.vue:23` declares `--prism-gradient` inside a `<style scoped>` block, so it is NOT reachable from outside |

## CONVENTIONS

- Tokenise nothing new inside `NotifyHost`. Its 4 colours are deliberate and `desing-v2.md:96` forbids porting them.
- `NotifyHost.vue` has TWO style blocks: scoped `:53-178`, then a second UNSCOPED block `:181` because Vue 3 scoped styles break `@keyframes` name matching (comment at `:180`). Do not merge them.
- `--prism-gradient` is re-declared verbatim per build because the shared copy is scoped: `content-mgmt/style.css:59`, `settings/style.css:53`; portal carries its own prism keyframes. `BrandWordmark.vue:5-8` says this outright. Gradient TEXT belongs to the wordmark and nowhere else.
- `viewer/types.ts:4-7`: the shared viewer must not import from an SPA folder. Page data arrives through props; the mediavault side re-exports the type.
- i18n keys are plain labels; token names are never localized.
- 11 vitest files under `src/__tests__/` exercise this layer (`AppHeader`, `ComicViewer`, `ComicViewerSpread`, `ComicPageViewer`, `themeWave`, `AccessView`, `ContentSearch`, `DashboardViewFileViewer`, `SettingsApp`, `SettingsB`, `legacy-xss`). `spreadLayout` is pure and covered by `ComicViewerSpread.test.ts`.

## ANTI-PATTERNS - THIS PROJECT

- Never build a second notification layer or a second toast host. `NotifyHost` owns `z-index: 10002`; `desing-v2.md:96` and `:354` both forbid a competitor.
- Never put gradient text outside `BrandWordmark.vue`.
- Never re-fork `ModalShell`, `NotifyHost`, `themeWave`, `perms.ts`, `color.ts`, `tags.ts` or the viewer into an SPA folder. `themeWave.ts:25-27` records that identical copies in `admin/composables/fx/` and `content-mgmt/composables/fx/` were already deleted for exactly this reason.
- Never make a shared module import from `admin/ mediavault/ content-mgmt/ settings/ portal/ lightbox/`.
- Never add a `src/composables/*` import to `shared/*` without checking which builds now pull it in.
- Never assume a page's dimensions arrive from the reader. `ComicViewer.vue` has ZERO `aspect-ratio` and ZERO `naturalWidth`; pages are `max-width:100%; height:auto`. Dimensions are learned only in the lightbox, via `img.onload`. Do not add either property here.

## COMMANDS

```bash
cd static/vue && npm run build          # vue-tsc --noEmit gates all six, then all six Vite builds
cd static/vue && npm run test           # vitest; shared/ has no co-located suite
grep -rn "from '.*shared/" src --include=*.ts --include=*.vue | grep -v '^src/shared/'
```

## NOTES

- `shared/api.ts` keeps a deliberate fetch-arity guard; see `static/vue/AGENTS.md` before touching it.
- Do not delete or rename `:root` tokens marked `Do not remove.` in consuming builds; see `static/vue/AGENTS.md` for the cyclic-`var()` reason.
- `window.innerWidth` is banned project-wide (5 vitest files assert its absence); responsive work goes in media queries or `useMediaQuery` / `useViewportSize`.
- Do not add npm dependencies without explicit approval. The uncommitted `mediavault/style.css` diff already bends this by switching to `@import '@ibm/plex-sans/...'` + `@fontsource/unbounded`; flagged, not normalised.
