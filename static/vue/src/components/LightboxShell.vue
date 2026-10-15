<script setup lang="ts">
/**
 * LightboxShell — Renderless keyboard + fullscreenchange handler + focus trap.
 *
 * This component renders NO DOM. It registers document-level event
 * listeners on mount and emits navigation/zoom/slideshow/escape events
 * to the parent Lightbox.vue. Escape is emitted (not handled) so the
 * parent can dispatch: zoom → exit zoom, fullscreen → ignore, else close.
 *
 * WHY THE TRAP RESOLVES THE OVERLAY BY ID AND NOT BY ref/slot:
 * the shell has no template and no slot (trailing comment below), so there
 * is no DOM node of its own to hand to `ref` and no subtree to scope a
 * `querySelector` to. The overlay is `<div :id="p + 'Overlay'">`
 * (Lightbox.vue:880-882) rendered through `<Teleport to="body">`
 * (Lightbox.vue:857), i.e. a body-level SIBLING of this component — which
 * is also why the container-based lookup would miss it. `prefix` is passed
 * in by the parent (Lightbox.vue:861) precisely so the overlay ID stays
 * derivable from the shell alone; this is the coupling that buys the trap.
 */
import { onMounted, onUnmounted, watch } from 'vue'

defineOptions({ name: 'LightboxShell' })

const props = defineProps<{
  isOpen: boolean
  prefix: string
  mode: 'manga' | 'gallery' | 'default'
  isVideo: boolean
  isZoomed: boolean
}>()

const emit = defineEmits<{
  'page-up': []
  'page-down': []
  'fullscreen-change': [isFullscreen: boolean]
  'navigate-prev': []
  'navigate-next': []
  'zoom-in': []
  'zoom-out': []
  'zoom-reset': []
  'toggle-slideshow': []
  'go-first': []
  'go-last': []
  'escape': []
  'toggle-help': []
  'video-toggle-play': []
}>()

/**
 * Every natively focusable element inside the overlay, plus anything that
 * opted into the tab order with a non-negative tabindex. There is currently
 * ZERO `tabindex` in the whole lightbox, so this is effectively "all the
 * buttons, links, the two range sliders and the tag input".
 */
const FOCUSABLE_SELECTOR =
  'a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'

/**
 * `range` is absent on purpose: the seek slider (LightboxToolbar.vue:183)
 * and the volume slider (:210) are the elements focus lands on once the trap
 * works, and the shortcuts they need — arrows, Space, `+`/`-`/`0`/`s` — are
 * emitted by the branches below. Treating every <input> as text entry (the
 * old guard) would swallow all of them and the sliders would only be
 * operable by mouse.
 */
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

function isTextEntry(target: HTMLElement): boolean {
  if (target.tagName === 'TEXTAREA') return true
  if (target.tagName !== 'INPUT') return false
  return TEXT_INPUT_TYPES.has(((target as HTMLInputElement).type || 'text').toLowerCase())
}

/**
 * "Not rendered" = no layout box at all. `display:none` and the `hidden`
 * attribute produce both a null offsetParent and zero client rects.
 * NOTE what this does NOT catch: `.lb-arrow` (Lightbox.vue:1173-1174) and
 * `.lb-toolbar-hidden` (:1182) hide with `opacity:0`, NOT `display:none`, so
 * their buttons stay laid out and stay in the tab ring. That is the same
 * state the browser's own tab order produces, and it is also how a keyboard
 * user reaches the arrows at all, so the trap deliberately does not try to
 * mirror the mouse-driven auto-hide timers.
 */
function isRendered(el: HTMLElement): boolean {
  return !(el.offsetParent === null && el.getClientRects().length === 0)
}

function focusableElements(): HTMLElement[] {
  const overlay = document.getElementById(`${props.prefix}Overlay`)
  if (!overlay) return []
  return Array.from(overlay.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isRendered)
}

