import { nextTick, onUnmounted, watch } from 'vue'

import { useOverlayHistory } from './useOverlayHistory'

/**
 * `useModalSurface` — ONE modality contract for every overlay on a screen.
 *
 * ── WHY THIS EXISTS BESIDE `ModalShell.vue` ─────────────────────────────────
 * `ModalShell.vue` is a LAYOUT (overlay + panel + optional Esc/scroll-lock) and
 * deliberately has none of the three things a modal must actually do: it does not
 * trap Tab, it does not make the page behind inert, and it does not put the
 * overlay in history. A native `<dialog>` gets the first two from the platform —
 * but only in a browser: happy-dom (the suite's DOM) implements `showModal()` as
 * `setAttribute('open', '')` and nothing else, so a test can never prove the trap
 * it relies on. This hook is the contract both surfaces call, so the behaviour is
 * stated once, testable by dispatching real `keydown`/`popstate` events, and true
 * with or without the platform's help:
 *
 *   * OPEN — `showModal()` when the box is a `<dialog>` (top layer, `::backdrop`,
 *     native Esc/focus restoration), an explicit `inert` on everything outside
 *     the overlay, the Tab trap, and one history marker (`useOverlayHistory`).
 *   * CLOSE — remove the inert attributes we added, close the dialog, restore
 *     focus to the trigger, and let `useOverlayHistory` consume its own entry so
 *     the next Back still does what the reader expects.
 *   * BACK — `popstate` closes through the same `close` callback and does NOT
 *     touch history again; that is `useOverlayHistory`'s contract, reused rather
 *     than re-implemented.
 *
 * ── TWO REFS, BECAUSE A DRAWER IS NOT A DIALOG BOX ──────────────────────────
 * `root` is the whole overlay (scrim included); `panel` is the dialog box whose
 * focusables the trap cycles. They are the same element for a `<dialog>` sheet.
 * For the drawer they are not: the scrim sits beside the card and must stay
 * clickable, so inert is applied from `root` outward and never to a child.
 *
 * ── INERT IS WALKED, NOT GUESSED ────────────────────────────────────────────
 * There is no named "wall" element to inert: the overlay lives inside the SPA
 * shell, and the background is every sibling along the path from the overlay to
 * `<body>`. The walk records what it touched (some siblings are already inert,
 * e.g. the wall mid-flight) so closing restores exactly the previous state.
 */

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true',
  )
}

/** A template ref, read-only — `useTemplateRef()`'s own type. */
type ElementRef = { readonly value: HTMLElement | null }

export interface ModalSurfaceOptions {
  /** Read live. `true` means the overlay is on screen and modal. */
  open: () => boolean
  /** Close through the owner's own setter — never toggles, see the call sites. */
  close: () => void
  /** The overlay's outermost element: the inert walk starts here. */
  root: ElementRef
  /** The dialog box the Tab ring is confined to. Defaults to `root`. */
  panel?: ElementRef
  /** Focus target on open. Falls back to `[autofocus]`, then the first focusable. */
  initialFocus?: () => HTMLElement | null
  /**
   * Read live. `true` means a nested modal (e.g. an inline Lightbox rendered
   * inside this surface) currently owns Escape/Tab, so this surface's keydown
   * handler must stay out of the way. Open/inert/dialog behaviour is unchanged;
   * focusin still accepts anything inside `panel` because the nested surface
   * lives in this subtree.
   */
  keysSuspended?: () => boolean
}

