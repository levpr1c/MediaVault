<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import { RouterView, RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useRipple } from '../shared/fx/ripple'
import { useThemeWave } from '../shared/fx/themeWave'
import AppHeader from '../shared/AppHeader.vue'
import BrandWordmark from '../shared/BrandWordmark.vue'
import { sfwEnabled } from '../shared/sfw'
import SfwToggle from './components/SfwToggle.vue'
import GlyphIcon from './components/common/GlyphIcon.vue'
import type { GlyphName } from './glyphs'

const { t, locale } = useI18n()

/* ── SFW mode, as an ATTRIBUTE ON <html> ──────────────────────────────────────
   The mask is CSS (`content-mgmt/style.css`), and the only selectors that can
   reach EVERY masked surface are rooted at the document, not at `.cm-shell`:
   `ComicPageViewer` and the comic edit modal `Teleport to="body"`, so a rule
   scoped to the shell would leave the page viewer's photograph and chips
   unmasked — the screen where masking matters most.

   `<html>` already carries the build's two other global display attributes
   (`data-theme`, and the legacy `data-effects-level` switch), so the mode joins
   that vocabulary instead of inventing a second one. It is written from ONE
   place — this shell — and removed on unmount, and nothing reads it except the
   stylesheet. No request, no settings key: `sfwEnabled` is the shared module's
   `ref`, persisted as one `localStorage` byte by `@/shared/sfw`.
*/
const sfwOn = computed<boolean>(() => sfwEnabled.value)

watchEffect(() => {
  document.documentElement.dataset.sfw = sfwOn.value ? 'true' : 'false'
})

/* Тема: голый toggle — вызывается из onThemeWavePeak (колбэк startViewTransition). */
const theme = ref(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light')
const themeIcon = computed<GlyphName>(() => (theme.value === 'dark' ? 'sun' : 'moon'))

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
  glyph: GlyphName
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
          { path: '/tags', labelKey: 'cm.nav.manageTags', glyph: 'tag' },
          { path: '/tag-categories', labelKey: 'cm.nav.tagCategories', glyph: 'folder' },
        ],
      },
      {
        labelKey: 'cm.nav.comics',
        items: [
          { path: '/comics', labelKey: 'cm.nav.comicsEditor', glyph: 'bookOpen' },
        ],
      },
    ],
  },
  {
    labelKey: 'cm.nav.internet',
    subgroups: [
      {
        items: [
          { path: '/tagfetch', labelKey: 'cm.nav.tagfetch', glyph: 'cloudDownload' },
        ],
      },
    ],
  },
]

/* Хедер (режим <2:1) показывает плоский список всех пунктов. */
const headerNavItems = computed<NavItem[]>(() => navGroups.flatMap((g) => g.subgroups.flatMap((s) => s.items)))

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
  // The shell owns the mode's stylesheet hook; leave no attribute behind.
  delete document.documentElement.dataset.sfw
})
</script>

<template>
  <div class="cm-shell" ref="shellRef">
    <!-- Атмосфера (порт AppBackground мокапа): два пятна + зерно.
         Fixed-слой во весь вьюпорт, поэтому она накрывает и полосу под
         шапкой; `.cm-shell` собственного фона не несёт. -->
    <div class="cm-bg" aria-hidden="true">
      <div class="tm-blob tm-blob--a"></div>
      <div class="tm-blob tm-blob--b"></div>
    </div>
    <div class="cm-grain" aria-hidden="true"></div>

    <!-- Header (режим <2:1) — общий AppHeader, стеклянный хром -->
    <AppHeader app="cm" chrome>
      <template #nav>
        <RouterLink
          v-for="item in headerNavItems"
          :key="item.path"
          :to="item.path"
          class="cm-nav-item hdr-plate"
          :title="t(item.labelKey)"
          :aria-label="t(item.labelKey)"
        >
          <GlyphIcon :name="item.glyph" class="cm-nav-icon fx-spring" :size="18" />
          <span class="cm-nav-label">{{ t(item.labelKey) }}</span>
        </RouterLink>
      </template>
      <!--
        SFW mode sits in the header ACTIONS, not the nav: it is not a
        destination, and the nav slot is what this app seizes for its five
        routes. This header is only rendered below a 2:1 aspect ratio, so the
        SAME control is mounted again in the sidebar footer below — exactly how
        theme / language / home already exist once per chrome variant.
      -->
      <template #actions>
        <!-- Кнопка, а не пилюля с подписью (владелец, 2026-11-28: «вот это как
             кнопку сделать»). В ряду действий шапки стоят иконки 32×32 — тема,
             язык, дом; подпись «Прикрыть содержимое» делала этот контрол втрое
             шире соседей. Состояние остаётся в глифе (глаз с чертой / без) и в
             `aria-checked`, а слова — в `aria-label` и подсказке. -->
        <SfwToggle icon-only />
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
              class="cm-nav-item"
              :title="t(item.labelKey)"
              :aria-label="t(item.labelKey)"
            >
              <GlyphIcon :name="item.glyph" class="cm-nav-icon fx-spring" :size="18" />
              <span class="cm-nav-label">{{ t(item.labelKey) }}</span>
            </RouterLink>
          </div>
        </div>
      </nav>

      <div class="cm-sidebar-footer">
        <!-- Same control as the header's: this rail is the chrome above 2:1,
             where the header is hidden. Icon-only here — the footer is three
             32px buttons wide. -->
        <SfwToggle icon-only />
        <button
          class="cm-theme-btn"
          type="button"
          :title="t('settings.theme.label')"
          :aria-label="t('settings.theme.label')"
          ref="themeBtnRef"
          data-ripple
        >
          <GlyphIcon :name="themeIcon" :size="18" />
        </button>
        <button class="cm-lang-btn" type="button" data-ripple @click="toggleLocale">{{ locale.toUpperCase() }}</button>
        <a
          href="/"
          class="cm-theme-btn"
          :title="t('admin.nav.home')"
          :aria-label="t('admin.nav.home')"
          data-ripple
        >
          <GlyphIcon name="home" :size="18" />
        </a>
      </div>
    </aside>

    <!-- Main content -->
    <main class="cm-main">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
