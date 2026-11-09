/**
 * Pre-paint entry → `/static/dist/shell/boot.js`, loaded as a CLASSIC script in
 * `<head>` by every HTML shell (base, login, setup, home, admin, settings,
 * content-mgmt, mediavault).
 *
 * It holds the two things that cannot wait for a module:
 *
 *   • `boot.ts` — theme / effects-level / log-level / hidden-tab tracking. A
 *     module executes after parsing, which is late enough to flash the previous
 *     effects level; a classic blocking script in `<head>` is not.
 *   • `csrfFetch.ts` — the signed double-submit hook that wraps `window.fetch`.
 *     It has to exist before the first mutating request of any shell, and four
 *     of those shells (admin / settings / content-mgmt / mediavault) issue raw
 *     `fetch()` POSTs, not `shared/api.ts`.
 *
 * This build must stay `format: 'iife'` + `inlineDynamicImports` (single file,
 * no `import()`), which is what the lightbox entry already uses.
 */
import './boot'
import './csrfFetch'
