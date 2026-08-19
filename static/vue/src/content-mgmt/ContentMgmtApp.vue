<script setup lang="ts">
import { computed, ref, type Component } from 'vue'
import { RouterView, RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  PhTag,
  PhFolderSimple,
  PhArrowsLeftRight,
  PhBookOpen,
  PhCloudArrowDown,
  PhSunDim,
  PhMoonStars,
  PhHouse,
  PhCards,
  PhLightning,
  PhHand,
} from '@phosphor-icons/vue'
import { useRipple } from './composables/fx/ripple'
import { useThemeWave } from '../shared/fx/themeWave'
import AppHeader from '../shared/AppHeader.vue'

const route = useRoute()
const { t, locale } = useI18n()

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

/* Группы сайдбара — решение 11 плана (ярлыки идут через vue-i18n cm.*;
   фолбэк-текст = как в плане, F6 добавит ключи в локали). */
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
        ],
      },
    ],
  },
      {
        labelKey: 'cm.nav.internet',
        subgroups: [
          {
            items: [
              { path: '/tagfetch/manual', labelKey: 'cm.nav.tagfetchManual', icon: PhHand },
              { path: '/tagfetch/auto', labelKey: 'cm.nav.tagfetchAuto', icon: PhCloudArrowDown },
            ],
          },
        ],
      },
]

/* Хедер (режим <2:1) показывает плоский список всех пунктов. */
const headerNavItems = computed<NavItem[]>(() => navGroups.flatMap((g) => g.subgroups.flatMap((s) => s.items)))

/* Легаси-страницы (B4 их не трогал — живут вне SPA):
   /content-mgmt/tags-manage — drag-to-tag (комиксы через ?mode=comics, решение 6);
   /content-mgmt/tags-auto + /content-mgmt/tags-manual — tagfetch (pages.py:327/338). */
type NavLink = { href: string; labelKey: string; icon: Component; fallback: string }
type SpaLink = { path: string; labelKey: string; icon: Component; fallback: string }

const legacyNavLinks: NavLink[] = [
  { href: '/content-mgmt/tags-manage', labelKey: 'cm.header.comicsTags', icon: PhCards, fallback: 'Comics Tags' },
]

const spaNavLinks: SpaLink[] = [
  { path: '/tagfetch/auto', labelKey: 'cm.header.tagsAuto', icon: PhLightning, fallback: 'TagFetch Auto' },
  { path: '/tagfetch/manual', labelKey: 'cm.header.tagsManual', icon: PhHand, fallback: 'TagFetch Manual' },
]

function isActive(path: string): boolean {
  return route.path === path
}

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
   (браузер захватывает старый снапшот до колбэка, новый — после).
   Хедерная кнопка темы переехала в AppHeader (своя useThemeWave),
   здесь остаётся только кнопка в футере сайдбара. */
const themeBtnFooterRef = ref<HTMLElement | null>(null)

function onThemeWavePeak(): void {
  toggleTheme()
  window.dispatchEvent(new CustomEvent('content-mgmt-theme-changed'))
}

useThemeWave(themeBtnFooterRef, onThemeWavePeak)

/* Ripple по всему shell: кнопки темы/локали/легаси, dash-btn и т.д. */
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
  <div class="cm-shell" ref="shellRef">
    <!-- Header (режим <2:1) — общий AppHeader (C2): бренд+пасхалка,
         табы навигации в #nav, легаси-ссылки в #actions, справа 3 кнопки. -->
    <AppHeader app="cm">
      <template #nav>
        <RouterLink
          v-for="item in headerNavItems"
          :key="item.path"
          :to="item.path"
          class="cm-nav-item fx-underline"
          :class="{ 'cm-nav-item--active': isActive(item.path), 'fx-underline--active': isActive(item.path) }"
          :title="t(item.labelKey)"
        >
          <component :is="item.icon" class="cm-nav-icon fx-spring" />
          <span class="cm-nav-label">{{ t(item.labelKey) }}</span>
        </RouterLink>
      </template>

      <template #actions>
        <a
          v-for="link in legacyNavLinks"
          :key="link.href"
          :href="link.href"
          class="cm-theme-btn"
          :title="t(link.labelKey, link.fallback)"
          :aria-label="t(link.labelKey, link.fallback)"
          data-ripple
        >
          <component :is="link.icon" />
        </a>
        <RouterLink
          v-for="link in spaNavLinks"
          :key="link.path"
          :to="link.path"
          class="cm-theme-btn"
          :title="t(link.labelKey, link.fallback)"
          :aria-label="t(link.labelKey, link.fallback)"
          data-ripple
        >
          <component :is="link.icon" />
        </RouterLink>
      </template>
    </AppHeader>

    <!-- Sidebar (режим >=2:1) -->
    <aside class="cm-sidebar">
      <div class="cm-brand">
        <svg class="cm-brand-icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
          <path d="M243.31,136,144,36.69A15.86,15.86,0,0,0,132.69,32H40a8,8,0,0,0-8,8v92.69A15.86,15.86,0,0,0,36.69,144L136,243.31a16,16,0,0,0,22.63,0l84.68-84.68a16,16,0,0,0,0-22.63Zm-96,96L48,132.69V48h84.69L232,147.31ZM96,84A12,12,0,1,1,84,72,12,12,0,0,1,96,84Z"/>
        </svg>
        <span class="cm-brand-text">Content Management</span>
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
              class="cm-nav-item fx-underline"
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
        <div class="cm-sidebar-legacy">
          <a
            v-for="link in legacyNavLinks"
            :key="link.href"
            :href="link.href"
            class="cm-theme-btn"
            :title="t(link.labelKey, link.fallback)"
            :aria-label="t(link.labelKey, link.fallback)"
            data-ripple
          >
            <component :is="link.icon" />
          </a>
          <RouterLink
            v-for="link in spaNavLinks"
            :key="link.path"
            :to="link.path"
            class="cm-theme-btn"
            :title="t(link.labelKey, link.fallback)"
            :aria-label="t(link.labelKey, link.fallback)"
            data-ripple
          >
            <component :is="link.icon" />
          </RouterLink>
        </div>
        <div class="cm-sidebar-actions">
          <button
            class="cm-theme-btn"
            type="button"
            :title="t('settings.theme.label')"
            :aria-label="t('settings.theme.label')"
            ref="themeBtnFooterRef"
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
      </div>
    </aside>

    <!-- Main content -->
    <main class="cm-main">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
