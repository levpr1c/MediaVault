<script setup lang="ts">
// Static markup + scoped style only: two fixed drifting blobs (from
// HomeVision2f.vue `.v2c-bg`, :346-390) plus the shared grain overlay
// (base.css :204-212). No script logic is required.
</script>

<template>
  <div class="v2c-bg" aria-hidden="true">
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

/* ---------- reduced motion ----------
   Kept as its own block so that disabling the motion gate removes exactly the
   blob drift and nothing else. */
@media (prefers-reduced-motion: reduce) {
  .v2c-bg .blob {
    animation: none;
  }
}
</style>