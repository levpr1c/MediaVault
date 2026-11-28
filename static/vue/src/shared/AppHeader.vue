<script setup lang="ts">
import { computed, onBeforeUnmount, onUnmounted, ref, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhDotsThree, PhEye, PhEyeSlash, PhHouse, PhMoonStars, PhSunDim, PhX } from '@phosphor-icons/vue'
import { useThemeWave } from './fx/themeWave'
import { sfwEnabled, toggleSfwEnabled } from './sfw'
import BrandWordmark from './BrandWordmark.vue'

/* ─────────────────────────────────────────────────────────────
 * Общий хедер MV + CM (C2).
 *
 * Бренд-цвета разделов: MV #6366f1 (индиго, --brand в mediavault/style.css),
 * CM var(--accent) — следует оранжевому акценту content-mgmt автоматически
 * (тёмная/светлая тема, токены style.css). Цвет уходит в CSS-переменную --brand
 * на корне хедера, не трогая глобальный токен приложения.
 *
 * `chrome` — ОПЦИОНАЛЬНЫЙ стеклянный вариант шапки (порт `AppHeader.vue`
 * мокапа tagfetch): тот же 56px-бар и те же кнопки, но фон — `--glass-bg`
 * с блюром, бренд получает квадратную плашку 32px под глифом, а подпись
 * продукта — display-кегль. Ставит его только content-mgmt (там живут
 * `--glass-*`-токены); по умолчанию false, поэтому mediavault и settings
 * рендерятся байт-в-байт как раньше. `height` НЕ трогаем: его читает с диска
 * `__tests__/GalleryUiHeaderClearance.test.ts` и сверяет с отступом фона
 * галереи.
 *
 * Слоты:
 *   #nav     — навигация после бренда (MV: переключатель подаппов; CM: табы)
 *   #actions — доп. кнопки справа перед стандартными 3 (MV: «Галерея»;
 *              CM: легаси-ссылки comics-tags/tagfetch)
 * Стандартные 3 кнопки справа: язык RU/EN, тема (themeWave), home → /.
 *
 * `sfw` — ЧЕТВЁРТАЯ кнопка, и она выключена по умолчанию. SFW-режим существует
 * только в mediavault (галерея, комиксы, поиск), поэтому mediavault её заказывает
 * пропом, а settings и content-mgmt — нет: у content-mgmt свой `SfwToggle` в
 * слоте #actions, а второй тумблер одного флага в одной шапке — это два хозяина
 * одного состояния. settings не рисует медиа вовсе.
 *
 * ── ТЕЛЕФОН: ОДНА ФОРМА НА ВСЮ ШАПКУ (2026-11-29) ───────────────────────────
 * Владелец: «кнопки сделаны херово, вообще везде в хедерах на мобиле». Дефект
 * виден на 390px: пункты навигации — голые иконки без плашки и без своего
 * hit-area (padding 7/12, высота ~34), а действия — коробки 32×32. Две формы в
 * одном ряду и два веса.
 *
 * Выбранный язык: **каждый контрол шапки — плашка 44×44** (класс `hdr-plate`,
 * один рецепт ниже). В mediavault это 4 пункта + 4 действия = 8 плашек, и
 * 390px их не вмещают (8×44 + зазоры + бренд + паддинги = 460 > 390), поэтому
 * здесь вступает ВТОРАЯ половина языка: **действия уходят за одну
 * плашку-переполнение** (`⋯`), которая раскрывает тот же список строками по 44
 * с подписями. Плашка остаётся одна и та же, ряд не раздваивается. Замер на
 * 390: бренд + 4 плашки-назначения + 1 плашка-действия = 310px.
 *
 * ≥600px не меняется: `.app-act-list` — `display: contents` (дети остаются
 * flex-элементами `.app-actions`, порядок и зазоры прежние), триггер не
 * рендерится. Высота 56px не тронута.
 * ───────────────────────────────────────────────────────────── */

type AppId = 'mv' | 'cm'

/** Бренд-цвета разделов (см. комментарий выше). Переопределить — props.brand. */
const BRAND_COLORS: Record<AppId, string> = {
  mv: '#6366f1',
  cm: 'var(--accent)',
}

const props = withDefaults(defineProps<{ app: AppId; brand?: string; chrome?: boolean; sfw?: boolean }>(), {
  brand: undefined,
  chrome: false,
  sfw: false,
})

const { t, locale } = useI18n()

