// @ts-nocheck — verbatim port of the legacy IIFE (static/legacy/shared/actions.js).
// Classic script semantics on purpose: no imports, no exports, globals on `window`.
// Delegated data-action dispatcher (CSP: no inline handlers).
/* Delegated DOM actions — the replacement for every inline `on*=` attribute in
 * `templates/**`.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `script-src` in `src/app/csp.py` carries no `'unsafe-inline'`. An inline event-handler
 * attribute (`onclick="…"`) is NOT covered by a `sha256-` hash — hashes cover the bytes
 * of a `<script>` element, while attributes live in `script-src-attr`, where the only
 * working value is `'unsafe-inline'`. Keeping the handlers would therefore have meant
 * keeping the whole policy toothless.
 *
 * So each handler became a declarative attribute:
 *
 *     onclick="CMHeader.toggle(event, 'cmHdrTf')"  →  data-action="cm-toggle" data-target="cmHdrTf"
 *     onclick="ManualTagfetch.setFilter('all')"    →  data-action="mt-set-filter" data-arg="all"
 *     oninput="ManualTagfetch.filterFiles(v)"      →  data-input-action="mt-filter-files"
 *
 * and ONE listener per event type dispatches them. Adding a control means adding an
 * entry to ACTIONS; it never means adding an attribute the CSP would refuse to run.
 *
 * BEHAVIOUR IS THE OLD BEHAVIOUR. Every action calls the same global the inline
 * attribute called (`MediaVaultGallery.toggleDateSort()`, `ManualTagfetch.fetchTags()`,
 * `Shared.toggleTheme()`, …). The single behavioural difference is fault isolation:
 * each call is wrapped, so an action whose owning legacy file is not loaded on this
 * page logs a warning instead of throwing an uncaught ReferenceError that would also
 * abort the rest of the dispatch.
 *
 * CMHeader used to be an inline IIFE in base.html with its own document-level
 * "close every other dropdown" listener, and each toggle called `ev.stopPropagation()`
 * to keep that listener from immediately re-closing what it had just opened. Here both
 * live in one listener: a `cm-toggle` returns before the close-all pass, which is the
 * exact equivalent of stopping propagation.
 */
