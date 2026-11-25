<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, type Component } from 'vue'
import { RouterView, RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  PhGauge,
  PhUsers,
  PhDatabase,
  PhKey,
  PhPulse,
  PhTrash,
  PhSunDim,
  PhMoonStars,
  PhHouse,
  PhEye,
  PhEyeSlash,
} from '@phosphor-icons/vue'
import { useRipple } from '../shared/fx/ripple'
import { useThemeWave } from '../shared/fx/themeWave'
import { NotifyHost } from '../shared/notify'
import BrandWordmark from '../shared/BrandWordmark.vue'
import { sfwEnabled, toggleSfwEnabled } from '../shared/sfw'

const route = useRoute()
const { t, locale } = useI18n()

/* ── Phone layout: the header nav is a horizontal strip ──────────────────────
   At 390px six 44px items do not fit beside the brand and the four chrome
   buttons, so the strip SCROLLS inside the header instead of widening the page
   (the page-wide overflow it used to cause measured 561px). A scrolled strip
   hides the current section, so the active item is brought into view on every
   route change. `behavior: 'auto'` — this is a reveal, not an animation, and
   `block: 'nearest'` keeps the page itself from jumping. */
const headerNavRef = ref<HTMLElement | null>(null)

function revealActiveNavItem(): void {
  const strip = headerNavRef.value
  const active = strip?.querySelector<HTMLElement>('.admin-nav-item--active')
  if (!active) return
  active.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' })
}

watch(() => route.path, () => nextTick(revealActiveNavItem), { flush: 'post' })
onMounted(() => nextTick(revealActiveNavItem))

interface NavItem {
  path: string
  labelKey: string
  icon: Component
}

const navItems: NavItem[] = [
  { path: '/dashboard', labelKey: 'admin.nav.dashboard', icon: PhGauge },
  { path: '/access', labelKey: 'admin.nav.users', icon: PhUsers },
  { path: '/database', labelKey: 'admin.nav.database', icon: PhDatabase },
  { path: '/api-keys', labelKey: 'admin.nav.apiKeys', icon: PhKey },
  { path: '/ping', labelKey: 'admin.nav.ping', icon: PhPulse },
  { path: '/trash', labelKey: 'admin.nav.trash', icon: PhTrash },
]

/* ── SFW: the mask's switch, fourth in the row, beside theme → locale → home ──
   SUPERSEDES the rule the previous pass wrote ("admin only READS the flag, its
   own toggle is deliberately absent"): the owner asked for the control in this
   chrome too («здесь нету кнопку скрыть/показать»), so admin now writes the same
   shared flag the gallery writes. There is still exactly ONE flag and ONE storage
   key (`shared/sfw`) — the button only calls `toggleSfwEnabled()`, it keeps no
   state of its own, so a toggle in this header and a toggle in the gallery header
   cannot disagree.

   The icon names the state the page is IN: `PhEyeSlash` while everything is
   masked, `PhEye` once it is legible — `aria-pressed` confirms it. The name comes
   from `mv.gallery.sfwLabel`, the SAME key the mediavault header uses for the same
   switch (the theme button above already borrows `settings.theme.label`), so one
   flag has one label in both locales. */
const sfwIcon = computed<Component>(() => (sfwEnabled.value ? PhEyeSlash : PhEye))

/* Тема: голый toggle — вызывается из onThemeWavePeak (колбэк startViewTransition). */
const theme = ref(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light')
const themeIcon = computed<Component>(() => (theme.value === 'dark' ? PhSunDim : PhMoonStars))

function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
  theme.value = next
  document.documentElement.setAttribute('data-theme', next)
  fetch('/api/theme', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: next }),
  })
}

/* Волна смены темы: смена data-theme + POST внутри колбэка startViewTransition
   (браузер захватывает старый снапшот до колбэка, новый — после). */
const themeBtnHeaderRef = ref<HTMLElement | null>(null)
const themeBtnFooterRef = ref<HTMLElement | null>(null)

function onThemeWavePeak(): void {
  toggleTheme()
  window.dispatchEvent(new CustomEvent('admin-theme-changed'))
}

useThemeWave(themeBtnHeaderRef, onThemeWavePeak)
useThemeWave(themeBtnFooterRef, onThemeWavePeak)

/* Ripple по всему shell: кнопки темы/локали, dash-btn, KPI-карточки и т.д. */
const shellRef = ref<HTMLElement | null>(null)
useRipple(shellRef)

/* Локаль: единый механизм legacy (localStorage + кука + documentElement.lang + событие). */
function toggleLocale() {
  const next = locale.value === 'en' ? 'ru' : 'en'
  locale.value = next
  localStorage.setItem('mediavault_lang', next)
  document.cookie = 'mediavault_lang=' + next + ';path=/;max-age=31536000'
  document.documentElement.lang = next
  document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang: next } }))
}
</script>