const brand = computed(() => props.brand ?? BRAND_COLORS[props.app])

/* ── SFW: the mask's switch, and its icon names the CURRENT state ─────────────
   `PhEyeSlash` while the wall is masked, `PhEye` while it is legible. The
   neighbouring theme button draws the state it would switch TO (a sun on a dark
   page); this one draws the state the page is IN — because `aria-pressed` is
   already reporting the state, and an eye-slash that means "press to hide" reads
   as "hidden" beside `aria-pressed="true"`. `--on` is the whole of the on-state
   styling: same 32px button, same radius and hover, tinted to the brand.
   The name comes from i18n (`mv.gallery.sfwLabel`) — one label for one flag, and
   the sidebar that used to carry it is gone. */
const sfwIcon = computed<Component>(() => (sfwEnabled.value ? PhEyeSlash : PhEye))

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

/* ── Плашка-переполнение (телефон). Открывает группу действий списком ────────
   Только ≤599.98px: на десктопе `.app-act-list` — `display: contents`, а этот
   триггер вообще не отрисован, так что состояние `open` там ничего не значит.
   Закрытие: повторный клик, клик мимо, Escape. Слушатели вешаются на время
   открытия, а не на монтирование, чтобы попап не мог ловить клики всей
   страницы, пока он закрыт. */
const actionsOpen = ref(false)
const actionsRef = ref<HTMLElement | null>(null)

function closeActions(): void {
  actionsOpen.value = false
}

function toggleActions(): void {
  actionsOpen.value = !actionsOpen.value
}

function onDocPointerDown(event: PointerEvent): void {
  const root = actionsRef.value
  if (root && event.target instanceof Node && root.contains(event.target)) return
  closeActions()
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeActions()
}

watch(actionsOpen, (open) => {
  if (open) {
    document.addEventListener('pointerdown', onDocPointerDown)
    document.addEventListener('keydown', onKeyDown)
  } else {
    document.removeEventListener('pointerdown', onDocPointerDown)
    document.removeEventListener('keydown', onKeyDown)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown)
  document.removeEventListener('keydown', onKeyDown)
})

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
  <header class="app-header" :class="{ 'app-header--chrome': chrome }" :style="{ '--brand': brand }">
    <div class="app-brand" role="button" tabindex="0" aria-label="MediaVault" @click="onBrandClick">
      <span class="app-brand-mark">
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
      </span>
      <BrandWordmark />
    </div>

    <nav v-if="$slots.nav" class="app-nav">
      <slot name="nav" />
    </nav>

    <div class="app-actions" ref="actionsRef">
      <div id="app-act-list" class="app-act-list" :class="{ 'app-act-list--open': actionsOpen }">
        <!-- Слот #actions живёт ВНУТРИ группы: на десктопе `display: contents`
             сохраняет прежний порядок «слот → стандартные кнопки», на телефоне
             слот уезжает в тот же список, что и остальные действия. -->
        <slot name="actions" />
        <button
          v-if="sfw"
          class="app-btn hdr-plate"
          :class="{ 'app-btn--on': sfwEnabled }"
          type="button"
          :title="t('mv.gallery.sfwLabel')"
          :aria-label="t('mv.gallery.sfwLabel')"
          :aria-pressed="sfwEnabled ? 'true' : 'false'"
          data-testid="sfw-toggle"
          data-ripple
          @click="toggleSfwEnabled()"
        >
          <component :is="sfwIcon" />
          <span class="app-btn-label">{{ t('mv.gallery.sfwLabel') }}</span>
        </button>
        <button
          class="app-btn hdr-plate"
          type="button"
          :title="t('settings.theme.label')"
          :aria-label="t('settings.theme.label')"
          ref="themeBtnRef"
          data-ripple
        >
          <component :is="themeIcon" />
          <span class="app-btn-label">{{ t('settings.theme.label') }}</span>
        </button>
        <button
          class="app-btn hdr-plate"
          type="button"
          :title="t('settings.language.label')"
          :aria-label="t('settings.language.label')"
          data-ripple
          @click="toggleLocale"
        >
          <span class="app-btn-value">{{ locale.toUpperCase() }}</span>
          <span class="app-btn-label">{{ t('settings.language.label') }}</span>
        </button>
        <a
          class="app-btn hdr-plate"
          href="/"
          :title="t('admin.nav.home')"
          :aria-label="t('admin.nav.home')"
          data-ripple
        >
          <PhHouse />
          <span class="app-btn-label">{{ t('admin.nav.home') }}</span>
        </a>
      </div>
      <!-- Телефонный триггер: одна плашка той же формы, что и всё остальное. -->
      <button
        class="app-btn hdr-plate app-act-trigger"
        type="button"
        :title="t('admin.access.actions')"
        :aria-label="t('admin.access.actions')"
        :aria-expanded="actionsOpen ? 'true' : 'false'"
        aria-controls="app-act-list"
        data-testid="header-actions-toggle"
        @click="toggleActions()"
      >
        <component :is="actionsOpen ? PhX : PhDotsThree" />
      </button>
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

