<script setup lang="ts">
import { computed, onUnmounted, ref, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhHouse, PhMoonStars, PhSunDim } from '@phosphor-icons/vue'
import { useThemeWave } from './fx/themeWave'

/* ─────────────────────────────────────────────────────────────
 * Общий хедер MV + CM (C2).
 *
 * Бренд-цвета разделов: MV #6366f1 (индиго, --brand в mediavault/style.css),
 * CM var(--accent) — следует оранжевому акценту content-mgmt автоматически
 * (тёмная/светлая тема, токены style.css). Цвет уходит в CSS-переменную --brand
 * на корне хедера, не трогая глобальный токен приложения.
 *
 * Слоты:
 *   #nav     — навигация после бренда (MV: переключатель подаппов; CM: табы)
 *   #actions — доп. кнопки справа перед стандартными 3 (MV: «Галерея»;
 *              CM: легаси-ссылки comics-tags/tagfetch)
 * Стандартные 3 кнопки справа: язык RU/EN, тема (themeWave), home → /.
 * ───────────────────────────────────────────────────────────── */

type AppId = 'mv' | 'cm'

/** Бренд-цвета разделов (см. комментарий выше). Переопределить — props.brand. */
const BRAND_COLORS: Record<AppId, string> = {
  mv: '#6366f1',
  cm: 'var(--accent)',
}

/** Ключи заголовка бренда в локалях. */
const TITLE_KEYS: Record<AppId, string> = {
  mv: 'mv.title',
  cm: 'cm.title',
}

const props = withDefaults(defineProps<{ app: AppId; brand?: string }>(), {
  brand: undefined,
})

const { t, locale } = useI18n()

const brand = computed(() => props.brand ?? BRAND_COLORS[props.app])
const title = computed(() => t(TITLE_KEYS[props.app]))

/* ── Тема: голый toggle внутри onWavePeak (колбэк startViewTransition).
   Состояние читается с documentElement, сохраняется через POST /api/theme. ── */
const theme = ref(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light')
const themeIcon = computed<Component>(() => (theme.value === 'dark' ? PhSunDim : PhMoonStars))
const themeBtnRef = ref<HTMLElement | null>(null)

function toggleTheme(): void {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
  theme.value = next
  document.documentElement.setAttribute('data-theme', next)
  void fetch('/api/theme', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: next }),
  })
}

function onThemeWavePeak(): void {
  toggleTheme()
}

useThemeWave(themeBtnRef, onThemeWavePeak)

/* ── Локаль: единый механизм legacy (localStorage + кука + documentElement.lang
   + событие languageChanged — его слушают легаси-скрипты, home.html:352). ── */
function toggleLocale(): void {
  const next = locale.value === 'en' ? 'ru' : 'en'
  locale.value = next
  localStorage.setItem('mediavault_lang', next)
  document.cookie = 'mediavault_lang=' + next + ';path=/;max-age=31536000'
  document.documentElement.lang = next
  document.dispatchEvent(new CustomEvent('languageChanged', { detail: { lang: next } }))
}

/* ── Пасхалка книжки: 2–4 клика → вращение, 10–12 → выпадение за экран,
   сброс счётчика по таймауту без кликов. ── */
const BRAND_FX_RESET_MS = 3000
const clickCount = ref(0)
const brandFx = ref<'spin' | 'fall' | null>(null)
let resetTimer: number | undefined

function onBrandClick(): void {
  clickCount.value++
  window.clearTimeout(resetTimer)
  resetTimer = window.setTimeout(() => {
    clickCount.value = 0
    brandFx.value = null
  }, BRAND_FX_RESET_MS)
  if (clickCount.value >= 2 && clickCount.value <= 4) {
    brandFx.value = 'spin'
  } else if (clickCount.value >= 10 && clickCount.value <= 12) {
    brandFx.value = 'fall'
  } else {
    brandFx.value = null
  }
}

onUnmounted(() => {
  if (resetTimer !== undefined) window.clearTimeout(resetTimer)
})
</script>

<template>
  <header class="app-header" :style="{ '--brand': brand }">
    <div class="app-brand" role="button" tabindex="0" aria-label="MediaVault" @click="onBrandClick">
      <svg
        class="app-brand-icon"
        :class="brandFx ? `app-brand-fx--${brandFx}` : undefined"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M12 8a3 3 0 0 0 3-3 3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3m0 3.54C9.64 9.35 6.5 8 3 8v11c3.5 0 6.64 1.35 9 3.54 2.36-2.19 5.5-3.54 9-3.54V8c-3.5 0-6.64 1.35-9 3.54"
        />
      </svg>
      <span class="app-brand-text">{{ title }}</span>
    </div>

    <nav v-if="$slots.nav" class="app-nav">
      <slot name="nav" />
    </nav>

    <div class="app-actions">
      <slot name="actions" />
      <button
        class="app-btn"
        type="button"
        :title="t('settings.theme.label')"
        :aria-label="t('settings.theme.label')"
        ref="themeBtnRef"
        data-ripple
      >
        <component :is="themeIcon" />
      </button>
      <button class="app-btn" type="button" data-ripple @click="toggleLocale">
        {{ locale.toUpperCase() }}
      </button>
      <a class="app-btn" href="/" :title="t('admin.nav.home')" :aria-label="t('admin.nav.home')" data-ripple>
        <PhHouse />
      </a>
    </div>
  </header>
</template>

<style scoped>
/* Токены — общие для mediavault/style.css и content-mgmt/style.css.
   Высота/отступы совпадают со старыми .mv-header/.cm-header (56px). */
.app-header {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 56px;
  flex-shrink: 0;
  padding: 0 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--surface2);
}

.app-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}

.app-brand-icon {
  width: 22px;
  height: 22px;
  color: var(--brand);
  flex-shrink: 0;
  transition: transform var(--transition);
}

.app-brand-text {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  white-space: nowrap;
}

/* ── Пасхалка: вращение (клики 2–4) ── */
.app-brand-fx--spin {
  animation: app-brand-spin 0.5s ease-in-out 2;
}

@keyframes app-brand-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ── Пасхалка: выпадение за экран (клики 10–12) ── */
.app-brand-fx--fall {
  animation: app-brand-fall 0.7s ease-in forwards;
}

@keyframes app-brand-fall {
  to {
    transform: translateY(110vh);
    opacity: 0;
  }
}

.app-nav {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 12px;
  min-width: 0;
}

.app-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

/* Кнопки: паттерн .cm-theme-btn / .mv-theme-btn (32px, --surface2, --border).
   position:relative + overflow:hidden — для ripple-инка (data-ripple). */
.app-btn {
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
  text-decoration: none;
  cursor: pointer;
  font-family: inherit;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.app-btn:hover {
  background: var(--surface3);
  color: var(--text);
  text-decoration: none;
}

.app-btn svg {
  width: 18px;
  height: 18px;
}

@media (prefers-reduced-motion: reduce) {
  .app-brand-fx--spin,
  .app-brand-fx--fall {
    animation: none;
  }
}

@media (max-width: 640px) {
  .app-brand-text {
    display: none;
  }
}
</style>