<template>
  <div class="admin-shell" ref="shellRef">
    <!-- Header (режим <2:1) -->
    <header class="admin-header">
      <div class="admin-brand">
        <svg class="admin-brand-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 8a3 3 0 0 0 3-3 3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3m0 3.54C9.64 9.35 6.5 8 3 8v11c3.5 0 6.64 1.35 9 3.54 2.36-2.19 5.5-3.54 9-3.54V8c-3.5 0-6.64 1.35-9 3.54"/>
        </svg>
        <BrandWordmark />
      </div>

      <nav class="admin-nav" ref="headerNavRef">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="admin-nav-item fx-underline"
          :class="{ 'admin-nav-item--active': route.path === item.path, 'fx-underline--active': route.path === item.path }"
          :title="t(item.labelKey)"
        >
          <component :is="item.icon" class="admin-nav-icon fx-spring" />
          <span class="admin-nav-label">{{ t(item.labelKey) }}</span>
        </RouterLink>
      </nav>

      <div class="admin-header-actions">
        <button
          class="admin-theme-btn"
          :class="{ 'admin-theme-btn--on': sfwEnabled }"
          type="button"
          :title="t('mv.gallery.sfwLabel')"
          :aria-label="t('mv.gallery.sfwLabel')"
          :aria-pressed="sfwEnabled ? 'true' : 'false'"
          data-testid="sfw-toggle"
          data-ripple
          @click="toggleSfwEnabled()"
        >
          <component :is="sfwIcon" />
        </button>
        <button
          class="admin-theme-btn"
          type="button"
          :title="t('settings.theme.label')"
          :aria-label="t('settings.theme.label')"
          ref="themeBtnHeaderRef"
          data-ripple
        >
          <component :is="themeIcon" />
        </button>
        <button class="admin-lang-btn" type="button" data-ripple @click="toggleLocale">{{ locale.toUpperCase() }}</button>
        <a
          href="/"
          class="admin-theme-btn"
          :title="t('admin.nav.home')"
          :aria-label="t('admin.nav.home')"
          data-ripple
        >
          <PhHouse />
        </a>
      </div>
    </header>

    <!-- Sidebar (режим >=2:1) -->
    <aside class="admin-sidebar">
      <div class="admin-brand">
        <svg class="admin-brand-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 8a3 3 0 0 0 3-3 3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3m0 3.54C9.64 9.35 6.5 8 3 8v11c3.5 0 6.64 1.35 9 3.54 2.36-2.19 5.5-3.54 9-3.54V8c-3.5 0-6.64 1.35-9 3.54"/>
        </svg>
        <BrandWordmark />
      </div>

      <nav class="admin-nav">
        <RouterLink
          v-for="item in navItems"
          :key="item.path"
          :to="item.path"
          class="admin-nav-item fx-underline"
          :class="{ 'admin-nav-item--active': route.path === item.path, 'fx-underline--active': route.path === item.path }"
          :title="t(item.labelKey)"
        >
          <component :is="item.icon" class="admin-nav-icon fx-spring" />
          <span class="admin-nav-label">{{ t(item.labelKey) }}</span>
        </RouterLink>
      </nav>

      <div class="admin-sidebar-footer">
        <button
          class="admin-theme-btn"
          :class="{ 'admin-theme-btn--on': sfwEnabled }"
          type="button"
          :title="t('mv.gallery.sfwLabel')"
          :aria-label="t('mv.gallery.sfwLabel')"
          :aria-pressed="sfwEnabled ? 'true' : 'false'"
          data-testid="sfw-toggle"
          data-ripple
          @click="toggleSfwEnabled()"
        >
          <component :is="sfwIcon" />
        </button>
        <button
          class="admin-theme-btn"
          type="button"
          :title="t('settings.theme.label')"
          :aria-label="t('settings.theme.label')"
          ref="themeBtnFooterRef"
          data-ripple
        >
          <component :is="themeIcon" />
        </button>
        <button class="admin-lang-btn" type="button" data-ripple @click="toggleLocale">{{ locale.toUpperCase() }}</button>
        <a
          href="/"
          class="admin-theme-btn"
          :title="t('admin.nav.home')"
          :aria-label="t('admin.nav.home')"
          data-ripple
        >
          <PhHouse />
        </a>
      </div>
    </aside>

    <!-- Main content -->
    <main class="admin-main">
      <RouterView />
    </main>
    <NotifyHost />
  </div>
</template>

<style scoped>
/* ─── Layout ─── */
.admin-shell {
  display: flex;
  flex-direction: column; /* базовое состояние = хеддер (aspect < 2:1) */
  height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: 'Medeo Sans', sans-serif;
}

/* ─── Header (режим <2:1) ─── */
.admin-header {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 56px;
  flex-shrink: 0;
  padding: 0 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--surface2);
  /* The header is the app's nav on a phone: it must never widen the page.
     Without `min-width: 0` the nav's intrinsic width set the document width
     (561px inside a 390px viewport, measured in Firefox). */
  min-width: 0;
  overflow: hidden;
}

