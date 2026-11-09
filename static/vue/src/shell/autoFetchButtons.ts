// @ts-nocheck — verbatim port of the legacy IIFE (static/legacy/tagfetch/auto/auto-fetch-buttons.js).
// Classic script semantics on purpose: no imports, no exports, globals on `window`.
// Auto Fetch cluster globals.
/* Tagfetch auto — "Auto Fetch" cluster.
 *
 * MOVED VERBATIM out of the inline <script> at the bottom of
 * `templates/tagfetch/auto.html`. It has to be a file: `script-src` in
 * `src/app/csp.py` has no 'unsafe-inline', and this block is server-independent
 * (no Jinja interpolation), so hashing it would work but a 70-line inline block
 * in every response is the worse trade — see the module docstring of
 * `src/app/csp.py`.
 *
 * Contract unchanged: these functions are globals, and the four buttons in the
 * template reach them through `data-action="af-start-*"` (dispatched by
 * `static/legacy/shared/actions.js`).
 *
 * NOTE: the CSRF token is not this file's job — `static/legacy/shared/csrf-fetch.js`
 * wraps `window.fetch` globally and adds `X-CSRF-Token` to these POSTs.
 */
var _afPollTimer = null;

function _afShowProgress() {
  var el = document.getElementById('afProgress');
  if (el) el.style.display = '';
  var wrap = document.getElementById('afProgressBarWrap');
  if (wrap) wrap.style.display = '';
}

function _afHideProgress() {
  var el = document.getElementById('afProgress');
  if (el) el.style.display = 'none';
  var wrap = document.getElementById('afProgressBarWrap');
  if (wrap) wrap.style.display = 'none';
}

function _afStopPoll() {
  if (_afPollTimer) { clearInterval(_afPollTimer); _afPollTimer = null; }
}

function _afPoll() {
  _afStopPoll();
  _afShowProgress();
  _afPollTimer = setInterval(function() {
    fetch('/api/admin/scan-progress').then(function(r) { return r.json() }).then(function(d) {
      var bar = document.getElementById('afProgressBar');
      var txt = document.getElementById('afProgress');
      if (!bar || !txt) return;
      if (d.status === 'scanning') {
        var pct = d.total_folders > 0 ? Math.round(d.folders_done / d.total_folders * 100) : 50;
        bar.style.width = Math.min(pct, 100) + '%';
        txt.textContent = (d.current_folder || 'Running\u2026') + ' (' + Math.min(pct, 100) + '%)';
      } else if (d.status === 'done') {
        bar.style.width = '100%';
        txt.textContent = 'Done!';
        _afStopPoll();
        setTimeout(_afHideProgress, 3000);
      } else if (d.status === 'error') {
        txt.textContent = 'Error: ' + (d.error || '');
        _afStopPoll();
        setTimeout(_afHideProgress, 5000);
      } else if (d.status === 'idle') {
        _afHideProgress();
        _afStopPoll();
      }
    }).catch(function() { _afStopPoll(); _afHideProgress(); });
  }, 2000);
}

function _startAutoFetchAll() {
  fetch('/api/auto-fetch-all', { method: 'POST' }).then(function(r) { return r.json() }).then(function(d) {
    if (d.skipped === 'scan_in_progress') { return alert('Scan already in progress'); }
    _afPoll();
  }).catch(function(e) { alert(e.message) });
}

function _startAutoFetchGallery() {
  fetch('/api/auto-fetch-gallery', { method: 'POST' }).then(function(r) { return r.json() }).then(function(d) {
    if (d.skipped === 'scan_in_progress') { return alert('Scan already in progress'); }
    _afPoll();
  }).catch(function(e) { alert(e.message) });
}

function _startAutoFetchComics() {
  fetch('/api/comics/auto-fetch', { method: 'POST' }).then(function(r) { return r.json() }).then(function(d) {
    if (d.skipped === 'scan_in_progress') { return alert('Scan already in progress'); }
    _afPoll();
  }).catch(function(e) { alert(e.message) });
}

function _startEnrichMetadata() {
  fetch('/api/comics/enrich-metadata', { method: 'POST' }).then(function(r) { return r.json() }).then(function(d) {
    if (d.skipped === 'scan_in_progress') { return alert('Scan already in progress'); }
    _afPoll();
  }).catch(function(e) { alert(e.message) });
}

// Classic-script globals: every `function` above used to be a property of
// `window` because the file was a <script>. A module keeps them local, so they
// are republished here — the four `af-start-*` buttons reach them by name
// through the delegated dispatcher in actions.ts.
window._afShowProgress = _afShowProgress;
window._afHideProgress = _afHideProgress;
window._afStopPoll = _afStopPoll;
window._afPoll = _afPoll;
window._startAutoFetchAll = _startAutoFetchAll;
window._startAutoFetchGallery = _startAutoFetchGallery;
window._startAutoFetchComics = _startAutoFetchComics;
window._startEnrichMetadata = _startEnrichMetadata;