.app-brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.app-brand-icon {
  width: 22px;
  height: 22px;
  color: var(--brand);
  flex-shrink: 0;
  transition: transform var(--transition);
}

/* ── Стеклянная шапка (`chrome`) — визуальный паритет с мокапом ──
   Только фон/хайрлайн/блюр и бренд-плашка: размеры бара (56px) и кнопок
   остаются прежними. Блюр здесь РАЗРЕШЁН — это хром (одна крупная
   поверхность), а не сетка/плитки, на которых `backdrop-filter` запрещён. */
.app-header--chrome {
  gap: 12px;
  padding: 0 16px;
  background: var(--glass-bg);
  border-bottom-color: var(--glass-border);
  -webkit-backdrop-filter: blur(var(--glass-blur));
  backdrop-filter: blur(var(--glass-blur));
}

.app-header--chrome .app-brand {
  gap: 10px;
  padding: 0;
  border-radius: var(--radius);
}

.app-header--chrome .app-brand:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

/* Плашка бренда 32px, как `.hd-mark` мокапа: янтарный глиф в стеклянном
   квадрате на `--accent-glow`. */
.app-header--chrome .app-brand-mark {
  width: 32px;
  height: 32px;
  border: 1px solid var(--glass-border-strong);
  border-radius: var(--radius);
  background: var(--accent-glow);
}

/* Подпись продукта — display-кегль мокапа. */
.app-header--chrome :deep(.brand-wordmark) {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.01em;
  line-height: 1.2;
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

/* The on state of the SFW switch: the SAME button, tinted. No new geometry, no
   new control shape — a pressed mode beside the theme toggle that also carries
   state. `--brand` resolves to the section's own colour (#6366f1 in mediavault,
   the only build that renders this button). */
.app-btn--on {
  border-color: color-mix(in srgb, var(--brand) 55%, var(--border));
  background: color-mix(in srgb, var(--brand) 18%, var(--surface2));
  color: var(--brand);
}

.app-btn--on:hover {
  border-color: var(--brand);
  background: color-mix(in srgb, var(--brand) 28%, var(--surface3));
  color: var(--brand);
}

.app-btn svg {
  width: 18px;
  height: 18px;
}

/* Подпись контрола: живёт в разметке всегда, но видна ТОЛЬКО в телефонном
   списке действий, где строка имеет место для слова. На десктопе плашка —
   иконка 32×32, и `display: none` держит её прежней. */
.app-btn-label {
  display: none;
}

/* Фокус на плашке: `:focus-visible` рисуется по границе самой плашки, поэтому
   одинаково читается на иконке, на слове RU и на триггере ⋯. */
.app-btn:focus-visible,
.app-nav :deep(a):focus-visible,
.app-header :deep(.hdr-plate):focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}

/* ── Группа действий ────────────────────────────────────────────────────────
   Десктоп: `display: contents` — дети `.app-act-list` остаются flex-элементами
   `.app-actions` с прежним gap/порядком, а триггер не отрисован вовсе. Выше
   600px этот файл ведёт себя как до появления обёртки. */
.app-act-list {
  display: contents;
}

.app-act-trigger {
  display: none;
}

/* ── ТЕЛЕФОН: одна форма, 44×44 ─────────────────────────────────────────────
   Все контролы шапки — пункты навигации (класс `hdr-plate` из слота) и кнопки
   действий — получают ОДИН рецепт: 44×44, 1px `--border`, `--surface2`,
   `--radius`, иконка 18. Размер взят из 44px-минимума тач-цели, который в этом
   дереве уже держат `.admin-nav-item` / `.cm-nav-item` / `.st-btn`.

   Специфичность 0,3,0 (`.app-header` + контейнер + класс) намеренно выше
   собственных правил слотов: `.mv-nav-link` (0,2,0, padding 7/12, без рамки) и
   `.cm-nav-item`, приезжающих отдельным чанком ПОЗЖЕ этого файла. Тот же
   приём — «класс оболочки ради специфичности» — записан в
   `content-mgmt/ContentMgmtApp.vue`. */