function onKeydown(e: KeyboardEvent) {
  if (!props.isOpen) return
  // Tab trap. It MUST sit above the text-entry guard below: that guard only
  // existed because nothing was ever focused inside the overlay, and a Tab
  // branch placed after it would be dead code in exactly the case it exists
  // for (focus parked on the tag input). Focus is still allowed to LEAVE a
  // text field, just never to leave the overlay.
  if (e.key === 'Tab') {
    const items = focusableElements()
    // Handled even with nothing to focus: letting Tab through here would
    // drop focus onto the page behind the overlay.
    e.preventDefault()
    if (items.length === 0) return
    const current = items.indexOf(e.target as HTMLElement)
    const next = e.shiftKey
      ? current <= 0 ? items.length - 1 : current - 1
      : current === items.length - 1 ? 0 : current + 1
    items[next].focus()
    return
  }
  if (isTextEntry(e.target as HTMLElement)) return
  // Escape: emit to parent; parent handles zoom/fullscreen/close dispatch
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('escape')
    return
  }
  // Dispatch by mode
  if (props.mode === 'manga' || props.mode === 'gallery') {
    if (e.key === 'ArrowLeft') { e.preventDefault(); emit('navigate-prev'); return }
    if (e.key === 'ArrowRight') { e.preventDefault(); emit('navigate-next'); return }
    if (e.key === 'PageUp') { e.preventDefault(); emit('page-up'); return }
    if (e.key === 'PageDown') { e.preventDefault(); emit('page-down'); return }
    if (e.key === '+' || e.key === '=') { e.preventDefault(); emit('zoom-in'); return }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); emit('zoom-out'); return }
    if (e.key === '0') { e.preventDefault(); emit('zoom-reset'); return }
    if (e.key === ' ') { e.preventDefault(); if (props.isVideo) emit('video-toggle-play'); return }
    if (e.key === 'Home') { e.preventDefault(); emit('go-first'); return }
    if (e.key === 'End') { e.preventDefault(); emit('go-last'); return }
    if (e.key === '?' || e.key === '/') { e.preventDefault(); emit('toggle-help'); return }
    return
  }
  // Default mode
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); emit('navigate-prev'); return }
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); emit('navigate-next'); return }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); emit('zoom-in'); return }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); emit('zoom-out'); return }
  if (e.key === '0') { e.preventDefault(); emit('zoom-reset'); return }
  if (e.key === 's' || e.key === 'S') { e.preventDefault(); emit('toggle-slideshow'); return }
  if (e.key === 'Home') { e.preventDefault(); emit('go-first'); return }
  if (e.key === 'End') { e.preventDefault(); emit('go-last'); return }
  if (e.key === ' ' && props.isVideo) { e.preventDefault(); emit('video-toggle-play'); return }
  if (e.key === '?' || e.key === '/') { e.preventDefault(); emit('toggle-help'); return }
}

function onFullscreenChange() {
  emit('fullscreen-change', !!document.fullscreenElement)
}

let lastFocused: HTMLElement | null = null

/**
 * Focus capture/restore on a `watch`, NOT a patch inside `doClose()`.
 * There are four independent close paths and only one of them runs
 * Lightbox.vue's `doClose` (:651-672) — which emits only after a 200ms
 * `setTimeout` (:661) anyway. `window.Lb.close()` (mount.ts:146-148) and the
 * browser Back button (mount.ts:198-200) bypass it entirely. A watch on the
 * prop fires identically for all of them, including a close driven by the
 * parent, and it emits nothing — LightboxShell.test.ts asserts
 * `wrapper.emitted()` deep-equals `{}` across the open transition.
 */
watch(
  () => props.isOpen,
  (open, wasOpen) => {
    if (open && !wasOpen) {
      lastFocused = document.activeElement as HTMLElement | null
      return
    }
    if (!open && wasOpen) {
      const target = lastFocused
      lastFocused = null
      // The tile that opened the lightbox may have been re-rendered, removed
      // or unmounted by the gallery while it was open; restoring focus to a
      // detached node is a silent no-op that would strand focus on <body>.
      if (target && document.contains(target) && typeof target.focus === 'function') target.focus()
    }
  },
)

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
})
</script>

<!-- Renderless — no template, no DOM. -->
