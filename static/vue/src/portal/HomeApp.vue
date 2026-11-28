<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { motion, AnimatePresence, MotionConfig } from 'motion-v'
import { PhArrowRight, PhLock } from '@phosphor-icons/vue'
import PortalToolbar from './PortalToolbar.vue'
import WarningBanner from './WarningBanner.vue'
import BrandWordmark from '../shared/BrandWordmark.vue'
import { useMediaQuery } from '../composables/useMediaQuery'
import { SECTIONS, visibleRoutes, sectionVisible, type Section, type AppRoute } from './routes'
import { initPortalStore } from './store'

const { t } = useI18n()

/* ---------- init ---------- */
onMounted(async () => {
  await initPortalStore()
  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseleave', onDocLeave)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousemove', onMove)
  document.removeEventListener('mouseleave', onDocLeave)
  if (rafId) cancelAnimationFrame(rafId)
})

/* ---------- selection ---------- */
const selected = ref<string | null>(null)

function toggle(id: string): void {
  selected.value = selected.value === id ? null : id
}

const MANAGEMENT_IDS = new Set(['admin', 'settings'])

const selectedSection = computed(() => SECTIONS.find((s) => s.id === selected.value) ?? null)

const isManagementSelected = computed(() =>
  selected.value !== null && MANAGEMENT_IDS.has(selected.value),
)

/** Routes for the quick-access panel, grouped by section. */
const panelGroups = computed(() => {
  if (!selected.value) return []
  if (isManagementSelected.value) {
    return SECTIONS
      .filter((s) => MANAGEMENT_IDS.has(s.id) && sectionVisible(s))
      .map((s) => ({ section: s, routes: visibleRoutes(s) }))
  }
  const sec = selectedSection.value
  return sec ? [{ section: sec, routes: visibleRoutes(sec) }] : []
})

const visibleGroups = computed(() => SECTIONS.filter(sectionVisible))

/* ---------- phone layout ----------
   PHONE (2026-11-28). На телефоне плитка больше не одна кнопка: владелец
   смотрел на «4 доступно» и не мог никуда нажать. Ниже 600px плитка — обычная
   карточка, а её НАЗНАЧЕНИЯ — настоящие <a href>, поэтому карточка не может
   остаться <button> (вложенная ссылка внутри кнопки не активируется).

   Граница — 599.98px, та же, что у остального приложения; в CSS она же закры-
   вает `.v2c-panel` (см. блок PHONE HOME в конце style.css). Ширина читается
   через matchMedia, никогда через window.innerWidth. */
const isPhone = useMediaQuery('(max-width: 599.98px)')

/** Панель быстрого доступа — поверхность десктопа. На телефоне все назначения
 *  уже стоят кнопками в самой карточке, поэтому выбор подсветил бы карточку и
 *  открыл список тех же ссылок ниже. Сбрасываем выбор при переходе в телефон. */
watch(isPhone, (phone) => {
  if (phone) selected.value = null
})

const allGroups = computed(() => {
  const result: Array<{ id: string; label: string; routes: AppRoute[]; accent: string }> = []
  const normal = visibleGroups.value.filter((s) => !MANAGEMENT_IDS.has(s.id))
  const mgmt = visibleGroups.value.filter((s) => MANAGEMENT_IDS.has(s.id))

  for (const section of normal) {
    result.push({
      id: section.id,
      label: t(section.nameKey),
      routes: visibleRoutes(section),
      accent: accentToken(section),
    })
  }
  if (mgmt.length > 0) {
    result.push({
      id: 'management',
      label: t('portal.sections.management'),
      routes: mgmt.flatMap((s) => visibleRoutes(s)),
      accent: accentToken(mgmt[0]),
    })
  }
  return result
})

/* ---------- grid parallax ---------- */
const gridEl = ref<HTMLElement | null>(null)
const px = ref(0)
const py = ref(0)
let rafId = 0

