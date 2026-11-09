<script setup lang="ts">
/**
 * The 3-segment progress bar: done / active / pending.
 *
 * Ported from `setup-mockup/src/ui/ProgressBar.vue`. Segments rather than a
 * continuous fill because there are exactly three steps and the user needs to
 * see the SHAPE of what is left, not a percentage.
 *
 * `role="progressbar"` with a real `aria-valuenow`, so the wizard announces
 * "step 2 of 3" rather than reading three anonymous bars. The segment titles are
 * a `computed`, not a module constant: a constant would evaluate `t()` once and
 * keep the English tooltip after a switch to Russian.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { STEPS } from '../types'

const props = defineProps<{ current: number }>()

const { t } = useI18n()

const TITLES = computed(() => [
  t('portal.setup.step1'),
  t('portal.setup.step2'),
  t('portal.setup.step3'),
])
</script>

<template>
  <div
    class="m3p-progress"
    role="progressbar"
    :aria-valuemin="1"
    :aria-valuemax="STEPS.length"
    :aria-valuenow="props.current"
    :aria-label="t('portal.setup.progressAria', { current: props.current, total: STEPS.length })"
  >
    <span
      v-for="(id, index) in STEPS"
      :key="id"
      class="m3p-progress-seg"
      :class="{ active: index + 1 === props.current, done: index + 1 < props.current }"
      :title="TITLES[index]"
    ></span>
  </div>
</template>