/* ─── Layout (копия паттерна AdminApp.vue, классы cm-*) ─── */
.cm-shell {
  display: flex;
  flex-direction: column; /* базовое состояние = хеддер (aspect < 2:1) */
  height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: 'IBM Plex Sans', sans-serif;
}

/* ─── Header (режим <2:1) — стили живут в shared/AppHeader.vue;
   здесь только адаптация слот-контента к его высоте. ─── */
.app-header .cm-nav-item {
  padding: 6px 10px;
}

/* ─── Sidebar (режим >=2:1) ─── */
.cm-sidebar {
  width: 220px;
  min-width: 220px;
  background: var(--surface);
  border-right: 1px solid var(--surface2);
  display: none; /* базовое состояние = хеддер */
  flex-direction: column;
  overflow: hidden;
}

.cm-sidebar-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-top: 1px solid var(--surface2);
  margin-top: auto; /* кнопки внизу сайдбара */
}

.cm-sidebar-legacy,
.cm-sidebar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cm-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 20px 18px;
  border-bottom: 1px solid var(--surface2);
  transition: opacity var(--transition);
}

.cm-brand:hover {
  opacity: 0.85;
}

.cm-brand-icon {
  width: 22px;
  height: 22px;
  color: var(--brand); /* зелёный тег-силуэт */
  flex-shrink: 0;
  transition: transform var(--transition);
}

.cm-brand:hover .cm-brand-icon {
  transform: scale(1.05);
}

.cm-brand-text {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  white-space: nowrap;
}

/* ─── Navigation ─── */
.cm-nav {
  flex: 1;
  display: flex;
  flex-direction: row; /* хеддер: горизонтально */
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
  border-radius: 8px;
  color: var(--text2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: all 0.15s ease;
}

.cm-nav-item:hover {
  background: var(--surface2);
  color: var(--text);
}

.cm-nav-item--active {
  background: var(--accent-glow);
  color: var(--accent);
}

.cm-nav-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* Пружина иконки при наведении на всю ссылку (не только на svg) */
.cm-nav-item:hover .fx-spring {
  transform: scale(1.15);
}

.cm-nav-item:active .fx-spring {
  transform: scale(0.9);
}

.cm-nav-label {
  white-space: nowrap;
}

/* ─── Кнопки темы/локали/легаси (голый toggle, волна — копия админки) ─── */
.cm-theme-btn,
.cm-lang-btn {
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
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.cm-theme-btn:hover,
.cm-lang-btn:hover {
  background: var(--surface3);
  color: var(--text);
  text-decoration: none;
}

.cm-theme-btn svg {
  width: 18px;
  height: 18px;
}

/* ─── Main content ─── */
.cm-main {
  flex: 1;
  overflow-y: auto;
  position: relative;
  min-width: 0;
}

/* ─── Sidebar mode (aspect >= 2:1) — ОДНА media-query ─── */
@media (min-aspect-ratio: 2/1) {
  .cm-shell { flex-direction: row; }
  .cm-sidebar { display: flex; }
  .app-header { display: none; }
}

/* Коллапс сайдбара: узкие широкие экраны → рейл 64px, иконки + title */
@media (min-aspect-ratio: 2/1) and (max-width: 1100px) {
  .cm-sidebar { width: 64px; min-width: 64px; }
  .cm-brand { justify-content: center; padding: 16px 0; }
  .cm-nav-item { justify-content: center; }
  .cm-nav-label, .cm-brand-text { display: none; }
  .cm-nav-group-label, .cm-nav-subgroup-label { display: none; }
  .cm-sidebar-footer { flex-direction: column; justify-content: center; }
}

/* Коллапс хеддера: узкие экраны → иконки + title */
@media (max-width: 900px) {
  .app-header .cm-nav-label { display: none; }
}
</style>
