# Admin SPA (`static/vue/src/admin/`)

## OVERVIEW

* Standalone Vue SPA for instance admin. Separate bundle, separate HTML.
* Entry: `admin.ts` mounts `AdminApp.vue` on `#mv-admin-app`.
* Shell: `AdminApp.vue` = nav sidebar + `RouterView` + `NotifyHost`.
* Served via `admin.html`. Full page reload when coming from other SPAs.
* Manual CSS vars, blue accent. No Tailwind in here.
* Backend pair: `routes/admin.py` + `routes/admin_vue.py`.

## WHERE TO LOOK

| File / dir | Purpose |
|---|---|
| `admin.ts` | Entry, mount `#mv-admin-app` |
| `AdminApp.vue` | Shell: sidebar nav, RouterView, NotifyHost |
| `router.ts` | 6 routes: dashboard, access, database, api-keys, plugins, ping. `/` redirects to `/dashboard` |
| `views/DashboardView.vue` (918) | KPIs with ECharts |
| `views/AccessView.vue` (1308) | User CRUD + role preset editor + deployment scoping |
| `views/DatabaseView.vue` (1144) | Export, import, clear, regen, rehash, duplicates |
| `views/ApiKeysView.vue` (639) | API key list, create, revoke |
| `views/PluginsView.vue` | Plugin list, enable, config |
| `views/PingTest.vue` (1146) | SSE progress + SVG bar geometry |
| `components/FileViewerModal.vue` | Thin wrap over shared `ComicViewer` |
| `components/UserAddModal.vue` | Split seam from AccessView: user create form |
| `components/UserPermsEditor.vue` | Split seam from AccessView: role preset editing |
| `components/DeploymentSelector.vue` | Split seam from AccessView: deployment scope pick |
| `components/DuplicatesModal.vue` | Split seam from DatabaseView: duplicate resolution |
| `components/SourceTestBar.vue` | Split seam from PingTest: SVG bar render |
| `composables/useDbTools.ts` | DatabaseView: export, import, clear ops |
| `composables/useRegenThumbnails.ts` | DatabaseView: thumbnail regen |
| `composables/useRehash.ts` | DatabaseView: rehash op |
| `composables/useSourceTestProgress.ts` | PingTest: SSE progress state |
| `stores/useAdminStore.ts` | `fetchJson` / `mutateJson` helpers |

## CONVENTIONS

* Keep `AccessView` permission logic mirrored with backend `normalize_permissions`. Sync both on change.
* Split large views at existing seams. Do not grow single file views further.
* DB ops go through `useDbTools` / `useRegenThumbnails` / `useRehash`. No inline fetch in `DatabaseView`.
* Ping rendering split: `PingTest` owns SSE flow, `SourceTestBar` owns SVG geometry, `useSourceTestProgress` owns state.
* Reuse shared viewer. `FileViewerModal` stays a wrapper, no forked reader logic.
* Router stays flat: 6 routes, `/` → `/dashboard`. Add new admin pages as top level routes.

## ANTI-PATTERNS

* Do not add Tailwind classes. This SPA uses manual CSS vars.
* Do not inline user CRUD, perms editor, or deployment picker back into `AccessView`.
* Do not inline duplicate resolution into `DatabaseView`.
* Do not put SVG math inside `PingTest`. Belongs in `SourceTestBar`.
* Do not duplicate fetch wrappers. `useAdminStore` `fetchJson` / `mutateJson` overlaps `static/vue/src/shared/api.ts`, consolidate there on touch.
* Do not cross link via client router to other SPAs. Use full page load to `admin.html` and back.
