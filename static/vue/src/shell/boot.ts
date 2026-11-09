// @ts-nocheck — verbatim port of the legacy IIFE (static/legacy/shared/boot.js).
// Classic script semantics on purpose: no imports, no exports, globals on `window`.
// Pre-paint head boot (theme/effects/log level) — separate classic entry.
/* Head boot — runs BEFORE any stylesheet-visible paint decision and before logger.js.
 *
 * Replaces three inline <script> blocks that used to sit in the shells
 * (base.html / home.html / login.html / setup.html). They could not stay inline: the
 * CSP (`src/app/csp.py`) has no 'unsafe-inline' on script-src, and an external classic
 * script in <head> blocks parsing exactly like the inline block did, so the theme /
 * effects flash the block existed to prevent is still prevented.
 *
 * Three jobs, all of them "read one server- or cookie-rendered value and put it on
 * <html>" because CSS keys off those attributes:
 *
 *   1. `data-log-level`   → window.__MV_LOG_LEVEL, consumed by shared/logger.js
 *                           (which loads AFTER this file, in <head>).
 *   2. `mv-effects-level` cookie → data-effects-level / data-three-bg / data-no-effects.
 *                           The cookie is the live value: Settings writes it so the
 *                           next page load does not flash the previous level.
 *                           `data-three-bg` is only rewritten when the shell declared
 *                           it at all (home.html does not), so per-shell output stays
 *                           identical to the old inline block.
 *   3. `data-track-visibility` → the page-hidden class toggle. Only the portal shells
 *                           (home / login / setup) opted into this; base.html pages
 *                           never had it, and adding it there would change CSS-matching
 *                           for every legacy page.
 *
 * Everything is defensive: a cookie parse error must never stop the rest of the head.
 */
(function () {
  'use strict';

  var d = document.documentElement;
  if (!d) return;

  /* 1. log level --------------------------------------------------------- */
  var level = d.getAttribute('data-log-level');
  if (level) window.__MV_LOG_LEVEL = level;

  /* 2. effects level from the cookie ------------------------------------- */
  try {
    var m = document.cookie.match(/(?:^|; )mv-effects-level=([0-3])/);
    if (m) {
      var l = +m[1];
      d.setAttribute('data-effects-level', String(l));
      if (d.hasAttribute('data-three-bg')) {
        d.setAttribute('data-three-bg', l >= 3 ? '1' : '0');
      }
      if (l <= 1) d.setAttribute('data-no-effects', '');
      else d.removeAttribute('data-no-effects');
    }
  } catch (e) {
    /* private mode / blocked cookies: keep the server-rendered values */
  }

  /* 3. pause CSS when the tab is hidden (portal shells only) -------------- */
  if (d.hasAttribute('data-track-visibility')) {
    document.addEventListener('visibilitychange', function () {
      d.classList.toggle('page-hidden', document.hidden);
    });
  }
})();
