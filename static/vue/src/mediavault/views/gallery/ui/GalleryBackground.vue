<script setup lang="ts">
/**
 * THE GALLERY'S GROUND: one static vignette. Nothing drifts, nothing rasterises
 * per frame, no image file, no `filter`, no `backdrop-filter`.
 *
 * ── WHERE IT COMES FROM ─────────────────────────────────────────────────────
 * Variant C of the seven static grounds in
 * `.slim/deepwork/foundation/mockups/gallery-backgrounds.html` (the owner's pick),
 * with its note in `gallery-backgrounds.md`. The argument that chose it is not
 * decoration: on this page the ground is visible in exactly three places — the 16px
 * frame band around the sidebar card, the 16px gutter between sidebar and wall, and
 * the 12px streets between tiles — so "does it compete with the photographs" is
 * decided at the gutters, not in the middle of the page.
 *
 * And the only edge a tile has is a 1px `--border` hairline: **1.49:1** in dark,
 * **1.25:1** in light (`--tile-shadow` is applied by a `.gv-wall__grid >
 * .masonry-item` class pair this wall never renders, so nothing falls back). Of the
 * seven, C is the only one that moves that number UP rather than down: the frame
 * band goes `#0f1119` → `#0e1017` and the hairline reads **1.51:1**, and the band
 * stops looking like unpainted page. Every other candidate left it at 1.49 or
 * thinned it (D 1.43, E 1.47), which is a systematic loss spread over the whole
 * wall.
 *
 * ── WHY IT IS STATIC, AND WHY THAT IS THE FEATURE ───────────────────────────
 * The layer this replaces drifted two 96px-blurred, `will-change: transform` blobs
 * under the wall for 24 s and 30 s. Measured 2026-11-14: with that drift running a
 * page change costs p50 33.3 ms (49.3 on a loaded machine); with it held, p50 17.1 —
 * the idle floor, and identical to hiding the whole background. The drift was the
 * wall's largest single frame cost, and it was paid continuously for an effect no
 * reader could name. A static ground has no compositor layer to re-blend, so the
 * flight no longer has to pause anything, which is why `data-drift` and the
 * `galleryTransitionBusy` wiring it existed for are gone (see the suite note below).
 * Re-measured on this layer, the same page change costs p50 17.1 ms with NOTHING held,
 * 29 frames per gesture over six interleaved rounds — the hold was buying back a cost
 * the ground itself was creating.
 *
 * ── LIGHT THEME GETS ITS OWN, MUCH WEAKER EDGE ──────────────────────────────
 * Light `--v2c-bg` is `#f5f5fa` and its hairline is already the thinner one, so
 * darkening the ground there walks it TOWARD `--border`: at the mockup's full dose
 * the frame band measures 1.19:1. So light overrides the gradient with the mockup's
 * prescribed weaker mix, `rgba(28,28,51,.11)` — same geometry, a fifth of the dark
 * alpha, and it never touches `--v2c-bg` itself (the ground stays the token; only
 * the vignette layer differs).
 *
 * ── THE ONE TRANSITION THAT SURVIVES ────────────────────────────────────────
 * `background-color` crossfades on a theme change, exactly as `body`
 * (`mediavault/style.css:199`) does, so the ground stays in step when
 * `startViewTransition` is unavailable. It is a COLOUR STATE CHANGE, not an
 * animation: no keyframe, no `will-change`, nothing runs at rest, and the
 * reduced-motion block at the bottom removes it for a reader who asked for none.
 * The gradient layers themselves are not interpolable and switch with the theme —
 * the same thing the blob gradients did.
 */
</script>

<template>
  <div class="v2c-bg" aria-hidden="true" />
</template>

<style scoped>
/* ---------- the ground ---------- */
.v2c-bg {
  position: fixed;
  /* 56px, not 0: clears `header.app-header` (56px, `shared/AppHeader.vue:151`).
     The mockup had no header, so `inset: 0` WAS the viewport there; MediaVault's
     gallery is not the viewport, it is a column 56px down inside `.mv-main`. Full
     WHY, and the guard that keeps this number equal to the header's: the header
     block in `GalleryUiHeaderClearance.test.ts`. */
  inset: 56px 0 0;
  z-index: -1;
  background-color: var(--v2c-bg);
  /* Centre untouched — transparent to 34 % — then the edges darken. One gradient,
     one paint, no image and no filter; the extremes reach `rgba(0,0,0,.52)` only at
     the four corners of the layer, which is where the wall is never above it. */
  background-image: radial-gradient(
    112% 92% at 50% 24%,
    transparent 34%,
    rgba(0, 0, 0, 0.52) 100%
  );
  transition: background-color 0.35s;
}

/* Light theme: the same geometry at a fifth of the alpha. `rgba(28,28,51,.11)` is
   the mockup's measured light mix, and it is the whole reason this layer needs a
   light branch at all — the dark dose would cost the already-thin hairline. */
[data-theme='light'] .v2c-bg {
  background-image: radial-gradient(
    112% 92% at 50% 24%,
    transparent 34%,
    rgba(28, 28, 51, 0.11) 100%
  );
}

/* ---------- reduced motion ----------
   The theme crossfade is the only motion this layer has left, so this is the only
   thing the gate removes. There is no drift to disable any more. */
@media (prefers-reduced-motion: reduce) {
  .v2c-bg {
    transition: none;
  }
}
</style>
