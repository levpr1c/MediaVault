<script setup lang="ts">
/**
 * CatalogDropdown — the comics catalogue's custom select.
 *
 * The owner asked for the on-page dropdown menus the rest of the product uses
 * instead of native `<select>` pickers. This is a select-only combobox in the
 * same ARIA shape as `settings/SettingsDropdown.vue`:
 *
 *   · trigger = button[role="combobox"] with `aria-haspopup="listbox"`,
 *     `aria-expanded`, `aria-controls` (only while the listbox exists) and
 *     `aria-activedescendant` naming the keyboard-active option;
 *   · popup = `ul[role="listbox"]` with `li[role="option"][aria-selected]`;
 *   · keyboard: Enter/Space/ArrowDown/ArrowUp open, Arrow keys/Home/End move,
 *     Enter/Space select, Escape closes, Tab closes without trapping, first-letter
 *     typeahead jumps;
 *   · pointer: click toggles/selects, click-outside (capture pointerdown) closes;
 *   · motion: the menu's spring comes from motion-v and is disabled wholesale by
 *     `useReducedMotion()` (motion-v defaults to `reducedMotion: 'never'`, so a
 *     CSS gate alone cannot reach it).
 *
 * Painted in the Obsidian palette with fallbacks — `.cc-stack` supplies the
 * `--ob-*` tokens on the comics route, and the literals keep the control legible
 * outside that scope (e.g. a unit mount with no theme attribute).
 */
import { computed, onBeforeUnmount, onMounted, ref, useId, type Component } from 'vue'
import { AnimatePresence, motion, useReducedMotion } from 'motion-v'
import { PhCaretDown, PhCheck } from '@phosphor-icons/vue'

interface DropdownOption {
  value: string
  label: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: readonly DropdownOption[]
    /** Accessible name of the control (e.g. "Language"). */
    label: string
    /** Optional leading icon, a Phosphor component. */
    icon?: Component
    /** Align the popup to the trigger's end edge (right column on a phone). */
    align?: 'start' | 'end'
    /** Stable hook for tests; also mirrored on `data-testid`. */
    testId?: string
  }>(),
  { icon: undefined, align: 'start', testId: undefined },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const open = ref(false)
const rootEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLButtonElement | null>(null)
const activeIndex = ref(0)

const uid = useId()
const listboxId = `cc-listbox-${uid}`

const selected = computed<DropdownOption | null>(
  () => props.options.find((option) => option.value === props.modelValue) ?? null,
)

/* motion-v's default is `reducedMotion: 'never'`; without this branch the menu
   spring would play for a reader who asked for none (opacity is not a positional
   key, so `MotionConfig` alone still fades). */
const reduceMotion = useReducedMotion()

const menuMotion = computed(() =>
  reduceMotion.value
    ? {
        initial: false as const,
        animate: { opacity: 1, y: 0, scale: 1 },
        transition: { duration: 0 },
      }
    : {
        initial: { opacity: 0, y: -6, scale: 0.98 },
        animate: { opacity: 1, y: 0, scale: 1 },
        transition: { type: 'spring' as const, stiffness: 420, damping: 30 },
      },
)

const menuExit = computed(() =>
  reduceMotion.value ? undefined : { opacity: 0, y: -4, scale: 0.98 },
)

function optionId(index: number): string {
  return `cc-option-${uid}-${index}`
}

function indexOfCurrent(): number {
  const index = props.options.findIndex((option) => option.value === props.modelValue)
  return index >= 0 ? index : 0
}

function openMenu(direction: 1 | -1 = 1): void {
  if (props.options.length === 0) return
  const current = props.options.findIndex((option) => option.value === props.modelValue)
  if (current >= 0) activeIndex.value = current
  else activeIndex.value = direction === -1 ? props.options.length - 1 : 0
  open.value = true
}

function closeMenu(): void {
  open.value = false
}

function toggle(): void {
  if (open.value) closeMenu()
  else openMenu()
}

function moveActive(delta: number): void {
  const count = props.options.length
  if (count === 0) return
  activeIndex.value = (activeIndex.value + delta + count) % count
}

function choose(option: DropdownOption): void {
  if (option.value !== props.modelValue) {
    emit('update:modelValue', option.value)
    emit('change', option.value)
  }
  closeMenu()
}

function chooseActive(): void {
  const option = props.options[activeIndex.value]
  if (option) choose(option)
  else closeMenu()
}

function typeahead(char: string): void {
  const count = props.options.length
  if (count === 0) return
  const needle = char.toLowerCase()
  const start = open.value ? activeIndex.value + 1 : 0
  for (let offset = 0; offset < count; offset += 1) {
    const index = (start + offset) % count
    const option = props.options[index]
    if (option && option.label.toLowerCase().startsWith(needle)) {
      activeIndex.value = index
      open.value = true
      return
    }
  }
}

function onTriggerKeydown(event: KeyboardEvent): void {
  const key = event.key

  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) {
      openMenu(key === 'ArrowUp' ? -1 : 1)
    } else {
      moveActive(key === 'ArrowDown' ? 1 : -1)
    }
    return
  }

  if (key === 'Enter' || key === ' ') {
    event.preventDefault()
    if (!open.value) openMenu()
    else chooseActive()
    return
  }

  if (key === 'Escape') {
    if (!open.value) return
    event.preventDefault()
    closeMenu()
    triggerEl.value?.focus({ preventScroll: true })
    return
  }

  if (key === 'Tab') {
    if (open.value) closeMenu()
    return
  }

  if (open.value && key === 'Home') {
    event.preventDefault()
    activeIndex.value = 0
    return
  }

  if (open.value && key === 'End') {
    event.preventDefault()
    activeIndex.value = Math.max(0, props.options.length - 1)
    return
  }

  if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    typeahead(key)
  }
}

