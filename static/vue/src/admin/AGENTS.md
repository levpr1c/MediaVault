# Admin SPA (`static/vue/src/admin/`)

**31 code files / 8592 LOC** (30 `.ts`/`.vue` = 7766 LOC, plus `admin/style.css` 826). `git ls-files` equals `find` now that the tree is committed; until 2026-10-16 `composables/useDownloadMatrix.ts` (84 lines) was untracked and excluded from this count. Layout: 6 views, 7 components, 12 composables (3 of them under `composables/fx/`), 1 store, 1 util, 3 root `.ts`/`.vue`, 1 stylesheet. Own build (`vite.admin.config.ts` -> `dist/admin/assets/admin.{js,css}`), served by `templates/admin.html`. Entry `admin.ts` (14 lines): `createApp(AdminApp)` -> `createPinia()` -> shared `i18n` -> router -> `MotionPlugin` -> `mount('#mv-admin-app')` (`:14`). Shell `AdminApp.vue` (386): sidebar nav + `BrandWordmark` + `<RouterView/>` + `<NotifyHost/>`. Store `useAdminStore` (`defineStore('admin')`). Backend pair: `routes/admin.py` + `routes/admin_vue.py`.

## TOKENS: `admin/style.css`, and only that file

**No Tailwind, no `tailwind.config.*`, no `@theme`, no `postcss.config.*` in this build.** The token layer is hand-rolled and lives in `src/admin/style.css`: `:root` at `:23-48` = **24 vars**, of which `--accent:#64b5f6` (`:30`), `--radius:8px` (`:46`), `--font:'IBM Plex Sans',sans-serif` (`:47`); the colour-only `[data-theme="light"]` override starts at `:54`. The `Do not remove.` comment above `:root` is TECHNICAL, not decoration: views self-reference their own token as `var(--x, fallback)`, so a missing `--x` becomes a CYCLIC `var()` -> guaranteed-invalid -> the whole declaration is dropped (transparent bg, 0px border). Dark is the base `:root`; light is opt-in and declared AFTER it, same specificity, so source order decides. Never `prefers-color-scheme` here.

Admin is NOT portable with the other builds: `--accent #64b5f6` matches mediavault and settings but NOT portal (`#6366f1`) or content-mgmt (`f59e0b`); admin uses `--text`/`--text2` like the others, while portal uses `--fg`/`--fg-dim`. Do not assume a token name resolves in this stylesheet because it resolves in another.

## ROUTER: 6 routes + 1 redirect

`router.ts` is a FACTORY: `createAdminRouter(history = createWebHistory('/admin/'))` (`:8`) so tests inject `createMemoryHistory()`; `export default` is the instantiated router. All components lazy `() => import(...)`. No route in ANY app has a `meta` field (including guards).

| Path | name | View | LOC |
|---|---|---|---|
| `/` | - | redirect -> `/dashboard` (`:14`) | - |
| `/dashboard` | `dashboard` | `DashboardView.vue` | 920 |
| `/access` | `access` | `AccessView.vue` | 916 |
| `/database` | `database` | `DatabaseView.vue` | 563 |
| `/api-keys` | `api-keys` | `ApiKeysView.vue` | 639 |
| `/plugins` | `plugins` | `PluginsView.vue` | 394 |
| `/ping` | `ping-test` | `PingTest.vue` | 917 |

## WHERE TO LOOK

| Task | Location |
|---|---|
| Dashboard KPIs (ECharts) | `DashboardView.vue` + `useECharts.ts`, `fx/countUp.ts` |
| Users / roles / deployments | `AccessView.vue` -> `useUserPerms.ts`, `useRolePresets.ts`, `UserAddModal.vue` 69, `DeploymentSelector.vue` 147 |
| DB export/import/clear/regen/rehash | `DatabaseView.vue` -> `useDbTools.ts`, `useRegenThumbnails.ts`, `useRehash.ts`, `useDownloadMatrix.ts`, `DuplicatesModal.vue` 173 |
| Ping / source testing | `PingTest.vue` -> `usePingTest.ts` 429, `useSourceTestProgress.ts`, `useSSE.ts` 105, `SourceTestBar.vue` 214 (owns the SVG geometry) |
| Preview | `FileViewerModal.vue` 260 - thin wrapper over `shared/viewer/ComicViewer.vue` |
| Vault cards | `VaultCard.vue` 201, `VaultBadge.vue` 115 |
| Shared fetch | `useAdminStore.ts:3` imports `requestJson as fetchJson` + `mutateJson` from `src/shared/api.ts`; `VaultBadge.vue:11` imports `requestJson` directly |

`utils/hasPerm.ts` re-exports `@/shared/perms` (canonical). FX: `composables/fx/{countUp,ripple,tilt}.ts` (150/71/207). `fx/ripple.ts` is a near-copy of the one in `content-mgmt/` - the files DIFFER, do not assume sync. Every component is a deliberate split seam out of a monolith view.

## CONVENTIONS

- `AccessView` permission logic mirrors backend `normalize_permissions` (`routes/admin.py:38`). Change both in the same commit.
- DB ops go through `useDbTools` / `useRegenThumbnails` / `useRehash` / `useDownloadMatrix`. No inline fetch in `DatabaseView`.
- Ping split is three-way: `PingTest` owns the SSE flow, `SourceTestBar` owns SVG geometry, `useSourceTestProgress` owns progress state.
- `FileViewerModal` stays a wrapper. Never fork reader logic out of `shared/viewer/ComicViewer.vue`.
- Router stays flat: new pages are top-level entries in `createAdminRouter`. Cross-SPA navigation is a FULL PAGE LOAD, never a client-router link.

## ANTI-PATTERNS

- No Tailwind classes and no utility CSS in this build. Use only the `:root` tokens in `src/admin/style.css`; never import another SPA's stylesheet for a token value.
- Do not re-inline user CRUD, the perms editor or the deployment picker into `AccessView`, or duplicate resolution into `DatabaseView`. Do not put SVG math in `PingTest`.
- Do NOT add a new `fetchJson`/`mutateJson` wrapper: `useAdminStore` already re-exports `src/shared/api.ts`; the old "consolidate on touch" note is done.
- Do not add `meta:` to routes - nothing in any app uses it.
- Do not use `static/vue/admin.html` as a dev target. It is the ONE stale mount id in the tree: `admin.html:9` is `id="admin-app"` while `admin.ts:14` mounts `#mv-admin-app`, so the page cannot boot. `mediavault.html`, `content-mgmt.html`, `settings.html` and `portal.html` were all verified to MATCH their entries - do not "fix" those.
- Do not add an npm dependency without explicit user approval.