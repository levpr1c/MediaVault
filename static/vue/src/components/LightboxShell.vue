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
  /**
   * `document.fullscreenElement` exists — i.e. the reader is in the FULLSCREEN
   * viewer. READ IT AS STATE, NOT AS A GATE: until 2026-11-25 the whole map was
   * switched off unless this was true, and that is exactly what the owner hit —
   * «Когда я открываю на весь картинку, у меня не работает ни плюс, ни минус, ни
   * стрелочки». The map now runs in the window and in fullscreen alike. The
   * prop stays declared because the host passes it on every render and the
   * suites read the map in both states with it; it no longer gates anything.
   */
  isFullscreen: boolean
  /**
   * The type-ahead buffer, as text. NON-EMPTY means the reader is in the middle
   * of spelling a tag, and in that state this component gives the keyboard to
   * the buffer: only Esc (clear), Enter (apply), Backspace (edit) and Tab (focus
   * trap) do anything at all. See the precedence block in `onKeydown`.
   */
  typeBuffer: string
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
  /**
   * NO KEY MAPS TO THIS SINCE 2026-11-22: `s` feeds the type-ahead now, and the
   * slideshow lives on its toolbar button. Declared (and wired to
   * `toggleSlideshow` in `Lightbox.vue`) so the one assertion that `s` does NOT
   * start a slideshow can keep naming the event it must not emit.
   */
  'toggle-slideshow': []
  'toggle-fullscreen': []
  'go-first': []
  'go-last': []
  'escape': []
  'toggle-help': []
  'video-toggle-play': []
  'type-append': [char: string]
  'type-backspace': []
  'type-clear': []
  'type-commit': []
  'zoom-pan': [direction: 'left' | 'right' | 'up' | 'down', step: number]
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

/**
 * ── WHAT MAY BE TYPED INTO THE TYPE-AHEAD BUFFER ────────────────────────────
 * A single character, unmodified by ctrl/meta/alt, that is not one of the
 * punctuation keys the map owns in every state: `?` (shortcuts help) and
 * `+`/`=` (zoom in). Everything else — letters, digits, `_`, `:`, `.`, `-` —
 * belongs to a tag name: the corpus is rule34/danbooru shaped, so `1girl`,
 * `hatsune_miku`, `re:zero`, `sci-fi` all have to be spellable, and UPPERCASE
 * has to be spellable too (the match itself is case-insensitive, but a reader
 * typing «Naruto» must not be blocked).
 *
 * Shift is therefore NOT a disqualifier (uppercase and `_` are shift+`-`), while
 * ctrl/meta/alt are, so browser shortcuts keep working. Space is not text: a
 * type-ahead is one tag, and Space is the video pause key in every mode.
 */
const RESERVED_PRINTABLE = new Set(['?', '+', '='])

function isTypeableChar(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  // Named keys (`ArrowDown`, `PageUp`, `Enter`, `Backspace`, `Tab`, `Escape`, …)
  // and dead keys are longer than one character; multi-code-point keys are emoji.
  if (e.key.length !== 1) return false
  if (e.key === ' ') return false
  return !RESERVED_PRINTABLE.has(e.key)
}

