# content-mgmt: Content-Mgmt Vue SPA

## OVERVIEW
- Entry `content-mgmt.ts` mounts `ContentMgmtApp.vue`: glass shell, sidebar + topbar + `<router-view/>`.
- `router.ts`: 8 routes: `tags`, `tag-categories`, `tag-aliases`, `comics`, `comics-wizard`, `tagfetch`, `tagfetch-manual`, `tagfetch-auto`.
- New route must sync to `_LIVE_CM_SPA_PATHS` in `pages.py`; catchall at `pages.py:285` 404s unknown paths.
- Backend pairing: `routes/tagfetch.py` + `routes/comics/` + `tagfetch_comics.py`.
- Tailwind v4 here (only CM + lightbox builds); orange tokens; radii panels 12 / cards 10 / buttons 8 / chips 6.

## WHERE TO LOOK
| Task | Location |
|---|---|
| Tags table + tabs | `views/TagManagerView.vue` (282) + `components/tabs/` |
| Categories CRUD | `views/TagCategoriesView.vue` |
| Aliases merge | `views/TagAliasesView.vue` |
| Comics grid + editor | `views/ComicsEditorView.vue` (1528) + `components/comics/` |
| Comics ingest wizard | `views/ComicsWizardView.vue` (1221) |
| Tagfetch queue | `views/TagFetchView.vue` |
| Manual fetch + browser | `views/TagFetchManualView.vue` (1292) + `components/tagfetch/FileBrowser.vue` (444) |
| Auto batch + SSE | `views/TagFetchAutoView.vue` |
| Fetch wrapper | `api/comics.ts`: `requestJson` / `postJson` / `postMultipart` + `ComicsApiError` |
| Chip colors | `utils/categoryColors.ts`: `chipBg` / `chipStyle` (7+ importers) |

## CONVENTIONS
- All Vue server calls go through `api/comics.ts`; no raw `fetch` in views.
- Chips always via `chipBg` / `chipStyle`; never hardcode category colors.
- Split oversized views by seam: polling into `composables/useComicsJob`, modals into `components/comics/`, wizard steps into per-source components.
- Preserve `defineExpose` API on split: `openPageViewer`, `comicThumb` (ComicsEditor).
- `FileBrowser.vue` stays standalone; TagFetchManual splits only at hover-popup / save seams.
- Wizard split keeps 3-step flow: `useWizardSteps` composable + one component per source.

## ANTI-PATTERNS
- Re-splitting `TagManagerView`: already split into `components/tabs/`, leave it.
- Raw `fetch` / axios in views; use `requestJson` / `postJson` / `postMultipart`.
- Hardcoded chip colors or radii; use `categoryColors.ts` + orange tokens + radii scale.
- Router path without `_LIVE_CM_SPA_PATHS` sync; page 404s via catchall.
- Renaming `defineExpose` names or modal props when extracting ComicsEditor parts.
- Importing Tailwind v4 into other Vue builds; scoped to CM + lightbox only.
