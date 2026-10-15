<!--
  THE ROUTE TARGET, NOT A SECOND VIEW.

  `router.ts:45-49` resolves `/gallery-v2` to THIS path, and `router.ts` is stage 1's
  and must not change. So the mockup's composition root lives at `ui/GalleryView.vue`
  — beside its own components, exactly where the mockup has it — and this file is the
  re-export that keeps the route resolving. There is one gallery, not two: the old
  MediaVault assembly seam that used to live here has been deleted wholesale, so
  nothing here competes with `ui/` for any seam.

  The template is a pass-through rather than a bare `export default` because a Vue
  SFC cannot re-export another SFC's render function without losing its template
  compilation. One level of indirection, no behaviour.
-->
<script setup lang="ts">
import GalleryView from './ui/GalleryView.vue'
</script>

<template>
  <GalleryView />
</template>
