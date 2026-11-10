<script setup lang="ts">
/**
 * The route entry, kept at its old path.
 *
 * `router.ts` imports this file (`/new` → `./views/new/NewSearchView.vue`), and the
 * router is not this view's to edit — so the name stays and the file shrinks to a
 * re-export, the same shape `views/gallery/GalleryView.vue` uses for the same reason.
 * A reader looking for the page should open `FeedsView.vue`; there is nothing in this
 * file to read.
 */
import FeedsView from './FeedsView.vue'
</script>

<template>
  <FeedsView />
</template>
