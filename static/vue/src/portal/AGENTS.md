# portal SPA (`static/vue/src/portal/`)

**`git ls-files` based: 12 tracked files / 3938 LOC / 4 `.ts` + 7 `.vue` + 1 `.css`, 0 subdirs.** Serves THREE pages (home / login / setup) from ONE bundle. Own build `vite.portal.config.ts` -> `dist/portal/assets/portal.{js,css}`, served by `templates/{home,login,setup}.html`. **No vue-router, no Pinia.** Entry `portal.ts:4` sniffs `#mv-home ?? #mv-setup ?? #mv-login`; `mount.ts:14-22` mounts exactly one of three components, synchronously. `routes.ts` is a static `href` table for cross-SPA FULL PAGE LOADS, not a router. Store is plain `reactive()` (`store.ts:27`). **No Tailwind.** Design authority is `desing-v2.md` at the repo root.

```
portal/
├── style.css     2431   58% of the folder. ALL tokens live here, none in the SFCs
├── SetupApp.vue   747   3-step first-run wizard; one 880px card
├── HomeApp.vue    329   2x2 app-tile grid, parallax, quick-access panel
├── LoginApp.vue   198   glass card + 2FA second step
├── PortalToolbar.vue 95 + AccountDropdown.vue 77  theme/lang; logout, outside-click close
├── routes.ts      102   SECTIONS: id, i18n key, href, icon, perm
├── store.ts        53   role / permissions / mediaDirEmpty
├── PortalBackground.vue 17  pure CSS mesh (login/setup), no three.js
├── WarningBanner.vue   30  store.mediaDirEmpty -> role="alert"
└── mount.ts 22 + portal.ts 5   pick component by sniffed mount id
```

## ONE BUNDLE, TWO TOKEN DIALECTS - THE DIVERGENCE TABLE

Portal is the LIVE design direction; settings is the DEAD one (`desing-v2.md:3-7`). Portal's token dialect is NOT portable. Measured in the five builds' own `:root`:
| Token | portal (`portal/style.css`) | mediavault / admin / settings | content-mgmt |
|---|---|---|---|
| accent | `--accent: #6366f1` `:28`, light `#4f46e5` `:72` | `#64b5f6` | `#f59e0b` |
| text pair | `--fg: #e7e7f5` `:30` + `--fg-dim: #9d9db8` `:31` | `--text` (4 hits) + `--text2` (2 hits) | same as left |
| bg | `linear-gradient(160deg,#0b0b18 0%,#101029 100%)` `:37` | `#121212` | `#121212` |
| radius | `--radius: 20px` `:51` + `--radius-sm: 12px` `:52` | `8px` | `8px` |
| decor | `--g1..--g6` `:38-43`, `--conic` `:44`, `--grain-op` `:47` | absent | absent |

Counts confirm the split is total: portal has 2 `--fg:` and 0 `--text`; the other four have 0 `--fg` and 4 `--text*`. Portal also owns `--glass-bg` `--glass-border` `--input-bg` `--input-border` `--shadow` `--danger` `--success`, and `--shadow` here is a literal box-shadow while in mediavault it is a COLOUR (`desing-v2.md:71`).

**Inside portal there are two more dialects on top of the global one.** Home uses the scoped `.v2c` M3 block `:1002-1045` (indigo `--v2c-primary #6366f1`, surfaces `#1a1c26 / #1e2030 / #262836`). Login and setup use `.m3p-scope` `:1715+`, which is AMBER (`--m3p-accent: #f59e0b`). The selector that chooses between them is `class="m3p-scope"` on the mount div, and it lives in the BACKEND TEMPLATE, not in any `.vue`: `templates/login.html:27` and `templates/setup.html:27` carry it, `templates/home.html:27` is a bare `<div id="mv-home">`. Editing that class repaints the page.

## WHERE TO LOOK

