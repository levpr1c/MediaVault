// @ts-nocheck — verbatim port of the legacy IIFE (static/legacy/shared/logger.js).
// Classic script semantics on purpose: no imports, no exports, globals on `window`.
// MV_LOGGER console facade.
// MediaVault Logger — structured console logging with levels
// Usage: MV_LOGGER.info('msg'), MV_LOGGER.debug('msg'), etc.
// Level set via: MV_LOGGER.setLevel('debug')
var MV_LOGGER = window.MV_LOGGER || {};

(function() {
  var LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
  var _level = 'info';

  MV_LOGGER.setLevel = function(level) {
    if (LEVELS[level] !== undefined) {
      _level = level;
    }
  };

  MV_LOGGER.getLevel = function() { return _level; };

  MV_LOGGER.debug = function(msg) {
    if (LEVELS[_level] <= 0) console.debug('[MV]', msg);
  };

  MV_LOGGER.info = function(msg) {
    if (LEVELS[_level] <= 1) console.info('%c[MV]', 'color:#6366f1;font-weight:bold', msg);
  };

  MV_LOGGER.warn = function(msg) {
    if (LEVELS[_level] <= 2) console.warn('[MV]', msg);
  };

  MV_LOGGER.error = function(msg) {
    if (LEVELS[_level] <= 3) console.error('[MV]', msg);
  };

  // Init level from window config or localStorage
  var initLevel = window.__MV_LOG_LEVEL || localStorage.getItem('mv_log_level') || 'info';
  MV_LOGGER.setLevel(initLevel);
})();

// A classic script's top-level `var MV_LOGGER` WAS `window.MV_LOGGER`; a module's
// is not. Publish it explicitly so boot-config.ts and actions.ts keep warning
// through the same facade.
window.MV_LOGGER = MV_LOGGER;
