<script setup lang="ts">
import { useI18n } from 'vue-i18n'

/* Placeholder states of the tag section list: one line while the two mount
 * GETs are in flight, one line when the page carries no usable tag at all.
 * Both nodes used to sit directly in V2Sidebar next to the group sections. */
defineProps<{
  pending: boolean
  empty: boolean
}>()

const { t: tt } = useI18n()
</script>

<template>
  <div v-if="pending" class="gv2-tags-loading" data-testid="gv2-tags-loading">
    {{ tt('mv.gallery.tagsLoading') }}
  </div>
  <div v-else-if="empty" class="gv2-tags-empty" data-testid="gv2-tags-empty">
    {{ tt('mv.gallery.tagsEmpty') }}
  </div>
</template>

<style scoped>
.gv2-tags-loading,
.gv2-tags-empty {
  font-size: 11px;
  color: var(--v2c-on-surface-variant);
  opacity: 0.6;
}
</style>
