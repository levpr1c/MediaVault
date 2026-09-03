<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, type Component } from 'vue'
import { RouterView, RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  PhTag,
  PhFolderSimple,
  PhArrowsLeftRight,
  PhBookOpen,
  PhCloudArrowDown,
  PhPlusCircle,
  PhSun,
  PhMoon,
  PhHouse,
} from '@phosphor-icons/vue'
import { useRipple } from './composables/fx/ripple'
import { useThemeWave } from '../shared/fx/themeWave'
import AppHeader from '../shared/AppHeader.vue'
import BrandWordmark from '../shared/BrandWordmark.vue'

const route = useRoute()
const { t, locale } = useI18n()

/* Тема: голый toggle — вызывается из onThemeWavePeak (колбэк startViewTransition). */
const theme = ref(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light')
const themeIcon = computed<Component>(() => (theme.value === 'dark' ? PhSun : PhMoon))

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

/* Волна смены темы: смена data-theme + POST внутри колбэка startViewTransition. */
const themeBtnRef = ref<HTMLElement | null>(null)

function onThemeWavePeak(): void {
  toggleTheme()
}

useThemeWave(themeBtnRef, onThemeWavePeak)

/* Локаль: единый механизм legacy (localStorage + кука + documentElement.lang + событие). */
function toggleLocale() {
  const next = locale.value === 'en' ? 'ru' : 'en'
  locale.value = next
  localStorage.setItem('mediavault_lang', next)
  document.cookie = 'mediavault_lang=' + next + ';path=/;max-age=31536000'
  document.documentElement.lang = next
  document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang: next } }))
}

interface NavItem {
  path: string
  labelKey: string
  icon: Component
}

interface NavSubgroup {
  labelKey?: string
  items: NavItem[]
}

interface NavGroup {
  labelKey: string
  subgroups: NavSubgroup[]
}

const navGroups: NavGroup[] = [
  {
    labelKey: 'cm.nav.local',
    subgroups: [
      {
        labelKey: 'cm.nav.tags',
        items: [
          { path: '/tags', labelKey: 'cm.nav.manageTags', icon: PhTag },
          { path: '/tag-categories', labelKey: 'cm.nav.tagCategories', icon: PhFolderSimple },
          { path: '/tag-aliases', labelKey: 'cm.nav.tagAliases', icon: PhArrowsLeftRight },
        ],
      },
      {
        labelKey: 'cm.nav.comics',
        items: [
          { path: '/comics', labelKey: 'cm.nav.comicsEditor', icon: PhBookOpen },
          { path: '/comics/wizard', labelKey: 'cm.nav.comicsWizard', icon: PhPlusCircle },
        ],
      },
    ],
  },
  {
    labelKey: 'cm.nav.internet',
    subgroups: [
      {
        items: [
          { path: '/tagfetch', labelKey: 'cm.nav.tagfetch', icon: PhCloudArrowDown },
        ],
      },
    ],
  },
]

/* Хедер (режим <2:1) показывает плоский список всех пунктов. */
const headerNavItems = computed<NavItem[]>(() => navGroups.flatMap((g) => g.subgroups.flatMap((s) => s.items)))

function isActive(path: string): boolean {
  return route.path === path
}

/* Ripple по всему shell. */
const shellRef = ref<HTMLElement | null>(null)
useRipple(shellRef)

/* Pause blob animations when tab is hidden to save GPU. */
function onVisibilityChange(): void {
  const blobs = document.querySelectorAll<HTMLElement>('.tm-blob')
  const state = document.hidden ? 'paused' : 'running'
  blobs.forEach((blob) => {
    blob.style.animationPlayState = state
  })
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="cm-shell" ref="shellRef">
    <!-- Header (режим <2:1) — общий AppHeader -->
    <AppHeader app="cm">
      <template #nav>
        <RouterLink
          v-for="item in headerNavItems"
          :key="item.path"
          :to="item.path"
          class="cm-nav-item cm-nav-item--pill fx-underline"
          :class="{ 'cm-nav-item--active': isActive(item.path), 'fx-underline--active': isActive(item.path) }"
          :title="t(item.labelKey)"
        >
          <component :is="item.icon" class="cm-nav-icon fx-spring" />
          <span class="cm-nav-label">{{ t(item.labelKey) }}</span>
        </RouterLink>
      </template>
    </AppHeader>

    <!-- Sidebar (режим >=2:1) -->
    <aside class="cm-sidebar">
      <div class="cm-brand">
        <svg
          class="cm-brand-icon"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            d="M12 8a3 3 0 0 0 3-3 3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3m0 3.54C9.64 9.35 6.5 8 3 8v11c3.5 0 6.64 1.35 9 3.54 2.36-2.19 5.5-3.54 9-3.54V8c-3.5 0-6.64 1.35-9 3.54"
          />
        </svg>
        <BrandWordmark />
      </div>

      <nav class="cm-nav cm-nav--groups">
        <div v-for="group in navGroups" :key="group.labelKey" class="cm-nav-group">
          <div class="cm-nav-group-label">{{ t(group.labelKey) }}</div>
          <div v-for="sub in group.subgroups" :key="sub.labelKey ?? group.labelKey" class="cm-nav-subgroup">
            <div v-if="sub.labelKey" class="cm-nav-subgroup-label">{{ t(sub.labelKey) }}</div>
            <RouterLink
              v-for="item in sub.items"
              :key="item.path"
              :to="item.path"
              class="cm-nav-item cm-nav-item--pill fx-underline"
              :class="{ 'cm-nav-item--active': isActive(item.path), 'fx-underline--active': isActive(item.path) }"
              :title="t(item.labelKey)"
            >
              <component :is="item.icon" class="cm-nav-icon fx-spring" />
              <span class="cm-nav-label">{{ t(item.labelKey) }}</span>
            </RouterLink>
          </div>
        </div>
      </nav>

      <div class="cm-sidebar-footer">
        <button
          class="cm-theme-btn"
          type="button"
          :title="t('settings.theme.label')"
          :aria-label="t('settings.theme.label')"
          ref="themeBtnRef"
          data-ripple
        >
          <component :is="themeIcon" />
        </button>
        <button class="cm-lang-btn" type="button" data-ripple @click="toggleLocale">{{ locale.toUpperCase() }}</button>
        <a
          href="/"
          class="cm-theme-btn"
          :title="t('admin.nav.home')"
          :aria-label="t('admin.nav.home')"
          data-ripple
        >
          <PhHouse />
        </a>
      </div>
    </aside>

    <!-- Main content -->
    <main class="cm-main">
      <div class="tm-blob tm-blob--amber" aria-hidden="true"></div>
      <div class="tm-blob tm-blob--indigo" aria-hidden="true"></div>
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
/* ─── Layout (копия паттерна AdminApp.vue, классы cm-*) ─── */
.cm-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: 'IBM Plex Sans', sans-serif;
}