/**
 * ── THE PRECEDENCE (owner, 2026-11-22; amended 2026-11-25) ──────────────────
 * Two owner rulings, in their own words: «Arrow keys must NOT steal from the
 * type-ahead», and — after a pass shipped that read the older «клавиатура только
 * в полноэкранном режиме» as a switch on the whole map — «почему у меня не
 * работают стрелочки? Не работает увеличение, уменьшение … ни плюс, ни минус, ни
 * стрелочки». The map therefore runs in the WINDOW and in FULLSCREEN alike, and
 * the rule, in order, is:
 *
 *   1. TAB — the focus trap, always. It is how a keyboard user leaves the tag
 *      input or reaches the close button, and it is the one key that cannot
 *      lose the reader's place in a word.
 *   2. A TEXT FIELD owns its own keystrokes (the tag editor, the panel's
 *      autocomplete). Unchanged.
 *   3. ESC — clears a half-spelled word when there is one, otherwise the map's
 *      own dispatch (zoom out → close the help sheet → close the viewer). In
 *      real fullscreen the UA claims Escape and this never sees it; that is
 *      the browser's call and the parent does not fight it.
 *   4. `+`/`=` ALWAYS ZOOM IN, buffer or no buffer: no booru tag contains `+`,
 *      so the buffer cannot lose a character it could ever have matched.
 *      `-`/`_` and `0` are more delicate — `sci-fi` and `0_0` are tags a
 *      reader really may spell — so they are MAP KEYS ON A FRESH PRESS (empty
 *      buffer: zoom out / reset zoom) and TEXT while a word is already open.
 *      That is the precedence chosen for the owner's case: he presses `-` with
 *      nothing typed and expects the photograph to shrink, not a «-» to appear
 *      on it; the type-ahead still finishes `sci-fi`, because the `s`, `c`, `i`
 *      that open the word already took the keyboard.
 *   5. THE BUFFER, WHEN IT IS NON-EMPTY, OWNS THE REST OF THE KEYBOARD. Esc
 *      clears it, Enter applies the best match, Backspace edits it, and every
 *      other key is swallowed — arrows, PageUp/PageDown, Space, all of it.
 *      While a tag is half-spelled no key may navigate away, because a
 *      navigation would leave the reader on a different photo with a buffer
 *      that describes the previous one.
 *   6. ZOOMED — the pan/zoom map: all four arrows and the legacy W/A/S/D pan,
 *      PageUp/PageDown still change the file. Typing is off here on purpose:
 *      W/A/S/D are pan aliases and a zoomed reader is inspecting pixels, not
 *      spelling tag names.
 *   7. UNZOOMED — arrows/PageUp/PageDown navigate, Home/End jump, Space pauses
 *      video, `?` opens the help sheet, Shift+F toggles fullscreen, and any
 *      remaining printable key feeds the buffer.
 *
 * Shift+F, NOT `f`: bare letters belong to the type-ahead (`futanari`,
 * `footjob`), which is why `s`/`a`/`d`/`w` were given up in 2026-11-22 as well.
 * A modified F is the one form a tag can never contain.
 *
 * ARROWS AND PAGE KEYS ARE `preventDefault`ed IN EVERY STATE above — measured
 * defect: with the map gated off, the browser's default action won and the
 * gallery scrolled behind the open viewer.
 *
 * ONE PLATFORM CAVEAT, MEASURED: in fullscreen the browser itself claims Escape
 * to LEAVE fullscreen and (in Firefox) does not deliver the keydown at all —
 * observed in a real window, where Esc over a live buffer exited fullscreen and
 * left the word in place. That is not fixable from a script and it is not
 * silent: the word stays drawn on the photo, and the next Escape — now
 * windowed — clears it.
 */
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

  // Esc: a half-spelled word first, then the map's own dispatch.
  if (e.key === 'Escape') {
    e.preventDefault()
    if (props.typeBuffer !== '') emit('type-clear')
    else emit('escape')
    return
  }

  // The zoom trio, before the buffer gets a say (see rule 4 above).
  if (e.key === '+' || e.key === '=') { e.preventDefault(); emit('zoom-in'); return }
  const spelling = props.typeBuffer !== ''
  if (!spelling && (e.key === '-' || e.key === '_')) { e.preventDefault(); emit('zoom-out'); return }
  if (!spelling && e.key === '0') { e.preventDefault(); emit('zoom-reset'); return }

  if (spelling) {
    if (e.key === 'Enter') { e.preventDefault(); emit('type-commit'); return }
    if (e.key === 'Backspace') { e.preventDefault(); emit('type-backspace'); return }
    // More of the same word. The first key that OPENED the buffer goes through
    // the very same test, so a letter can never be spellable once and swallowed
    // after — that asymmetry is what made the first version of this branch type
    // exactly one character and then freeze.
    if (isTypeableChar(e)) { e.preventDefault(); emit('type-append', e.key); return }
    // Everything else is swallowed, deliberately: a key that fell through here
    // would either navigate away from a half-typed tag or edit the buffer in a
    // way the reader cannot see.
    e.preventDefault()
    return
  }

  if (e.key === '?') { e.preventDefault(); emit('toggle-help'); return }

  if (props.isZoomed) {
    /* Zoomed: pan + zoom. The legacy letters live HERE — the only place they
     * cannot collide with a tag being spelled.
     *
     * THE ARROWS SPLIT BY MODE, and that split is why this block is longer than
     * the recovered one. In the manga/gallery reader the arrows are the SPREAD
     * keys and they were re-bound to `prevSpread`/`nextSpread` after 67fe94b
     * (`Lightbox.test.ts` pins "manga, ArrowRight → nextSpread" INSIDE the zoom
     * overlay); taking them away to pan would leave a zoomed reader unable to
     * advance a spread at all, because PgUp/PgDn change the FILE there. So the
     * reader keeps its arrows and pans with WASD, while a single photo — where
     * the arrows have nothing else to do — pans with all eight keys, exactly as
     * recovered. */
    const PAN = 120
    const panKeys: Array<[string, 'left' | 'right' | 'up' | 'down']> = [
      ['a', 'left'], ['d', 'right'], ['w', 'up'], ['s', 'down'],
    ]
    if (props.mode === 'manga' || props.mode === 'gallery') {
      panKeys.push(['ArrowUp', 'up'], ['ArrowDown', 'down'])
      if (e.key === 'ArrowLeft') { e.preventDefault(); emit('navigate-prev'); return }
      if (e.key === 'ArrowRight') { e.preventDefault(); emit('navigate-next'); return }
    } else {
      panKeys.push(
        ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
        ['ArrowUp', 'up'], ['ArrowDown', 'down'],
      )
    }
    const lowered = e.key.length === 1 ? e.key.toLowerCase() : e.key
    for (const [key, direction] of panKeys) {
      if (lowered === key) { e.preventDefault(); emit('zoom-pan', direction, PAN); return }
    }
    if (e.key === 'PageUp') { e.preventDefault(); emit('navigate-prev'); return }
    if (e.key === 'PageDown') { e.preventDefault(); emit('navigate-next'); return }
    if (e.key === ' ') { e.preventDefault(); if (props.isVideo) emit('video-toggle-play'); return }
    if (e.shiftKey && e.key === 'F') { e.preventDefault(); emit('toggle-fullscreen'); return }
    // Not mapped while zoomed, but they must not scroll the page behind either.
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); return }
    return
  }
  // Unzoomed. `+`/`-`/`0`/`?` are already dispatched above, in every state.
  // Shift+F, not `f`: bare letters are the type-ahead's (see "THE PRECEDENCE").
  if (e.shiftKey && e.key === 'F') { e.preventDefault(); emit('toggle-fullscreen'); return }
  // Dispatch by mode
  if (props.mode === 'manga' || props.mode === 'gallery') {
    if (e.key === 'ArrowLeft') { e.preventDefault(); emit('navigate-prev'); return }
    if (e.key === 'ArrowRight') { e.preventDefault(); emit('navigate-next'); return }
    if (e.key === 'PageUp') { e.preventDefault(); emit('page-up'); return }
    if (e.key === 'PageDown') { e.preventDefault(); emit('page-down'); return }
    if (e.key === ' ') { e.preventDefault(); if (props.isVideo) emit('video-toggle-play'); return }
    if (e.key === 'Home') { e.preventDefault(); emit('go-first'); return }
    if (e.key === 'End') { e.preventDefault(); emit('go-last'); return }
    // Vertical arrows have nothing to do when unzoomed — but they must not
    // scroll the gallery behind the viewer either.
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); return }
    if (isTypeableChar(e)) { e.preventDefault(); emit('type-append', e.key); return }
    return
  }
  // Default mode
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); emit('navigate-prev'); return }
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); emit('navigate-next'); return }
  if (e.key === 'Home') { e.preventDefault(); emit('go-first'); return }
  if (e.key === 'End') { e.preventDefault(); emit('go-last'); return }
  if (e.key === ' ') { e.preventDefault(); if (props.isVideo) emit('video-toggle-play'); return }
  // Same as the reader branch: swallow the vertical arrows rather than scroll.
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); return }
  // Anything printable left belongs to the type-ahead, in ANY state.
  if (isTypeableChar(e)) { e.preventDefault(); emit('type-append', e.key); return }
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
