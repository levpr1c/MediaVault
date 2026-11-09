/**
 * Shell bundle — every legacy vanilla-JS module the authenticated HTML shells
 * (`templates/base.html` and the pages that extend it) used to load as twelve
 * separate `<script src="/static/legacy/…">` tags.
 *
 * Import order is the old `<script>` order, and it IS the contract: `init.ts`
 * dispatches by `CONFIG.page` and must run last; `bootConfig.ts` must precede
 * anything that reads `window.CONFIG`; `logger.ts` must precede `bootConfig.ts`
 * (it warns through `MV_LOGGER` when the JSON block is unparsable).
 *
 * `boot.ts` is deliberately NOT imported here. It is a separate classic entry
 * (`/static/dist/shell/boot.js`, built by `BUILD_STEP=shell`) because it has to
 * run in `<head>` before the first paint; a module executes after parsing. See
 * `static/vue/vite.config.ts:shellBootConfig` and
 * `static_cache.py:UNAUTHENTICATED_STATIC_FILES`.
 *
 * These modules are classic scripts with no imports/exports of their own — they
 * publish on `window`, exactly as they did from a `<script>` tag — so importing
 * them here is the whole port. `manualV2.ts` and `utils.ts` carry `@ts-nocheck`:
 * they are verbatim copies, not typed rewrites.
 */
import './logger'
import './bootConfig'
import './actions'
import './utils'
import './tagfetchApi'
import './tagfetch'
import './mvApi'
import './galleryTags'
import './auto'
import './autoFetchButtons'
import './manualV2'
import './init'
