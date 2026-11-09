<script setup lang="ts">
/**
 * SettingsDropdown — кастомный select уровня M3 Prismatic.
 * Заменяет нативный <select> (колхозный) на компонент с
 * role="combobox"/"listbox", click-outside-закрытием, клавиатурной
 * навигацией (ArrowDown/ArrowUp/Enter/Escape/Home/End) и spring-появлением
 * меню через motion-v.
 *
 * ГЕЙТ (A4, 2026-11-09): до этой правки заявление «все анимации гейтятся
 * prefers-reduced-motion» было верно ТОЛЬКО для CSS-переходов — spring меню
 * шёл из motion-v, у которого дефолт `reducedMotion: 'never'`, и `scrollIntoView`
 * в JS вообще не спрашивал. Теперь: `useReducedMotion()` гасит spring
 * (`{duration: 0}` + `initial: false`), скролл получает `behavior: 'auto'`,
 * а `MotionConfig` строкой выше (SettingsApp) закрывает позиционные ключи.
 */
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { motion, AnimatePresence, useReducedMotion } from 'motion-v'
import { PhCaretDown, PhCheck } from '@phosphor-icons/vue'

interface Option {
  value: string
  label: string
}

const props = defineProps<{
  id?: string
  modelValue: string
  label?: string
  options: Option[]
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change'): void
}>()

const open = ref(false)
const rootEl = ref<HTMLElement | null>(null)
const optEls = ref<HTMLElement[]>([])

const selected = computed(() => props.options.find((o) => o.value === props.modelValue) ?? null)

/* motion-v's default is `reducedMotion: 'never'`; without this branch the menu
   spring would play for a reader who asked for none (opacity is not a
   positional key, so `MotionConfig reduced-motion="user"` alone still fades). */
const reduceMotion = useReducedMotion()

const menuMotion = computed(() =>
  reduceMotion.value
    ? {
        initial: false as const,
        animate: { opacity: 1, y: 0, scale: 1 },
        transition: { duration: 0 },
      }
    : {
        initial: { opacity: 0, y: -8, scale: 0.98 },
        animate: { opacity: 1, y: 0, scale: 1 },
        transition: { type: 'spring' as const, stiffness: 420, damping: 30 },
      },
)

const menuExit = computed(() =>
  reduceMotion.value ? undefined : { opacity: 0, y: -6, scale: 0.98 },
)

const activeIndex = ref(0)
/** Индекс активной опции при открытии — текущая выбранная. */
function indexOfCurrent(): number {
  const i = props.options.findIndex((o) => o.value === props.modelValue)
  return i >= 0 ? i : 0
}

function selectValue(v: string): void {
  if (v === props.modelValue) return
  emit('update:modelValue', v)
  emit('change')
}

function onTriggerClick(): void {
  open.value = !open.value
  if (open.value) activeIndex.value = indexOfCurrent()
}

function onOptionClick(o: Option): void {
  selectValue(o.value)
  open.value = false
}

function onTriggerKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
    e.preventDefault()
    open.value = true
    activeIndex.value = indexOfCurrent()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    open.value = true
    activeIndex.value = indexOfCurrent()
  } else if (e.key === 'Escape') {
    open.value = false
  }
}

function onListboxKeydown(e: KeyboardEvent): void {
  const n = props.options.length
  if (n === 0) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % n
    scrollActiveIntoView()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + n) % n
    scrollActiveIntoView()
  } else if (e.key === 'Home') {
    e.preventDefault()
    activeIndex.value = 0
    scrollActiveIntoView()
  } else if (e.key === 'End') {
    e.preventDefault()
    activeIndex.value = n - 1
    scrollActiveIntoView()
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    const o = props.options[activeIndex.value]
    if (o) selectValue(o.value)
    open.value = false
  } else if (e.key === 'Escape' || e.key === 'Tab') {
    open.value = false
  }
}

function scrollActiveIntoView(): void {
  // wait a tick for the active index to be applied by Vue
  requestAnimationFrame(() => {
    optEls.value[activeIndex.value]?.scrollIntoView({
      block: 'nearest',
      // `behavior` is the only thing here a reduced-motion reader can feel.
      behavior: reduceMotion.value ? 'auto' : 'smooth',
    })
  })
}

/** Click outside → закрыть. */
function onDocPointerDown(e: PointerEvent): void {
  if (open.value && rootEl.value && !rootEl.value.contains(e.target as Node)) {
    open.value = false
  }
}

onMounted(() => document.addEventListener('pointerdown', onDocPointerDown, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocPointerDown, true))
</script>

