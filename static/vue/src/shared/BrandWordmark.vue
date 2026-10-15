<script setup lang="ts">
/**
 * BrandWordmark — renders "MediaVault" with canonical prism gradient on "Vault".
 *
 * Single source of truth for the 6-point prismatic gradient shared across
 * portal, content-mgmt, and any future sub-app. Consuming apps should
 * reference `--prism-gradient` from this component's scope or re-declare
 * it identically until the shared variable replaces per-app duplicates.
 *
 * The prism gradient drifts slowly (10s per cycle, 0% → 100% center) to
 * mirror the login page's `m3pPrismShift` keyframes. The loop is not
 * seamless — 100% returns to the start position, so the shift reads as a
 * gentle drift rather than a continuous wrap.
 */
</script>

<template>
  <span class="brand-wordmark" aria-label="MediaVault">Media<span class="brand-wordmark__prism">Vault</span></span>
</template>

<style scoped>
.brand-wordmark {
  --prism-gradient: linear-gradient(
    135deg,
    #ff0080,
    #ff8c00,
    #40e0d0,
    #6366f1,
    #a855f7,
    #ff0080
  );

  font-family: var(--font-display);
  font-weight: 700;
}

.brand-wordmark__prism {
  background: var(--prism-gradient);
  background-size: 300% 300%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: brand-prism-shift 10s linear infinite;
}

@keyframes brand-prism-shift {
  from {
    background-position: 0% center;
  }
  to {
    background-position: 100% center;
  }
}

@media (prefers-reduced-motion: reduce) {
  .brand-wordmark__prism {
    animation: none;
  }
}
</style>
