<template>
  <p class="gv4-status" data-testid="gv4-status" role="status" aria-live="polite">
    {{ text }}
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { GallerySort } from '../../stores/useGallery'

/* The status line is the ONLY place the view summarises a page. It reads
 * the `mv.galleryV4.status` shape minus the layout slot: v4 ships exactly
 * one grid, so naming a layout would be a lie. */

const props = defineProps<{
  first: number
  last: number
  total: number
  size: string
  folder: string
  sort: GallerySort
  query: string
}>()

const { t } = useI18n()

const sortLabel = computed<Record<GallerySort, string>>(() => ({
  name: t('mv.galleryV4.sortName'),
  newest: t('mv.galleryV4.sortNewest'),
  oldest: t('mv.galleryV4.sortOldest'),
}))

const text = computed<string>(() =>
  t('mv.galleryV4.status', {
    shown: `${props.first}–${props.last}`,
    total: props.total,
    size: props.size,
    folder: props.folder,
    sort: sortLabel.value[props.sort],
    query: props.query ? t('mv.galleryV4.statusQuery', { query: props.query }) : '',
  }),
)
</script>

<style scoped>
.gv4-status {
  padding: 16px 0 32px;
  font-size: 12.5px;
  color: var(--gv4-text-2);
}
</style>