(function () {
  'use strict';

  /* ── CM header dropdowns (moved out of base.html) ─────────────────────── */

  function cmToggle(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var all = document.querySelectorAll('.cm-hdr-tf');
    for (var i = 0; i < all.length; i++) {
      if (all[i].id !== id) all[i].classList.remove('open');
    }
    el.classList.toggle('open');
  }

  function cmCloseAll() {
    var all = document.querySelectorAll('.cm-hdr-tf');
    for (var i = 0; i < all.length; i++) all[i].classList.remove('open');
  }

  window.CMHeader = {
    toggle: function (ev, id) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      cmToggle(id);
    },
    closeAll: cmCloseAll
  };

  /* ── small helpers ───────────────────────────────────────────────────── */

  /** A global that may not exist on this page (each shell loads a different set). */
  function api(name) {
    try {
      return window[name];
    } catch (e) {
      return undefined;
    }
  }

  function callGlobal(objName, fnName, arg) {
    var obj = api(objName);
    if (!obj || typeof obj[fnName] !== 'function') {
      if (window.MV_LOGGER) window.MV_LOGGER.warn('action: ' + objName + '.' + fnName + ' missing');
      return;
    }
    obj[fnName](arg);
  }

  function callFn(fnName, arg) {
    var fn = api(fnName);
    if (typeof fn !== 'function') {
      if (window.MV_LOGGER) window.MV_LOGGER.warn('action: ' + fnName + ' missing');
      return;
    }
    fn(arg);
  }

  /* ── the action table ────────────────────────────────────────────────── */

  var ACTIONS = {
    /* content-mgmt header dropdowns (base.html) */
    'cm-toggle': function (el) {
      cmToggle(el.getAttribute('data-target'));
    },

    /* legacy gallery toolbar + drawer (base.html, shared/gallery.html) */
    'gallery-toggle-date-sort': function () {
      callGlobal('MediaVaultGallery', 'toggleDateSort');
    },
    'gallery-toggle-fetched-only': function () {
      callGlobal('MediaVaultGallery', 'toggleFetchedOnly');
    },
    'mv-open-category-modal': function () {
      callGlobal('MediaVault', 'openCategoryModal');
    },
    'mv-close-category-modal': function () {
      callGlobal('MediaVault', 'closeCategoryModal');
    },

    /* theme / language buttons (shared/macros.html, every legacy shell) */
    'shared-toggle-theme': function () {
      callGlobal('Shared', 'toggleTheme');
    },
    'shared-toggle-lang': function () {
      callGlobal('Shared', 'toggleLang');
    },

    /* password reveal (shared/macros.html `password_field`).
     * The old attribute called `togglePw(this)`, a function that does not exist in
     * this tree — the button threw a ReferenceError. Implementing the flip here is a
     * repair, not a behaviour change: the control was dead. */
    'toggle-password': function (el) {
      var wrap = el.parentNode;
      var input = wrap && wrap.querySelector ? wrap.querySelector('input') : null;
      if (!input) return;
      var shown = input.getAttribute('type') === 'text';
      input.setAttribute('type', shown ? 'password' : 'text');
      el.setAttribute('aria-label', shown ? 'Show password' : 'Hide password');
    },

    /* tagfetch auto (tagfetch/auto.html) */
    'tf-start-auto-scan': function () {
      callFn('startAutoScan');
    },
    'tf-cancel-auto-scan': function () {
      callFn('cancelAutoScan');
    },
    'tf-save-and-cancel-auto': function () {
      callFn('saveAndCancelAuto');
    },
    'tf-auto-toggle-scroll': function () {
      callGlobal('TagfetchAuto', 'toggleAutoScroll');
    },
    'tf-auto-save-all': function () {
      callFn('saveAllAutoResults');
    },

    /* tagfetch auto-fetch cluster (tagfetch/auto.html, moved to
     * static/legacy/tagfetch/auto/auto-fetch-buttons.js) */
    'af-start-all': function () {
      callFn('_startAutoFetchAll');
    },
    'af-start-gallery': function () {
      callFn('_startAutoFetchGallery');
    },
    'af-start-comics': function () {
      callFn('_startAutoFetchComics');
    },
    'af-start-enrich': function () {
      callFn('_startEnrichMetadata');
    },

    /* tagfetch manual (tagfetch/manual.html) */
    'mt-toggle-date-sort': function () {
      callGlobal('ManualTagfetch', 'toggleDateSort');
    },
    'mt-set-filter': function (el) {
      callGlobal('ManualTagfetch', 'setFilter', el.getAttribute('data-arg'));
    },
    'mt-fetch-all': function () {
      callGlobal('ManualTagfetch', 'fetchAllFiles');
    },
    'mt-open-save-all': function () {
      callGlobal('ManualTagfetch', 'openSaveAllModal');
    },
    'mt-cancel-fetch-all': function () {
      callGlobal('ManualTagfetch', 'cancelFetchAll');
    },
    'mt-fetch-tags': function () {
      callGlobal('ManualTagfetch', 'fetchTags');
    },
    'mt-clear-cache': function () {
      callGlobal('ManualTagfetch', 'clearCurrentCache');
    },
    'mt-close-save-all': function () {
      callGlobal('ManualTagfetch', 'closeSaveAllModal');
    },
    'mt-execute-save-all': function () {
      callGlobal('ManualTagfetch', 'executeSaveAll');
    }
  };

  /* Delegated `input` actions: the file filter box read `this.value` inline. */
  var INPUT_ACTIONS = {
    'mt-filter-files': function (el) {
      callGlobal('ManualTagfetch', 'filterFiles', el.value);
    }
  };

  /* ── dispatch ────────────────────────────────────────────────────────── */

  function run(table, name, el, ev) {
    var fn = table[name];
    if (typeof fn !== 'function') return false;
    try {
      fn(el, ev);
    } catch (e) {
      if (window.MV_LOGGER) window.MV_LOGGER.warn('action "' + name + '" failed: ' + e);
    }
    return true;
  }

  function actionEl(target, attr) {
    var el = target && target.closest ? target.closest('[' + attr + ']') : null;
    return el;
  }

  document.addEventListener('click', function (ev) {
    var el = actionEl(ev.target, 'data-action');
    if (el) {
      var name = el.getAttribute('data-action');
      /* Dropdown toggle first: returning here IS the old stopPropagation(). */
      if (name === 'cm-toggle') {
        run(ACTIONS, name, el, ev);
        return;
      }
      run(ACTIONS, name, el, ev);
    }
    /* Any click that was not a dropdown toggle closes every open CMS dropdown,
     * exactly as the inline block's document listener did. */
    cmCloseAll();
  });

  document.addEventListener('input', function (ev) {
    var el = actionEl(ev.target, 'data-input-action');
    if (!el) return;
    run(INPUT_ACTIONS, el.getAttribute('data-input-action'), el, ev);
  });
})();
