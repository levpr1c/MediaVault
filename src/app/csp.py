"""Content-Security-Policy — THE single owner of the policy text.

One module, one exported string: ``CSP_POLICY``. The security-headers middleware in
``src/app/__init__.py`` puts it verbatim into ``Content-Security-Policy`` on every
response (HTML pages, ``/api/`` JSON, static files, redirects, error responses), so a
page cannot opt out and a new route cannot forget it.

Why the policy looks like this
==============================

``script-src`` carries no ``'unsafe-inline'`` and no ``'unsafe-eval'``. That is the
whole point of the exercise: with ``'unsafe-inline'`` a single injected ``<script>`` or
``onclick=`` is enough to run attacker code with the session's cookies, and the
protection the rest of the policy buys is mostly theoretical.

Two consequences are load-bearing and were paid for in this pass:

1. **Inline event-handler attributes cannot be hashed.** A ``sha256-`` source covers
   the bytes of a ``<script>`` *element*; ``onclick="…"`` is an event-handler content
   attribute and is governed by ``script-src-attr``, where the only value that ever
   works is ``'unsafe-inline'`` (or ``'unsafe-hashes'``, which re-opens the same door
   for every attribute). So every ``on*="…"`` in ``templates/**`` was replaced with a
   ``data-action="…"`` attribute plus ONE delegated listener,
   ``static/vue/src/shell/actions.ts`` (it was `static/legacy/shared/actions.js`
   until pass 2 moved the whole legacy inventory into the bundle).
2. **Constant inline ``<script>`` blocks are hashed, not trusted.** ``_hash_for()``
   below computes the source expression for a block's exact bytes, and
   ``INLINE_SCRIPT_HASHES`` is the literal list of the hashes the policy carries.
   ``tests/test_csp_policy.py`` re-reads the templates and recomputes every hash, so a
   one-byte edit in a template fails the suite instead of silently breaking the header
   in production (a broken hash is not a loud failure — the browser just refuses to
   run the block and the page degrades at runtime).

   **No block is hashed today, and the machinery is kept on purpose.** The last
   one — the CSRF `fetch` hook in ``templates/shared/csrf.html`` — moved into the
   bundle (`static/vue/src/shell/csrfFetch.ts`, built with the pre-paint entry to
   ``/static/dist/shell/boot.js``) once that file became anonymous-readable
   (``app/static_cache.py:UNAUTHENTICATED_STATIC_FILES``). Every other constant
   block that used to live in the shells (effects-level boot, log level,
   ``CONFIG``, ``CMHeader``, the tagfetch auto-fetch helpers) had already moved to
   a script file; those are TypeScript under ``static/vue/src/shell/`` now and are
   built into ``dist/``, so there is nothing left inline to hash. ``_hash_for`` and
   ``INLINE_SCRIPT_HASHES`` stay because a future inline block still has exactly
   one correct home, and ``tests/test_csp_policy.py`` still enforces both
   directions of the correspondence.

The relaxations below are deliberate and each has a reason, not a habit:

* ``style-src 'self' 'unsafe-inline'`` — all six Vite builds ship external CSS, but the
  legacy templates declare ``style="…"`` attributes and several pages carry a ``<style>``
  block for their own layout. CSS injection is a much smaller prize than script
  execution (exfiltration via ``background-image`` is already bounded by ``img-src``).
* ``img-src 'self' https: data: blob:`` — tile previews point at remote CDNs. The CDN
  proxy (``static/vue/src/shared/cdnProxy.ts``) only rewrites ``cdn.donmai.us`` and
  ``danbooru.donmai.us``; every other host is passed through untouched, so ``'self'``
  alone would blank those previews. ``data:`` covers the inline SVG background images
  in ``portal/style.css`` and ``content-mgmt/style.css``. ``blob:`` covers the upload
  dialog's local preview: ``UploadModal.vue`` mints a ``URL.createObjectURL(file)``
  before the bytes land in the library, and without ``blob:`` the preview is blank
  with no visible error (the browser just refuses the object URL).
* ``media-src 'self' https: blob:`` — the same argument for the hover video previews,
  which play remote media directly, plus the upload dialog's local video preview.
* ``connect-src 'self'`` — every ``fetch``, every ``EventSource`` (``/api/scan-progress``,
  ``/api/admin-vue/source-test``, the DB regen stream) and every download POST is
  same-origin. The one ``createObjectURL`` caller is the upload dialog's local media
  preview — consumed by ``img``/``video`` (``blob:`` in the two directives above), not
  fetched — and no build spawns a ``Worker``, so ``connect-src`` stays same-origin.
* ``font-src 'self' data:`` — the faces themselves come from the Vite bundles
  (``@fontsource/unbounded`` + the npm font packages, emitted into ``dist/assets``),
  so no webfont CDN is involved. ``static/fonts/`` and ``static/css/base.css`` were
  deleted 2026-11-15 together with ``templates/base.html``, their only reader. The
  ``data:`` is not decoration: Vite inlines the small woff2 subsets as base64
  ``data:font/woff2`` URLs, and it does so in THREE of the six builds — measured in
  ``static/dist/portal/assets/portal.css``, ``.../mediavault/assets/mediavault.css`` and
  ``.../settings/assets/settings.css``. With ``'self'`` alone the portal loses the
  Unbounded/Medeo faces on ``/login``, ``/setup`` and ``/``: no error, no broken layout,
  just the fallback font — the kind of CSP break this pass exists to catch.
"""

from __future__ import annotations

import base64
import hashlib

__all__ = ['CSP_POLICY', 'INLINE_SCRIPT_HASHES', '_hash_for']


def _hash_for(block: str) -> str:
    """Return the CSP source expression for an inline ``<script>`` block.

    ``block`` is the *javascript* the browser would execute: the text between
    ``<script>`` and ``</script>``, byte for byte, no surrounding tag and no trimming.
    The result is already quoted, so it can be spliced into a policy as-is:

    >>> _hash_for('')  # doctest: +SKIP
    "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"
    """
    digest = hashlib.sha256(block.encode('utf-8')).digest()
    return "'sha256-" + base64.b64encode(digest).decode('ascii') + "'"


# One entry per CONSTANT inline <script> block left in `templates/**`, in the order the
# policy should list them. `tests/test_csp_policy.py` recomputes each hash from the
# template bytes and fails if this tuple and `templates/**` disagree in EITHER direction —
# a missing entry means a blocked block nobody notices, a stale entry means a policy that
# quietly stops matching.
#
# EMPTY since pass 2: the CSRF hook was the last inline block and it is
# `static/vue/src/shell/csrfFetch.ts` in the built shell bundle now.
INLINE_SCRIPT_HASHES: tuple[str, ...] = ()

_SCRIPT_SRC = ' '.join(("script-src 'self'", *INLINE_SCRIPT_HASHES))

CSP_POLICY: str = '; '.join((
    "default-src 'self'",
    _SCRIPT_SRC,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "media-src 'self' https: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
))