.admin-header .admin-brand {
  padding: 0 10px;
  border-bottom: none;
  flex-shrink: 0;
}

.admin-header .admin-nav-item {
  padding: 6px 10px;
}

.admin-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto; /* spacer: кнопки справа */
  padding-left: 8px;
  flex-shrink: 0;
}

/* ─── Sidebar (режим >=2:1) ─── */
.admin-sidebar {
  width: 220px;
  min-width: 220px;
  background: var(--surface);
  border-right: 1px solid var(--surface2);
  display: none; /* базовое состояние = хеддер */
  flex-direction: column;
  overflow: hidden;
}

.admin-sidebar-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px;
  border-top: 1px solid var(--surface2);
  margin-top: auto; /* кнопки внизу сайдбара */
}

.admin-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 20px 18px;
  border-bottom: 1px solid var(--surface2);
  transition: opacity var(--transition);
}

.admin-brand:hover {
  opacity: 0.85;
}

.admin-brand-icon {
  width: 22px;
  height: 22px;
  color: var(--brand); /* зелёный силуэт */
  flex-shrink: 0;
  transition: transform var(--transition);
}

.admin-brand:hover .admin-brand-icon {
  transform: scale(1.05);
}

.admin-brand-text {
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
}

/* ─── Navigation ─── */
.admin-nav {
  flex: 1;
  display: flex;
  flex-direction: row; /* хеддер: горизонтально */
  align-items: center;
  gap: 2px;
  padding: 0 4px;
  /* Scroll the strip, never the page. */
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.admin-nav::-webkit-scrollbar {
  display: none;
}

.admin-nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  color: var(--text2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  transition: all 0.15s ease;
}

.admin-nav-item:hover {
  background: var(--surface2);
  color: var(--text);
}

.admin-nav-item--active {
  background: var(--accent-glow);
  color: var(--accent);
}

.admin-nav-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* Пружина иконки при наведении на всю ссылку (не только на svg) */
.admin-nav-item:hover .fx-spring {
  transform: scale(1.15);
}

.admin-nav-item:active .fx-spring {
  transform: scale(0.9);
}

.admin-nav-label {
  white-space: nowrap;
}

/* ─── Кнопки темы/локали (голый toggle, волна — T5) ─── */
.admin-theme-btn,
.admin-lang-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative; /* для ripple-инка */
  overflow: hidden;
  height: 32px;
  min-width: 32px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.admin-theme-btn:hover,
.admin-lang-btn:hover {
  background: var(--surface3);
  color: var(--text);
}

/* The SFW switch in its ON state: the SAME 32px button, tinted. No new geometry,
   no new control shape, no hardcoded colour — `--accent` is this build's own
   token (`admin/style.css`), the one the active nav item already uses. Keyed off
   the flag itself, so both chrome variants tint together. */
.admin-theme-btn--on {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: color-mix(in srgb, var(--accent) 18%, var(--surface2));
  color: var(--accent);
}

.admin-theme-btn--on:hover {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 28%, var(--surface3));
  color: var(--accent);
}

.admin-theme-btn svg {
  width: 18px;
  height: 18px;
}

/* ─── Main content ─── */
.admin-main {
  flex: 1;
  overflow-y: auto;
  position: relative;
  min-width: 0;
}

/* ─── Sidebar mode (aspect >= 2:1) — ОДНА media-query ─── */
@media (min-aspect-ratio: 2/1) {
  .admin-shell { flex-direction: row; }
  .admin-sidebar { display: flex; }
  .admin-header { display: none; }
  .admin-nav {
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
    padding: 12px 8px;
    overflow-y: auto;
  }
}

/* Коллапс сайдбара: узкие широкие экраны → рейл 64px, иконки + title */
@media (min-aspect-ratio: 2/1) and (max-width: 1100px) {
  .admin-sidebar { width: 64px; min-width: 64px; }
  .admin-brand { justify-content: center; padding: 16px 0; }
  .admin-nav-item { justify-content: center; }
  .admin-nav-label, .admin-brand-text { display: none; }
  .admin-sidebar-footer { flex-direction: column; justify-content: center; padding: 12px 0; }
}

/* Коллапс хеддера: узкие экраны → иконки + title */
@media (max-width: 900px) {
  .admin-header .admin-nav-label { display: none; }
}

/* Телефон: бренд-подпись уходит, кнопки получают палец-размер 44×44. */
@media (max-width: 560px) {
  .admin-header {
    padding: 0 8px;
    gap: 2px;
  }

  .admin-header .admin-brand {
    padding: 0 6px;
  }

  .admin-header :deep(.brand-wordmark) {
    display: none;
  }

  .admin-nav-item {
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
    padding: 6px;
  }

  .admin-theme-btn,
  .admin-lang-btn {
    height: 44px;
    min-width: 44px;
  }
}
</style>
