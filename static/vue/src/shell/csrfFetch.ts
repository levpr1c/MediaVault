// @ts-nocheck — verbatim port of the hashed inline block that used to live in
// `templates/shared/csrf.html`. Classic-script semantics on purpose: no imports,
// no exports, it wraps `window.fetch` once on load.
/* CSRF bootstrap — signed double-submit (see src/app/csrf.py).
 *
 * THE ONLY writer-side hook. It used to be a hashed inline <script> in
 * `templates/shared/csrf.html`; it is a bundle module now, because every raw
 * `fetch()` call site that needs it (the shell/legacy modules) ships in the same
 * bundle. `static/vue/src/shared/csrf.ts` (`withCsrf`) is the explicit path used
 * by `shared/api.ts`; both read the same cookie and set the same header, so a
 * page that has this hook and a call that uses `withCsrf` send one token, not two.
 *
 * It does two things and nothing else:
 *   1. mirrors the non-HttpOnly `csrf` cookie into `X-CSRF-Token` on same-origin
 *      mutating `/api/` requests;
 *   2. on a 403 that arrived with NO token, retries once — the 403 itself
 *      installed the cookie (that is how a tab opened before CSRF shipped, or a
 *      session whose cookie expired, recovers without a reload).
 */
;(function () {
  var orig = window.fetch;
  if (!orig) return;
  var MUTATING = { POST: 1, PUT: 1, PATCH: 1, DELETE: 1 };

  function token() {
    try {
      var m = document.cookie.match(/(?:^|;\s*)csrf=([^;]*)/);
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) {
      return '';
    }
  }

  function withToken(init, t) {
    var next = {};
    if (init) for (var k in init) if (Object.prototype.hasOwnProperty.call(init, k)) next[k] = init[k];
    var h = new Headers((init && init.headers) || {});
    h.set('X-CSRF-Token', t);
    next.headers = h;
    return next;
  }

  function isApi(url) {
    return typeof url === 'string' && url.indexOf('/api/') !== -1;
  }

  window.fetch = function (input, init) {
    if (!MUTATING[((init && init.method) || (input && input.method) || 'GET').toUpperCase()]) {
      return orig.call(this, input, init);
    }
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!isApi(url)) return orig.call(this, input, init);

    var sent = token();
    var first = sent ? withToken(init, sent) : init;
    var self = this;

    return orig.call(this, input, first).then(function (resp) {
      if (resp.status !== 403) return resp;
      var now = token();
      // No token, or the same one we already sent: a real 403 from the route.
      if (!now || now === sent) return resp;
      return orig.call(self, input, withToken(init, now));
    });
  };
})();