/* ─── Layout (копия паттерна AdminApp.vue, классы cm-*) ───
   ФОНА ЗДЕСЬ НЕТ намеренно. Атмосфера — fixed-слой `.cm-bg` с z-index:-1,
   и непрозрачный фон шелла перекрыл бы её целиком; страницу по-прежнему
   красят `html, body` и сам `.cm-bg`. */
.cm-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  color: var(--text);
  font-family: 'Medeo Sans', sans-serif;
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
  /* Та же плашка, что у бренда в шапке (`.app-header--chrome .app-brand-mark`):
     32px квадрат со стеклянным хайрлайном на янтарном свечении, 22px глиф
     внутри. Обе оболочки — альтернативные, поэтому бренд обязан выглядеть
     одинаково в какой бы из них ни оказался. */
  width: 32px;
  height: 32px;
  padding: 5px;
  border: 1px solid var(--glass-border-strong);
  border-radius: var(--radius);
  background: var(--accent-glow);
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

/* Пункт навигации — ЯЗЫК ОБЩЕГО ХРОМА, а не пилюля собственного изобретения.
   Владелец (2026-11-28): «тут хедер сделай как в других частях приложения».
   Раньше этот пункт нёс периметр-хайрлайн (`.cm-nav-item--pill`) и 3px полосу
   слева, поэтому content-mgmt читался как другое приложение рядом с
   mediavault/admin. Теперь геометрия взята у эталонов: база = пункт сайдбара
   `.admin-nav-item` (папка shared/ не тронута, сходимся на том, что уже есть),
   а в шапке — `.mv-nav-link`: `gap: 8px`, `padding: 7px 12px`, без рамки,
   значит и высота ровно 35px, как у навигации mediavault.

   Состояния: hover = `--surface2` + `--text` (mv и admin), active — та же
   янтарная заливка, что у admin (`.admin-nav-item--active`), но ключ состояния
   НЕ собственный класс: `RouterLink` сам ставит `aria-current="page"` на
   текущий маршрут, и единственный селектор ниже читает именно его. Так разметка
   и стиль не могут разойтись. */
/* ЗНАК БРЕНДА БЕЗ ПЛАШКИ (владелец, 2026-11-28: «убрать выделение»).
   `AppHeader` рисует плашку только в `--chrome`-режиме, и content-mgmt — единшее
   приложение, которое его включает: янтарный квадрат с рамкой вокруг глифа. В
   остальных разделах знак стоит голым, и в шапке рядом с иконками-кнопками плашка
   читается как ещё одна кнопка. Размер 32×32 сохранён, чтобы строка не поехала. */
.cm-shell :deep(.app-header--chrome .app-brand-mark) {
  background: transparent;
  border-color: transparent;
}

.cm-nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius);
  color: var(--text2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.cm-nav-item:hover {
  background: var(--surface2);
  color: var(--text);
}

.cm-nav-item:focus-visible {
  /* Accent outline, inset so it lands on the item's own edge — same reason the
     chips keep the outline form: the dark separation ring of `--focus-ring` is
     weaker than this on #121212. */
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.cm-nav-item[aria-current='page'] {
  background: var(--accent-glow);
  color: var(--accent);
}

/* Шапка: пункт = `.mv-nav-link` (gap 8, 7px/12px, без рамки). */
.app-header .cm-nav-item {
  gap: 8px;
  padding: 7px 12px;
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
  display: block;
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
}

/* ─── Sidebar mode (aspect >= 2:1) ───
   ⚠ `.app-header` живёт в ДРУГОМ компоненте, и его собственная scoped-копия
   приезжает отдельным общим чанком (`assets/useMediaQuery-*.css`), который
   вставляется ПОЗЖЕ этого файла. При равной специфичности (`.app-header[data-v-A]`
   против `.app-header[data-v-B]`) побеждает тот, кто ниже в каскаде, поэтому
   прежний селектор молча проигрывал: в режиме сайдбара шапка оставалась на
   экране, делила строку с рейлом и оставляла контенту ~238px (замерено в
   Firefox 1440x640, `display:flex` на `header.app-header`). Класс оболочки
   добавлен только ради специфичности, структура шапки не тронута. */
@media (min-aspect-ratio: 2/1) {
  .cm-shell { flex-direction: row; }
  .cm-sidebar { display: flex; }
  .cm-shell .app-header { display: none; }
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

/* Mobile touch targets: 44px minimum per WCAG 2.5.8 — the header links join the
   three chrome buttons here, exactly as `.admin-nav-item` does at 560px. */
@media (max-width: 768px) {
  .app-header .cm-nav-item {
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
    padding: 6px;
  }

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