@media (max-width: 599.98px) {
  .app-header {
    gap: 6px;
    padding: 0 8px;
    /* Список действий обязан перекрывать контент под шапкой, а контент у
       каждой сборки свой: у content-mgmt липкий хром — `--z-sticky: 150`,
       у галереи `.gv-chrome` — 1. Шапка встаёт над ними; модалки, лайтбокс и
       тосты остаются выше (у cm `--z-modal: 4000` … `--z-toast: 10000`), так
       что раскрытый список не спорит с диалогами. */
    position: relative;
    z-index: 250;
  }

  /* Бренд — не контрол, а подпись продукта (пасхалка), поэтому плашки у него
     нет: владелец просил «убрать выделение» ровно за это (ContentMgmtApp.vue).
     Но hit-area 44×44 остаётся. */
  .app-header .app-brand {
    gap: 6px;
    padding: 0 2px;
    min-width: 44px;
    min-height: 44px;
    justify-content: center;
  }

  .app-header .app-nav {
    gap: 4px;
    margin-left: 4px;
  }

  .app-header .app-actions {
    gap: 6px;
    position: relative;
  }

  .app-header .app-nav :deep(.hdr-plate),
  .app-header .app-actions :deep(.hdr-plate) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0;
    width: 44px;
    height: 44px;
    min-width: 44px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface2);
    color: var(--text2);
    overflow: hidden; /* чернила ripple не выходят за плашку */
  }

  .app-nav :deep(.hdr-plate) svg,
  .app-actions :deep(.hdr-plate) svg {
    width: 20px;
    height: 20px;
  }

  /* Список действий закрыт — виден только триггер. */
  .app-act-list {
    display: none;
  }

  .app-act-trigger {
    display: inline-flex;
  }

  .app-act-list--open {
    display: flex;
    flex-direction: column;
    gap: 6px;
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 208px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 10px 28px rgb(0 0 0 / 35%);
  }

  /* В раскрытом списке та же плашка становится строкой: та же рамка, та же
     заливка, тот же радиус — меняется только длина. Подпись показывается. */
  .app-actions :deep(.app-act-list--open .hdr-plate) {
    width: 100%;
    min-width: 0;
    height: 44px;
    justify-content: flex-start;
    gap: 12px;
    padding: 0 12px;
  }

  /* Слот #actions (content-mgmt: `SfwToggle`) приезжает своим классом
     `.cm-theme-btn`, а не плашкой — в списке он тоже обязан стать строкой
     ТОЙ ЖЕ плашки: та же рамка, та же заливка, тот же радиус. */
  .app-actions :deep(.app-act-list--open > *) {
    width: 100%;
    min-width: 0;
    height: 44px;
    justify-content: flex-start;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface2);
    color: var(--text2);
  }

  .app-btn-label {
    display: inline;
    font-size: 14px;
    font-weight: 500;
    white-space: nowrap;
  }

  .app-btn-value {
    font-size: 13px;
    font-weight: 700;
    min-width: 24px;
    text-align: center;
  }
}

/* ── ТЕЛЕФОН: шапка обязана влезать в 360px ────────────────────────────────
   Measured at 360×640 (Playwright, Firefox): `header.app-header` reported
   `scrollWidth` 372 against a 360 viewport — a 12px horizontal overflow on EVERY
   page, reproduced on `/comics` too, so it is the shell, not the wall. The
   wordmark alone is 112 of those pixels and the brand plate is decorative next to
   the mark; hiding it below 480 frees far more than the 12px needed without
   touching the nav or the action buttons. Gaps and padding come from the same
   4/8/12 ladder as the rest of the header. */
/* `.app-header` WITHOUT the `--chrome` qualifier: the gallery's header carries
   the plain class (`headerClass: "app-header"` measured at 360×640), so a rule
   scoped to `--chrome` fixed nothing there and the 12px overflow survived the
   first attempt. */
@media (max-width: 480px) {
  .app-header {
    gap: 8px;
    padding: 0 10px;
  }

  .app-header .app-brand {
    gap: 0;
  }

  .app-header :deep(.brand-wordmark) {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .app-brand-fx--spin,
  .app-brand-fx--fall {
    animation: none;
  }
}

</style>
