<script setup lang="ts">
/**
 * SfwVeil — the plate-bearing overlay a masked surface draws over its media.
 *
 * WHY THIS IS NOT SfwPlate: `SfwPlate` is the STAMP (a `<span>`, optionally with
 * its own confirm button). This is the BOX that centres it over a photograph and
 * has to stay out of the pointer's way, because in every surface that uses it the
 * REVEAL already belongs to the control underneath — a tag-manager card, a comic
 * cover, a file-preview button. A click target here would be a second activation
 * for the same mask, and on a card that is already a button it would be a button
 * inside a button.
 *
 * The root is `position: absolute; inset: 0`, so the PARENT is the positioned
 * box: `.tm-thumb`, `.tm-comic-cover`, `.arg-thumb`, `.tfm-thumb`,
 * `.cm-comic-cover`, `.cpv-page-frame`. The parent must be `position: relative`
 * or the veil escapes to whatever ancestor is, which is why every call site
 * states it.
 *
 * Compiled into the builds that import it only — today that is content-mgmt —
 * so it costs the gallery and the lightbox nothing.
 */
import SfwPlate from './SfwPlate.vue'
</script>

<template>
  <span class="sfw-veil" data-testid="sfw-veil">
    <SfwPlate :interactive="false" />
  </span>
</template>

<style scoped>
.sfw-veil {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  /* The reveal is the parent control's own activation — see the header. */
  pointer-events: none;
}
</style>