/* ─── Sidebar (режим >=2:1) ─── */
.cm-sidebar {
  width: 220px;
  min-width: 220px;
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

.cm-sidebar-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px;
  border-top: 1px solid var(--border);
  margin-top: auto;
}

.cm-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 20px 18px;
  border-bottom: 1px solid var(--border);
  transition: opacity var(--transition);
}

.cm-brand:hover {
  opacity: 0.85;
}

.cm-brand-icon {
  width: 22px;
  height: 22px;
  color: var(--accent);
  flex-shrink: 0;
  transition: transform var(--transition);
}

.cm-brand:hover .cm-brand-icon {
  transform: scale(1.05);
}

/* ─── Navigation ─── */
.cm-nav {
  flex: 1;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 2px;
  padding: 0 4px;
}

.cm-nav--groups {
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 12px 8px;
  overflow-y: auto;
  scrollbar-width: none; /* Firefox */
}

.cm-nav--groups::-webkit-scrollbar {
  display: none; /* Chrome, Safari, Edge */
}

.cm-nav-group {
  margin-bottom: 6px;
}

.cm-nav-group-label {
  padding: 8px 12px 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text2);
}

.cm-nav-subgroup {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 4px;
}

.cm-nav-subgroup-label {
  padding: 6px 12px 2px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--text2);
  opacity: 0.8;
}

.cm-nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-left: 3px solid transparent;
  border-radius: 8px;
  color: var(--text2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: all 0.15s ease;
}

.cm-nav-item:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text);
}

:root[data-theme='light'] .cm-nav-item:hover {
  background: rgba(0, 0, 0, 0.06);
}

.cm-nav-item--active {
  background: var(--accent-glow);
  border-left-color: var(--accent);
  color: var(--accent);
}

.cm-nav-item--pill.cm-nav-item--active {
  border-left-color: transparent;
}

.cm-nav-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.cm-nav-item:hover .fx-spring {
  transform: scale(1.15);
}

.cm-nav-item:active .fx-spring {
  transform: scale(0.9);
}

.cm-nav-label {
  white-space: nowrap;
}

/* ─── Кнопки (голый toggle, паттерн admin) ─── */
.cm-theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative;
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
  text-decoration: none;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.cm-theme-btn:hover {
  background: var(--surface3);
  color: var(--text);
  text-decoration: none;
}

.cm-theme-btn svg {
  width: 18px;
  height: 18px;
}

/* ─── Кнопка языка (паттерн admin) ─── */
.cm-lang-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  position: relative;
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

.cm-lang-btn:hover {
  background: var(--surface3);
  color: var(--text);
}

/* ─── Main content ─── */
.cm-main {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  position: relative;
  min-width: 0;
  /* Stacking context: держит .tm-blob (z-index:-1) над фоном shell,
     но под контентом RouterView. Убрать — пятна уйдут под фон. */
  isolation: isolate;
}

/* ─── Sidebar mode (aspect >= 2:1) ─── */
@media (min-aspect-ratio: 2/1) {
  .cm-shell { flex-direction: row; }
  .cm-sidebar { display: flex; }
  .app-header { display: none; }
}

/* Коллапс сайдбара: узкие широкие экраны → рейл 64px */
@media (min-aspect-ratio: 2/1) and (max-width: 1100px) {
  .cm-sidebar { width: 64px; min-width: 64px; }
  .cm-brand { justify-content: center; padding: 16px 0; }
  .cm-nav-item { justify-content: center; }
  .cm-nav-label { display: none; }
  .cm-nav-group-label, .cm-nav-subgroup-label { display: none; }
  .cm-sidebar-footer { justify-content: center; }
}

/* Коллапс хеддера: узкие экраны → иконки + title */
@media (max-width: 900px) {
  .app-header .cm-nav-label { display: none; }
}

/* Mobile touch targets: 44px minimum per WCAG 2.5.8 */
@media (max-width: 768px) {
  .cm-theme-btn,
  .cm-lang-btn {
    min-height: 44px;
  }
}

/* ── prefers-reduced-motion (idiom B): hover/focus transitions appear
   instantly; layout and colors unchanged ── */
@media (prefers-reduced-motion: reduce) {
  .cm-brand,
  .cm-brand-icon,
  .cm-nav-item,
  .cm-theme-btn,
  .cm-lang-btn {
    transition: none !important;
  }
}
</style>
