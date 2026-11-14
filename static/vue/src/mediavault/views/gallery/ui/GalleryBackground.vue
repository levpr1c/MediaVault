<script setup lang="ts">
// Two fixed drifting blobs (from `HomeVision2f.vue` `.v2c-bg`, :346-390) plus the
// shared grain overlay (base.css :204-212).
//
// ── WHY THIS IS NO LONGER "STATIC MARKUP ONLY" ──────────────────────────────
// The drift is PAUSED for the length of a gallery page change, and that one change
// is worth more than every defocus variant ever measured on this wall (2026-11-14):
//
//   the flight with the blobs drifting ......... p50 33.3 ms (49.3 under load)
//   the same flight with the drift PAUSED ...... p50 17.1 ms, every run
//   ... and with the whole background HIDDEN .... p50 17.1 ms — identical
//
// So the flight's missing frames were never the wall's own properties: they were the
// compositor re-blending two 96px-blurred, `will-change: transform` layers that are
// drifting under a wall that is simultaneously rebuilding thirty tiles. Freezing the
// drift for the ~490 ms of a page change stops that blend without changing a single
// pixel of what the reader sees — the blobs keep their colour, their position and
// their softness, and the drift is 24 s and 30 s long, so a half-second hold is not
// perceptible. Hiding the background measures the same and is visibly worse (the
// field goes flat for half a second), which is why this pauses instead.
//
// PAUSED, NOT STOPPED: `animation-play-state` resumes from exactly where it stopped,
// so the instant `land()` clears the flag the blobs continue their drift instead of
// restarting it. No transition, no fade, nothing to flicker.
//
// THE FLAG IS THE WALL'S OWN (`galleryTransitionBusy`, `core/transition/`) — the same
// module-scoped ref the pager reads — so there is no second notion of "in flight" to
// drift out of sync with the phases. It is true from the first `leave` frame, which
// is the same render as the phase change, and false in `land()`.
import { computed } from 'vue'

import { galleryTransitionBusy } from '../core/transition/use-grid-transition'

const drift = computed(() => (galleryTransitionBusy.value ? 'paused' : 'running'))
</script>

<template>
  <div class="v2c-bg" aria-hidden="true" :data-drift="drift">
    <div class="blob blob--a" />
    <div class="blob blob--b" />
  </div>
  <div class="grain" aria-hidden="true" />
</template>

<style scoped>
/* ---------- background: floating blobs (from vision 2f) ---------- */
.v2c-bg {
  position: fixed;
  /* 56px, not 0: clears `header.app-header` (56px, `shared/AppHeader.vue:151`).
     The mockup had no header, so `inset: 0` WAS the viewport there; MediaVault's
     gallery is not the viewport, it is a column 56px down inside `.mv-main`. Full
     WHY, and the guard that keeps this number equal to the header's: the header
     block in `GalleryUiHeaderClearance.test.ts`. */
  inset: 56px 0 0;
  z-index: -1;
  overflow: hidden;
  background: var(--v2c-bg);
  transition: background-color 0.35s;
}
.v2c-bg .blob {
  position: absolute;
  border-radius: 50%;
  filter: blur(96px);
  will-change: transform;
}
.v2c-bg .blob--a {
  width: 560px;
  height: 560px;
  left: -140px;
  top: -160px;
  opacity: 0.42;
  background: radial-gradient(circle at 35% 35%, var(--v2c-primary), transparent 70%);
  animation: driftA 24s ease-in-out infinite alternate;
}
.v2c-bg .blob--b {
  width: 620px;
  height: 620px;
  right: -160px;
  bottom: -200px;
  opacity: 0.32;
  background: radial-gradient(circle at 60% 40%, #d946ef, transparent 70%);
  animation: driftB 30s ease-in-out infinite alternate;
}
@keyframes driftA {
  to {
    transform: translate(80px, 50px) scale(1.1);
  }
}
@keyframes driftB {
  to {
    transform: translate(-70px, -60px) scale(1.08);
  }
}
[data-theme='light'] .v2c-bg .blob {
  opacity: 0.22;
}

/* ---------- the drift, held for the length of a page change ----------
   MEASURED, and it is the single largest item in this wall's frame budget: with the
   blobs drifting, a gallery page change measures p50 33.3 ms (49.3 on a loaded
   machine); with them paused, p50 17.1 ms on every run — exactly the idle floor, and
   exactly what hiding the whole background measures. Two 96px-blurred
   `will-change: transform` layers blending under a wall that is rebuilding thirty
   tiles is what the flight was paying for, not the tiles.

   A PROPERTY, NOT A KEYFRAME AND NOT A `display`: `animation-play-state` holds the
   drift where it is and resumes from that point, so the background never changes
   appearance and there is nothing to flicker when the flight lands. The reader's own
   reduced-motion gate above still wins outright — there is no animation to pause.

   Written here rather than in the flight's stylesheet because this layer owns its own
   animation; `ui/GalleryGrid.vue` owns the wall, and neither file may hold the other's
   number. */
.v2c-bg[data-drift='paused'] .blob {
  animation-play-state: paused;
}

/* ---------- reduced motion ----------
   Kept as its own block so that disabling the motion gate removes exactly the
   blob drift and nothing else. */
@media (prefers-reduced-motion: reduce) {
  .v2c-bg .blob {
    animation: none;
  }
}
</style>