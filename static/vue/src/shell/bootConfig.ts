// @ts-nocheck — verbatim port of the legacy IIFE (static/legacy/shared/boot-config.js).
// Classic script semantics on purpose: no imports, no exports, globals on `window`.
// Turns the #mv-boot-config JSON block into window.CONFIG.
/* Body boot config — the replacement for `var CONFIG = {…}` inline in base.html.
 *
 * WHY: every value below is per-RENDER server data (media_dir, page, subview, theme,
 * cache buster, isAdmin). A block whose bytes change with the request can never be
 * hashed for the CSP, and `script-src` has no 'unsafe-inline' — so the object is
 * emitted as a NON-EXECUTABLE data block
 *
 *     <script type="application/json" id="mv-boot-config">{"mediaDir": …}</script>
 *
 * (a JSON script block is never "prepared" as a script by the HTML parser, so CSP does
 * not apply to it) and this file turns it into the global every legacy module expects.
 *
 * The global NAME and SHAPE are the contract: `static/legacy/**` used to read
 * `window.CONFIG.mediaDir` (init.js, manual-v2.js), `CONFIG.subview` (gallery.js),
 * `CONFIG.cacheBuster` (utils.js, mediavault/api.js) and `CONFIG.page` (init.js).
 * EVERY one of those files is deleted, and so were the last two SPA readers
 * (2026-11-15: `Lightbox.vue` now reads `isAdmin` off `data-role`, `useMediaUrl.ts`
 * dropped `&cb=`). NOBODY reads this global today — see the ⚠ in `shell/index.ts`.
 */
(function () {
  'use strict';

  var el = document.getElementById('mv-boot-config');
  var cfg = {
    mediaDir: '',
    mediaDirExists: false,
    mediaDirEmpty: false,
    page: '',
    subview: 'manual',
    theme: 'dark',
    cacheBuster: 0,
    isAdmin: false
  };

  if (el) {
    try {
      var data = JSON.parse(el.textContent || '{}');
      if (data && typeof data === 'object') {
        for (var key in cfg) {
          if (Object.prototype.hasOwnProperty.call(data, key)) cfg[key] = data[key];
        }
      }
    } catch (e) {
      if (window.MV_LOGGER) window.MV_LOGGER.warn('boot-config: unparsable mv-boot-config');
    }
  }

  window.CONFIG = cfg;
})();