export function useModalSurface(options: ModalSurfaceOptions): void {
  const panelRef = options.panel ?? options.root

  let restoreFocus: HTMLElement | null = null
  /** Sibling → did it ALREADY carry `inert` before we touched it. */
  const touched = new Map<Element, boolean>()
  let listening = false

  function showDialog(root: HTMLElement): void {
    if (!(root instanceof HTMLDialogElement)) return
    if (typeof root.showModal !== 'function' || root.open) return
    try {
      root.showModal()
    } catch {
      // Engines that ship the element without the method, and documents where
      // the element is not connected yet: `open` is enough for our own trap,
      // inert and history to keep working.
      root.setAttribute('open', '')
    }
  }

  function hideDialog(root: HTMLElement): void {
    if (!(root instanceof HTMLDialogElement)) return
    if (typeof root.close !== 'function' || !root.open) return
    try {
      root.close()
    } catch {
      root.removeAttribute('open')
    }
  }

  function setInert(on: boolean): void {
    if (!on) {
      for (const [el, alreadyInert] of touched) {
        if (!alreadyInert) el.removeAttribute('inert')
      }
      touched.clear()
      return
    }
    if (touched.size > 0) return
    let node: Element | null = options.root.value
    while (node !== null && node.parentElement !== null && node.parentElement !== document.documentElement) {
      const parent: Element = node.parentElement
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node) continue
        touched.set(sibling, sibling.hasAttribute('inert'))
        sibling.setAttribute('inert', '')
      }
      node = parent
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!options.open()) return
    // A nested modal owns Escape and Tab while it is open: closing BOTH the
    // Lightbox and this dialog on one Escape press is the bug this gate fixes.
    // The listener stays attached (and the nested surface still never lets
    // focus leave its own boundary), we only stop handling the keys here.
    if (options.keysSuspended?.() === true) return
    if (event.key === 'Escape') {
      // Prevents the native `cancel` that would close the dialog behind the
      // owner's back, so the state and the element always land together.
      event.preventDefault()
      options.close()
      return
    }
    if (event.key !== 'Tab') return
    const panel = panelRef.value
    if (panel === null) return
    const items = focusables(panel)
    // Handled even with nothing to focus: letting Tab through would walk into
    // the background we just made inert.
    event.preventDefault()
    if (items.length === 0) {
      panel.focus?.({ preventScroll: true })
      return
    }
    const active = document.activeElement as HTMLElement | null
    const current = active === null ? -1 : items.indexOf(active)
    const next = event.shiftKey
      ? current <= 0 ? items.length - 1 : current - 1
      : current === items.length - 1 || current === -1 ? 0 : current + 1
    items[next]?.focus({ preventScroll: true })
  }

  /** Mouse, script or a stray `focus()` must not leave the dialog either. */
  function onFocusIn(event: FocusEvent): void {
    if (!options.open()) return
    const panel = panelRef.value
    if (panel === null) return
    if (event.target instanceof Node && panel.contains(event.target)) return
    focusables(panel)[0]?.focus({ preventScroll: true })
  }

  function listen(on: boolean): void {
    if (on && !listening) {
      document.addEventListener('keydown', onKeydown)
      document.addEventListener('focusin', onFocusIn)
      listening = true
      return
    }
    if (!on && listening) {
      document.removeEventListener('keydown', onKeydown)
      document.removeEventListener('focusin', onFocusIn)
      listening = false
    }
  }

  async function focusInitial(panel: HTMLElement): Promise<void> {
    // One tick, so a panel that renders in response to `open` is in the DOM and
    // the search field autofocus can find its target.
    await nextTick()
    const target =
      options.initialFocus?.() ??
      panel.querySelector<HTMLElement>('[autofocus]') ??
      focusables(panel)[0] ??
      panel
    target?.focus({ preventScroll: true })
  }

  watch(
    options.open,
    (isOpen) => {
      const root = options.root.value
      const panel = panelRef.value
      if (root === null || panel === null) return
      if (isOpen) {
        restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
        showDialog(root)
        setInert(true)
        listen(true)
        void focusInitial(panel)
        return
      }
      listen(false)
      setInert(false)
      hideDialog(root)
      const back = restoreFocus
      restoreFocus = null
      if (back !== null && back.isConnected) back.focus({ preventScroll: true })
    },
    { flush: 'post', immediate: true },
  )

  // One marker entry, Back closes, UI close consumes it. The contract is
  // `useOverlayHistory`'s; this hook only says WHICH surfaces use it.
  useOverlayHistory(options.open, options.close)

  onUnmounted(() => {
    listen(false)
    setInert(false)
    // Do not call the owner's `close()`: the overlay may be unmounting because
    // the ROUTE changed, and a write there would fight the navigation the reader
    // just made. Removing the element from the DOM leaves the top layer and the
    // marker entry behind, which is the trade `useOverlayHistory` already records.
  })
}