function onDocPointerDown(event: PointerEvent): void {
  if (!open.value) return
  const root = rootEl.value
  if (root && event.target instanceof Node && root.contains(event.target)) return
  closeMenu()
}

onMounted(() => document.addEventListener('pointerdown', onDocPointerDown, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocPointerDown, true))
</script>

<template>
  <div
    ref="rootEl"
    class="cc-dd"
    :data-open="open ? 'true' : 'false'"
    :data-align="align"
    :data-testid="testId"
  >
    <button
      ref="triggerEl"
      type="button"
      class="cc-dd__trigger"
      :class="{ 'cc-dd__trigger--open': open }"
      role="combobox"
      aria-haspopup="listbox"
      :aria-label="label"
      :title="selected ? `${label}: ${selected.label}` : label"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="open ? listboxId : undefined"
      :aria-activedescendant="open && options.length > 0 ? optionId(activeIndex) : undefined"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <component
        :is="icon"
        v-if="icon"
        :size="14"
        class="cc-dd__icon"
        aria-hidden="true"
        focusable="false"
      />
      <span class="cc-dd__value">{{ selected?.label ?? '' }}</span>
      <PhCaretDown
        :size="12"
        class="cc-dd__caret"
        :class="{ 'cc-dd__caret--open': open }"
        aria-hidden="true"
        focusable="false"
      />
    </button>

    <AnimatePresence>
      <motion.ul
        v-if="open"
        :id="listboxId"
        class="cc-dd__menu"
        role="listbox"
        :aria-label="label"
        v-bind="menuMotion"
        :exit="menuExit"
      >
        <li
          v-for="(option, index) in options"
          :id="optionId(index)"
          :key="option.value"
          class="cc-dd__option"
          :class="{
            'cc-dd__option--active': index === activeIndex,
            'cc-dd__option--selected': option.value === modelValue,
          }"
          role="option"
          :aria-selected="option.value === modelValue ? 'true' : 'false'"
          @click="choose(option)"
          @pointerenter="activeIndex = index"
          @mousedown.prevent
        >
          <span class="cc-dd__option-label">{{ option.label }}</span>
          <PhCheck
            v-if="option.value === modelValue"
            :size="14"
            weight="bold"
            class="cc-dd__check"
            aria-hidden="true"
            focusable="false"
          />
        </li>
      </motion.ul>
    </AnimatePresence>
  </div>
</template>

<style scoped>
.cc-dd {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  min-width: 0;
  z-index: 5;
}

.cc-dd__trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 40px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--ob-rule, #3b3f46);
  border-radius: 8px;
  background: var(--ob-ground, #050506);
  color: var(--ob-ink, #d8dbe0);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.cc-dd__trigger:hover {
  border-color: var(--ob-muted, #8a8f98);
  color: var(--ob-ink-bright, #f2f4f6);
}

.cc-dd__trigger--open,
.cc-dd__trigger:focus-visible {
  border-color: var(--ob-focus, #d8dbe0);
  outline: 2px solid var(--ob-focus, #d8dbe0);
  outline-offset: 2px;
  transition: none;
}

.cc-dd__icon {
  flex: none;
  color: var(--ob-muted, #8a8f98);
}

.cc-dd__value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}

.cc-dd__caret {
  flex: none;
  color: var(--ob-muted, #8a8f98);
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}

.cc-dd__caret--open {
  transform: rotate(180deg);
}

/* The menu is opaque (it sits over covers), square-ish 8px, 1px Obsidian
   hairline — the same surface language as the chrome card. */
.cc-dd__menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 40;
  min-width: 100%;
  width: max-content;
  max-width: min(260px, 80vw);
  margin: 0;
  padding: 4px;
  list-style: none;
  border: 1px solid var(--ob-rule, #3b3f46);
  border-radius: 8px;
  background: var(--ob-well, #17191d);
  box-shadow: 0 4px 12px var(--ob-shadow, rgba(0, 0, 0, 0.65));
}

.cc-dd[data-align='end'] .cc-dd__menu {
  left: auto;
  right: 0;
}

.cc-dd__option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 4px;
  color: var(--ob-ink, #d8dbe0);
  font-size: 13px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.cc-dd__option--active {
  background: var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
}

@media (hover: hover) {
  .cc-dd__option:hover {
    background: var(--ob-accent-wash, rgba(216, 219, 224, 0.12));
  }
}

.cc-dd__option--selected {
  color: var(--ob-ink-bright, #f2f4f6);
  font-weight: 600;
}

.cc-dd__option-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cc-dd__check {
  flex: none;
  color: var(--ob-accent, #d8dbe0);
}

@media (max-width: 599.98px) {
  .cc-dd__trigger {
    min-height: 44px;
    font-size: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cc-dd__trigger,
  .cc-dd__caret,
  .cc-dd__option {
    transition: none;
  }
}
</style>