<template>
  <div ref="rootEl" class="st-dd">
    <slot name="trigger" />
    <button
      :id="id"
      type="button"
      class="st-dd-trigger"
      :class="{ 'st-dd-trigger--open': open }"
      role="combobox"
      :aria-haspopup="'listbox'"
      :aria-expanded="open"
      :aria-label="label"
      @click="onTriggerClick"
      @keydown="onTriggerKeydown"
    >
      <span class="st-dd-value">{{ selected?.label ?? '' }}</span>
      <PhCaretDown :size="15" :weight="'bold'" class="st-dd-chevron" :class="{ 'st-dd-chevron--open': open }" />
    </button>

    <AnimatePresence>
      <motion.ul
        v-if="open"
        ref="listboxEl"
        class="st-dd-menu"
        role="listbox"
        :aria-label="label"
        :style="{ '--dd-accent': 'var(--sec-accent, var(--accent-settings, #38bdf8))' }"
        v-bind="menuMotion"
        :exit="menuExit"
        @keydown="onListboxKeydown"
      >
        <!-- `st-dd-opt` MUST be a static class: the base block at the bottom of
             this file (padding / flex / colour / pointer / radius) hangs off it,
             while the `--active` / `--selected` modifiers only ever restate the
             background. Without it the base rule matched nothing at all, so every
             option rendered as an unstyled 0-padding <li> that ignored its own
             `:hover` state as well. -->
        <li
          v-for="(o, i) in options"
          :key="o.value"
          ref="optEls"
          class="st-dd-opt"
          role="option"
          :aria-selected="o.value === modelValue"
          :class="{ 'st-dd-opt--active': i === activeIndex, 'st-dd-opt--selected': o.value === modelValue }"
          @click="onOptionClick(o)"
          @pointerenter="activeIndex = i"
          @mousedown.prevent
        >
          <span class="st-dd-opt-label">{{ o.label }}</span>
          <PhCheck
            v-if="o.value === modelValue"
            :size="15"
            :weight="'bold'"
            class="st-dd-opt-check"
          />
        </li>
      </motion.ul>
    </AnimatePresence>
  </div>
</template>

<style scoped>
/* ─── Root ─── */
.st-dd {
  position: relative;
  width: 100%;
  z-index: 2;
}

/* ─── Trigger — M3 Outlined Field ─── */
.st-dd-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  padding: 10px 14px;
  background: var(--st-surface, var(--st-bg));
  border: 1px solid var(--st-border);
  border-radius: var(--radius, 8px);
  color: var(--st-text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
  text-align: left;
}
.st-dd-trigger:hover {
  border-color: color-mix(in srgb, var(--st-text) 30%, var(--st-border));
}
.st-dd-trigger:focus-visible {
  outline: none;
  border-color: var(--sec-accent, var(--accent-settings, #38bdf8));
  box-shadow: 0 0 0 1px var(--sec-accent, var(--accent-settings, #38bdf8));
}
.st-dd-trigger--open {
  border-color: var(--sec-accent, var(--accent-settings, #38bdf8));
  box-shadow: 0 0 0 1px var(--sec-accent, var(--accent-settings, #38bdf8));
}
.st-dd-trigger:disabled { opacity: 0.55; cursor: not-allowed; }

/* ─── Value text ─── */
.st-dd-value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ─── Chevron ─── */
.st-dd-chevron {
  flex: none;
  color: var(--st-text2);
  transition: transform 0.2s var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}
.st-dd-chevron--open {
  transform: rotate(180deg);
}

/* ─── Menu — M3 Elevated Dropdown Surface ─── */
.st-dd-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 30;
  margin: 0;
  padding: 4px;
  list-style: none;
  background: var(--st-surface2);
  border: 1px solid var(--st-border);
  border-radius: 12px;
  box-shadow:
    0px 1px 2px rgba(0, 0, 0, 0.3),
    0px 1px 3px 1px rgba(0, 0, 0, 0.15);
  max-height: 220px;
  overflow-y: auto;
}
.st-dd-menu::-webkit-scrollbar { width: 4px; }
.st-dd-menu::-webkit-scrollbar-track { background: transparent; }
.st-dd-menu::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--st-text) 20%, transparent);
  border-radius: 2px;
}

/* ─── Options — M3 Menu Items ─── */
.st-dd-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  color: var(--st-text);
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.12s ease;
}
.st-dd-opt:hover {
  background: color-mix(in srgb, var(--dd-accent, var(--sec-accent, var(--accent-settings, #38bdf8))) 8%, transparent);
}
.st-dd-opt--active {
  background: color-mix(in srgb, var(--dd-accent, var(--sec-accent, var(--accent-settings, #38bdf8))) 12%, transparent);
}
.st-dd-opt--selected {
  font-weight: 500;
  color: var(--sec-accent, var(--accent-settings, #38bdf8));
}
.st-dd-opt-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.st-dd-opt-check {
  flex: none;
  color: var(--sec-accent, var(--accent-settings, #38bdf8));
}

@media (prefers-reduced-motion: reduce) {
  .st-dd-chevron,
  .st-dd-trigger,
  .st-dd-opt { transition: none; }
}
</style>