| Task | Location |
|---|---|
| Global tokens (dark) | `style.css:26-61`, under a `Do not remove.` comment (`:25`) |
| Light theme | `style.css:70-99`, declared after `:root` at equal specificity so source order wins |
| Home M3 tokens | `style.css:1002-1045` (`.v2c`), layout `:1048`, fixed decor `:1058` |
| Login/setup tokens | `style.css:1715+` (`.m3p-scope`); only glass card may use `backdrop-filter` (`:1745-1747`) |
| Perf token overrides | `style.css:2084-2087` (`--perf-blur-card`, `--perf-blur-blur`) |
| Theme wave | `shared/fx/themeWave` sets `--x`/`--y`; portal claims them via `:root[style*="--x:"]` `:2044` so its `::view-transition-*` rules can never collide with another build's. Cross-document opt-in `@view-transition { navigation: auto; }` `:1851` gives login -> home a transition |
| Effects tiers | backend `effects_level` 0..3 (`src/app/services/settings_ops.py:57`, applied `:78`) rendered as `html[data-effects-level]`; CSS honours 0/1/2 at `:2175` `:2195` `:2213`, legacy `data-no-effects` at `:174` `:178`. Level 3 = full. e2e pins cookie `mv-effects-level=1` |
| Nav + gating | `routes.ts:41-88` `SECTIONS`; `routeVisible` `:90`, `visibleRoutes` `:96`, `sectionVisible` `:100` |
| Theme persistence | `PortalToolbar.vue:24` localStorage key `mv-theme`, DOM self-heal `:47-49`, fire-and-forget POST `:60-66` |

## THE HOME FREEZE - BYTE-GUARDED REGION

`style.css:987` `/*! HOME-FREEZE-START */` to `:1702` `/*! HOME-FREEZE-END */`. `tests/e2e/home-freeze.spec.ts:126` slices that region out of both `tests/e2e/__fixtures__/home-freeze/portal.baseline.css` and the built `dist/portal/assets/portal.css` and asserts byte equality at `:149`. The same suite also takes `maxDiffPixels: 0` screenshots of `/` at 4 combos. Everything new goes AFTER `:1702`, which is why the perf `:root` sits at `:2084` and says so at `:2081`.

## CONVENTIONS

