/**
 * HOW MUCH WIDTH A SIDEBAR TOGGLE HANDS OVER — measured off the sidebar, never guessed.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
 * `useGridLayout` packs a SECOND wall for the width it would have if the panel were
 * toggled (`GridLayout.altPack`), so the flight can start on the click's own frame
 * instead of waiting 200-570 ms for the packer. That second pack needs one number:
 * how many pixels the column takes out of the row.
 *
 * The brief's rule for it is «сайдбар занимает известную ширину» — known, not
 * sniffed — and the mechanism that makes it known is the sidebar's own CSS:
 * `GallerySidebar.css` declares the column as `calc(260px + var(--gsb-inset))`, i.e.
 * the floating card's width plus the inset it floats by. This module reads that
 * contract off the DOM at the moment it is asked, and answers in the packer's units.
 *
 * ── WHY NOT `--gsb-column` ITSELF, AND WHY NOT THE STORE ─────────────────────
 * `--gsb-column` is the WRONG value to read: the collapsed rule sets it to `0px`, so
 * the one state where the widening pack matters most is the state where the variable
 * says zero. What is constant in BOTH states is the card — `GallerySidebar.css`
 * guarantees «the card's measured width is 260px on every frame of the flight, open
 * and collapsed» — plus `--gsb-inset`, which is declared on the same column and
 * inherited by the card. Summing those two is the OPEN column width whether the
 * panel is out or in, and it is the exact number the column's `width` animates to.
 *
 * The store's `sidebarOpen` is deliberately not consulted: it flips on the CLICK,
 * one frame before the column starts moving, so a pack derived from it would describe
 * the state the wall is about to leave rather than the one it is about to wear. Which
 * way the wall moves is read from the column's own CURRENT width instead — `0` means
 * a toggle widens it, anything else means it narrows.
 *
 * ── AND WHY IT IS TOTAL ─────────────────────────────────────────────────────
 * Every failure — no element (a route that has not mounted), no panel, the drawer
 * below 599.98px (`position: fixed`: collapsing it hands the wall NOTHING, so there
 * is no alternative pack at all), a browser with no layout engine — answers
 * `{ open: 0, now: 0 }`, which `useGridLayout` reads as «no alternative pack» and the
 * wall reads as «wait for the packer, as before».
 *
 * No `window.innerWidth`: the element is measured, exactly as the ban requires.
 */

/** The seam name `GalleryView.vue` promises for the sidebar. */
const SIDEBAR_SELECTOR = '[data-slot="sidebar"]'

/** The card inside the column, which is the one box whose width is constant. */
const PANEL_SELECTOR = '.gv-panel'

export interface SidebarColumn {
  /** Px the column takes in the row when the panel is OPEN. `0` = no column layout here. */
  readonly open: number
  /** Px the column takes in the row RIGHT NOW — `0` while it is collapsed. */
  readonly now: number
}

const NO_COLUMN: SidebarColumn = { open: 0, now: 0 }

/**
 * Measure the sidebar's column. Reads at most two rects and one computed style — call
 * it from a commit, not from a frame.
 */
export function sidebarColumn(): SidebarColumn {
  if (typeof document === 'undefined') return NO_COLUMN
  const column = document.querySelector<HTMLElement>(SIDEBAR_SELECTOR)
  if (column === null) return NO_COLUMN
  const columnStyle = getComputedStyle(column)
  // The drawer below 599.98px is `position: fixed` and takes no width in the row, so a
  // collapse there is a `translateX` on the card and the wall never sees it. Answering
  // `0` here is what keeps a pointless flight off a phone.
  if (columnStyle.position === 'fixed') return NO_COLUMN

  const panel = column.querySelector<HTMLElement>(PANEL_SELECTOR)
  const inset = Number.parseFloat(columnStyle.getPropertyValue('--gsb-inset')) || 0
  const panelWidth = panel?.getBoundingClientRect().width ?? 0
  const now = column.getBoundingClientRect().width
  // `panel + inset` is the open column in both states; the rect is the fallback for a
  // stylesheet that stopped publishing the variable, and for a panel that is briefly
  // unmeasurable mid-mount.
  const open = panelWidth + inset > 0 ? panelWidth + inset : now
  if (!Number.isFinite(open) || !Number.isFinite(now)) return NO_COLUMN
  return { open, now }
}

/**
 * Signed px between the width the wall has and the width it would have after a toggle:
 * `+open` while the panel is out (collapsing hands the wall the column back), `-open`
 * while it is in, and `0` when there is no column to hand over.
 *
 * This is the getter `useGridLayout` is given as `altWidthPx` — read once per commit,
 * so the panel's 160 ms transition cannot feed it a half-moved number.
 */
export function sidebarToggleDelta(): number {
  const column = sidebarColumn()
  if (!(column.open > 0)) return 0
  return column.now > 0 ? column.open : -column.open
}
