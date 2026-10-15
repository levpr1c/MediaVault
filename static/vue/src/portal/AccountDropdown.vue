<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion, AnimatePresence, MotionConfig } from 'motion-v'
import { PhUserCircle, PhGear, PhSignOut } from '@phosphor-icons/vue'

/**
 * Account dropdown: кнопка-аватар → выпадашка «Open Settings» / «Quit».
 * Quit = POST /api/logout → redirect /login. Порт из vision shared Toolbar.vue
 * account pill (упрощён — username/role в portal store нет).
 */
const { t } = useI18n()

const open = ref(false)
const rootEl = ref<HTMLElement | null>(null)

function toggle(): void {
  open.value = !open.value
}

function onDocClick(e: MouseEvent): void {
  const el = rootEl.value
  if (el && !el.contains(e.target as Node)) {
    open.value = false
  }
}

onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocClick))

async function onLogout(): Promise<void> {
  open.value = false
  try {
    await fetch('/api/logout', { method: 'POST' })
  } catch {
    /* redirect even if request fails */
  }
  window.location.href = '/login'
}
</script>

<template>
  <div ref="rootEl" class="v2c-acct">
    <button
      class="v2c-acct-btn"
      type="button"
      :aria-label="t('portal.account.openSettings')"
      :aria-haspopup="true"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <PhUserCircle :size="24" :weight="'duotone'" />
    </button>

    <AnimatePresence>
      <!-- W5: same reason as HomeApp.vue — motion-v defaults reducedMotion to
           "never", so the menu spring ignored the OS setting until this. -->
      <MotionConfig reduced-motion="user">
      <motion.div
        v-if="open"
        key="acct-menu"
        class="v2c-acct-menu"
        :initial="{ opacity: 0, scale: 0.92, y: -8 }"
        :animate="{ opacity: 1, scale: 1, y: 0 }"
        :exit="{ opacity: 0, scale: 0.94, y: -6 }"
        :transition="{ type: 'spring', stiffness: 360, damping: 26 }"
      >
        <a class="v2c-acct-item" href="/settings">
          <PhGear :size="16" :weight="'duotone'" />
          <span>{{ t('portal.account.openSettings') }}</span>
        </a>
        <div class="v2c-acct-sep" />
        <a class="v2c-acct-item v2c-acct-quit" href="#" @click.prevent="onLogout">
          <PhSignOut :size="16" :weight="'duotone'" />
          <span>{{ t('portal.account.quit') }}</span>
        </a>
      </motion.div>
      </MotionConfig>
    </AnimatePresence>
  </div>
</template>