- New portal token: define it after `HOME-FREEZE-END`. Copy VALUES across builds, never NAMES (`desing-v2.md:93` calls `--fg`/`--fg-dim` a duplicate of `--text`'s role and refuses to port it).
- Backend templates own the mount div and its scope class. A `templates/*.html` edit is a portal style edit.
- Every animation needs BOTH a `prefers-reduced-motion` gate and an `effects-level` gate. No `prefers-color-scheme` anywhere (only test assertions mention it).
- `backdrop-filter` on the login card only, never on every tile (`desing-v2.md:314`).
- Icons `@phosphor-icons/vue`, `weight="duotone"` only, sizes 14 / 16 / 18 / 20 / 24 / 28.
- `999px` / `9999px` pills are count badges and chips, not controls.
- i18n keys live under the `portal.*` namespace (`routes.ts:3`); token names are never localized.

## ANTI-PATTERNS - THIS PROJECT

- Do not assume a token name is portable. `--fg` is portal-only; `--text2` is NOT defined in portal's `:root`, so `style.css:649` `.portal-hint { color: var(--text2) }` resolves to `inherit`, not `transparent`. That bug is invisible, which is why it survived (`desing-v2.md:295`).
- Do not edit inside `HOME-FREEZE`. Intentional redesign -> regenerate `__fixtures__/home-freeze/portal.baseline.css`, per the failure message at `home-freeze.spec.ts:153`. **MEASURED 2026-10-15: that regeneration path is currently DEAD, and the guard is red for reasons that predate any banner work.** Vite 8.2.2 minifies CSS with lightningcss, which drops `/*!` comments, so a fresh `dist/portal/assets/portal.css` contains ZERO `HOME-FREEZE` markers while the committed fixture (both copies, byte-identical) still carries them. The suite therefore fails inside `sliceOf` at `home-freeze.spec.ts:140` — `marker /*! HOME-FREEZE-START */ missing` — BEFORE any byte comparison. Reproduced by running it against a fresh portal build. Copying the built CSS over the fixture does NOT fix this; it only destroys the last surviving snapshot. Two candidate fixes, neither taken: `build.cssMinify: false` in `vite.portal.config.ts` (markers survive, portal ships unminified CSS) or re-pointing the guard at the SOURCE `style.css` region instead of the build output.
- The storage warning banner (`style.css:1238-1352`, `.v2c-banner` / `-dot` / `-text`) sits INSIDE the frozen region and was restyled into the T18 card language on 2026-10-15: local `--v2c-bn-*` tokens, radii 12 (panel) / 6 (chip), a prism-gradient edge masked with `mask-composite: exclude` (recipe copied from `.m3p-login-card::before`), amber pair plus its own `[data-theme='light']` override. Home carries NO `.m3p-scope` (`templates/login.html:27` / `setup.html:27` only), so those values are declared on `.v2c-banner` itself and are never inherited from the m3p section. Verified in a real browser (Playwright **Firefox** — chromium is not installed in this environment — against the built `portal.css` and an exact copy of the home DOM subset): 1440x900 dark + light, 390 and 320 widths, and `effects-level=0`. `documentElement.scrollWidth - innerWidth === 0` in every case; the banner reports `scrollWidth - clientWidth === 1`, which is the decorative `::after` sitting 1px outside the padding box on top of the 1px border, not clipped content.
- The three banner class names are load-bearing API: `WarningBanner.test.ts` finds `.v2c-banner` / `.v2c-banner-text` / `.v2c-banner-dot` by name and asserts `role="alert"`. `WarningBanner.vue` itself was NOT touched by the 2026-10-15 restyle — it is CSS-only.
- Do not put a viewport-bound gradient on a scrolling grid. The gradient `--bg` is correct for a page and was explicitly REJECTED as a gallery base: on a thousand-item scroll it shows a visible seam and repaints the whole viewport per page (`desing-v2.md:67`). Conversely, do not "flatten" home's `.portal-bg`.
- Do not add `transform`, `filter`, `backdrop-filter` or `will-change: transform` to `.v2c` (`style.css:1048`). It is `position: relative` only, which is why `.v2c-bg`'s `position: fixed; z-index: -1` (`:1058`) works today; any of those four properties turns `fixed` into `absolute` and the decor scrolls away. There are 8 `position: fixed` decor layers (`:120` `:163` `:870` `:905` `:1058` `:1107` `:1142` `:1236`).
- Do not import `shared/perms` here expecting the same answer. `store.ts:33-37` `hasPerm(perm)` reads ONLY `store.permissions[perm] === true` with no `ROLE_PRESETS` fallback, while `shared/perms.ts:84-94` falls back to the role preset. A moderator with no explicit record is visible in shared and hidden in portal. Portal does not import `shared/perms` at all; `routes.ts:19` uses its own.
- Do not unify theme persistence with `shared/AppHeader.vue` silently: `AppHeader` POSTs `/api/theme` with no localStorage, `PortalToolbar` keeps `mv-theme` and self-heals the DOM.
- Do not add a router, a Pinia store, Tailwind, `window.innerWidth`, or an npm dependency without explicit approval.
## COMMANDS

```bash
cd static/vue && npx vite build --config vite.portal.config.ts   # portal only -> ../dist/portal/assets/portal.{js,css}
cd static/vue && npm run build                                    # vue-tsc gates all six, then all six builds
cd static/vue && npx playwright test --config tests/e2e/playwright.config.ts home-freeze
cd static/vue && npm run test -- portal HomeApp WarningBanner      # vitest, no server needed
uv run python src/run.py                                          # :5050; e2e self-skips without it
```

## NOTES

- **Worktree warning.** `portal/style.css` carries an UNCOMMITTED diff (11 insertions, 19 deletions) that swaps hand-written `@font-face` rules for `@import '@ibm/plex-sans/css/ibm-plex-sans-all.min.css'` + three `@fontsource/unbounded` weights at `:8-11`. `mediavault/style.css` has the same class of diff. Both bend the no-new-dependency rule; flagged, not normalised. Worse, the portal diff DELETES the three `Unbounded-*.woff2` `@font-face` lines that sit just inside `HOME-FREEZE-START`, so the byte-guard at `home-freeze.spec.ts:126` will FAIL on the next portal build until the fixture is regenerated.
- `desing-v2.md` (repo root, 355 lines) is TRACKED and clean, not deleted. Section 14 is a binding DO / DON'T list for agents; section 12 lists unconfirmed claims and known defects, including that NO breakpoint has been confirmed by a real render. All line numbers above are WORKTREE numbers: `style.css` is 2263 lines here, 2271 at HEAD where `:root` starts at `:32`.
- 4 vitest files touch portal: `src/__tests__/{portal,HomeApp,WarningBanner}.test.ts` and `src/__tests__/security/unauthorized.test.ts`. `PortalBackground.vue` renders only when `<html>` carries `data-three-bg="1"` (backend `three_bg` flag); `data-no-effects` kills it from CSS with no JS.
