<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { motion, AnimatePresence } from 'motion-v'
import { store } from './store'

/**
 * Storage warning banner — показывается при store.mediaDirEmpty.
 * Изолированный SFC (Q9 — provisional): замена = заменить один файл.
 * Стили используют существующие .v2c-banner* классы в style.css.
 */
const { t } = useI18n()
</script>

<template>
  <AnimatePresence>
    <motion.div
      v-if="store.mediaDirEmpty"
      key="media-warn"
      class="v2c-banner"
      role="alert"
      :initial="{ y: -48, opacity: 0 }"
      :animate="{ y: 0, opacity: 1 }"
      :exit="{ y: -48, opacity: 0 }"
      :transition="{ type: 'spring', stiffness: 240, damping: 24 }"
    >
      <span class="v2c-banner-dot" aria-hidden="true" />
      <span class="v2c-banner-text">{{ t('portal.warningMediaDir') }}</span>
    </motion.div>
  </AnimatePresence>
</template>