function onMove(e: MouseEvent): void {
  if (rafId) return
  rafId = requestAnimationFrame(() => {
    const el = gridEl.value
    if (el) {
      const r = el.getBoundingClientRect()
      px.value = ((e.clientX - r.left - r.width / 2) / r.width) * 10
      py.value = ((e.clientY - r.top - r.height / 2) / r.height) * 10
    }
    rafId = 0
  })
}

function onDocLeave(): void {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = 0
  px.value = 0
  py.value = 0
}

/* ---------- M3 color tokens per section ---------- */
function accentToken(s: Section): string {
  const map: Record<string, string> = {
    mediavault: 'var(--v2c-primary)',
    content: 'var(--v2c-secondary)',
    admin: 'var(--v2c-tertiary)',
    settings: 'var(--v2c-quaternary)',
  }
  return map[s.id] ?? 'var(--v2c-primary)'
}

function containerToken(s: Section): string {
  const map: Record<string, string> = {
    mediavault: 'var(--v2c-primary-container)',
    content: 'var(--v2c-secondary-container)',
    admin: 'var(--v2c-tertiary-container)',
    settings: 'var(--v2c-quaternary-container)',
  }
  return map[s.id] ?? 'var(--v2c-primary-container)'
}
</script>

<template>
  <!-- W5: motion-v's default `reducedMotion` is the literal "never"
       (node_modules/motion-v/.../motion-config/context.mjs:4), so without this
       wrapper the tile springs + while-hover/while-press below keep running for
       users who asked for less motion — SetupApp.vue:407 already opted in. -->
  <MotionConfig reduced-motion="user">
  <div class="v2c">
    <!-- Background: floating blobs + grain -->
    <div class="v2c-bg" aria-hidden="true">
      <div class="blob blob--a" />
      <div class="blob blob--b" />
    </div>
    <div class="grain" aria-hidden="true" />

    <!-- Brand bar -->
    <motion.header
      class="v2c-brand"
      :initial="{ opacity: 0, y: -14 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="{ type: 'spring', stiffness: 220, damping: 22 }"
    >
      <span class="v2c-wordmark"><BrandWordmark /></span>
      <span class="v2c-portal-badge">{{ t('portal.title') }}</span>
    </motion.header>

    <!-- Toolbar (theme + lang) -->
    <motion.div
      class="v2c-toolbar"
      :initial="{ opacity: 0, y: -14 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="{ type: 'spring', stiffness: 220, damping: 22 }"
    >
      <PortalToolbar />
    </motion.div>

    <!-- Warning banner for empty media dir (isolated component) -->
    <WarningBanner />

    <!-- Main content -->
    <main class="v2c-main">
      <!-- Tile grid (2x2 with parallax) -->
      <div ref="gridEl" class="v2c-grid" :style="{ transform: `translate(${px}px, ${py}px)` }">
        <!-- v-if/v-else по ширине, а не «одна разметка на оба случая»: на
             телефоне плитка содержит <a href>, а ссылка внутри <button> не
             активируется ни в одном браузере. Поэтому телефонная плитка —
             <div>, а десктопная остаётся <button> байт-в-байт как была. -->
        <template v-for="(section, i) in SECTIONS" :key="section.id">
          <!-- PHONE: карточка-раздел, назначения — кнопки -->
          <motion.div
            v-if="isPhone"
            class="v2c-tile v2c-tile--phone"
            :class="{ 'v2c-tile--locked': !sectionVisible(section) }"
            :style="{
              '--v2c-accent': accentToken(section),
              '--v2c-container': containerToken(section),
            }"
            :initial="{ opacity: 0, y: 34, scale: 0.9 }"
            :animate="{ opacity: 1, y: 0, scale: 1 }"
            :transition="{ type: 'spring', stiffness: 210, damping: 21, delay: 0.08 + i * 0.09 }"
          >
            <div class="v2c-tile-head">
              <div class="v2c-icon-box">
                <component :is="section.icon" :size="24" :weight="'duotone'" />
              </div>
              <h3 class="v2c-name">{{ t(section.nameKey) }}</h3>
            </div>

            <!-- Описание (descKey) и чип «N доступно» сняты намеренно: место
                 отдано самим назначениям, а число доступных теперь видно по
                 числу кнопок. -->
            <nav v-if="visibleRoutes(section).length" class="v2c-routes" :aria-label="t(section.nameKey)">
              <a v-for="r in visibleRoutes(section)" :key="r.id" class="v2c-route" :href="r.href">
                <component :is="r.icon" :size="18" :weight="'duotone'" class="v2c-route-ico" />
                <span class="v2c-route-label">{{ t(r.labelKey) }}</span>
              </a>
            </nav>

            <div v-if="!sectionVisible(section)" class="v2c-lock v2c-lock--phone">
              <PhLock :size="18" :weight="'duotone'" />
              <span>{{ t('portal.locked') }}</span>
            </div>
          </motion.div>

          <!-- DESKTOP / TABLET (≥600px): whole card is one button -->
          <motion.button
            v-else
            class="v2c-tile"
            :class="{
              'v2c-tile--locked': !sectionVisible(section),
              'v2c-tile--on': selected === section.id,
            }"
            type="button"
            :aria-expanded="selected === section.id"
            :style="{
              '--v2c-accent': accentToken(section),
              '--v2c-container': containerToken(section),
            }"
            :initial="{ opacity: 0, y: 34, scale: 0.9 }"
            :animate="{ opacity: 1, y: 0, scale: 1 }"
            :exit="{ opacity: 0, scale: 0.9, y: 12 }"
            :transition="{ type: 'spring', stiffness: 210, damping: 21, delay: 0.08 + i * 0.09 }"
            :while-hover="{ scale: 1.03, y: -5 }"
            :while-press="{ scale: 0.96 }"
            @click="toggle(section.id)"
          >
            <div class="v2c-icon-box">
              <component :is="section.icon" :size="28" :weight="'duotone'" />
            </div>

            <h3 class="v2c-name">{{ t(section.nameKey) }}</h3>
            <p class="v2c-desc">{{ t(section.descKey) }}</p>

            <span class="v2c-chip">
              {{ t('portal.count.available', { n: visibleRoutes(section).length }) }}
            </span>

            <!-- Prismatic glow ring (layout-animated) -->
            <AnimatePresence>
              <motion.span
                v-if="selected === section.id"
                class="v2c-glow-wrap"
                layout-id="v2c-glow"
                layout="position"
                :style="{ '--glow-accent': accentToken(section) }"
                :exit="{ opacity: 0, scaleY: 0, scaleX: 1.6, filter: 'blur(24px) brightness(0.3) saturate(0.5)', transition: { duration: 0.4, ease: [0.4, 0, 1, 1] } }"
                :transition="{ layout: { type: 'spring', stiffness: 200, damping: 22 } }"
              >
                <span class="v2c-glow-crt" />
              </motion.span>
            </AnimatePresence>

            <!-- Lock overlay -->
            <div v-if="!sectionVisible(section)" class="v2c-lock">
              <PhLock :size="18" :weight="'duotone'" />
              <span>{{ t('portal.locked') }}</span>
            </div>
          </motion.button>
        </template>
      </div>

      <!-- Quick-access panel / All apps panel -->
      <AnimatePresence mode="wait">
        <motion.section
          v-if="selectedSection"
          :key="`qa-${selectedSection.id}`"
          class="v2c-panel"
          :style="{ '--glow-accent': accentToken(selectedSection) }"
          :initial="{ opacity: 0, y: 20 }"
          :animate="{ opacity: 1, y: 0 }"
          :exit="{ opacity: 0, y: -12 }"
          :transition="{ type: 'spring', stiffness: 240, damping: 24 }"
        >
          <div class="v2c-panel-head">
            <span class="v2c-panel-dot" :style="{ background: accentToken(selectedSection) }" />
            <h4 class="v2c-panel-title">
              {{ t('portal.quickAccess') }}
              <!-- Hue stays on the dot to the left; the NAME is plain ink.
                   Цвет секции как цвет ТЕКСТА не проходил контраст в светлой
                   теме (см. блок HOME 2026-11-09 в style.css: 2.57:1 / 2.77:1
                   у secondary/tertiary на белом), поэтому inline-стиль снят. -->
              <span class="v2c-panel-app">
                {{ isManagementSelected ? t('portal.sections.management') : t(selectedSection.nameKey) }}
              </span>
            </h4>
          </div>

          <div
            v-for="(pg, gi) in panelGroups"
            :key="pg.section.id"
            :class="isManagementSelected ? 'v2c-panel-group' : undefined"
          >
            <span v-if="isManagementSelected" class="v2c-panel-group-label">
              {{ t(pg.section.nameKey) }}
            </span>
            <div class="v2c-pills">
              <AnimatePresence>
                <motion.a
                  v-for="(r, ri) in pg.routes"
                  :key="r.id"
                  class="v2c-pill"
                  :href="r.href"
                  :initial="{ opacity: 0, scale: 0.82, y: 12 }"
                  :animate="{ opacity: 1, scale: 1, y: 0 }"
                  :exit="{ opacity: 0, scale: 0.86, y: 6 }"
                  :transition="{ type: 'spring', stiffness: 320, damping: 22, delay: gi * 0.12 + ri * 0.05 }"
                >
                  <span class="v2c-pill-dot" :style="{ background: accentToken(pg.section) }" />
                  <component :is="r.icon" :size="16" :weight="'duotone'" class="v2c-pill-ico" />
                  <span class="v2c-pill-label">{{ t(r.labelKey) }}</span>
                  <PhArrowRight :size="14" class="v2c-pill-arrow" />
                </motion.a>
              </AnimatePresence>
            </div>
          </div>
        </motion.section>

        <!-- Default: show all visible sections grouped -->
        <motion.section
          v-else
          key="all"
          class="v2c-panel"
          :initial="{ opacity: 0, y: 20 }"
          :animate="{ opacity: 1, y: 0 }"
          :exit="{ opacity: 0, y: -12 }"
          :transition="{ type: 'spring', stiffness: 240, damping: 24 }"
        >
          <div class="v2c-groups">
            <AnimatePresence>
              <div
                v-for="group in allGroups"
                :key="group.id"
                class="v2c-group"
                :layout="true"
                :transition="{ type: 'spring', stiffness: 220, damping: 26 }"
              >
                <span class="v2c-group-label">
                  {{ group.label }}
                </span>
                <div class="v2c-pills">
                  <AnimatePresence>
                    <motion.a
                      v-for="r in group.routes"
                      :key="r.id"
                      class="v2c-pill"
                      :href="r.href"
                      :initial="{ opacity: 0, scale: 0.82, y: 12 }"
                      :animate="{ opacity: 1, scale: 1, y: 0 }"
                      :exit="{ opacity: 0, scale: 0.86, y: 6 }"
                      :transition="{ type: 'spring', stiffness: 320, damping: 22 }"
                    >
                      <span class="v2c-pill-dot" :style="{ background: group.accent }" />
                      <component :is="r.icon" :size="16" :weight="'duotone'" class="v2c-pill-ico" />
                      <span class="v2c-pill-label">{{ t(r.labelKey) }}</span>
                      <PhArrowRight :size="14" class="v2c-pill-arrow" />
                    </motion.a>
                  </AnimatePresence>
                </div>
              </div>
            </AnimatePresence>
          </div>
        </motion.section>
      </AnimatePresence>
    </main>
  </div>
  </MotionConfig>
</template>
