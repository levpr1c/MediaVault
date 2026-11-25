<script setup lang="ts">
// The chrome silhouette — the toolbar row and the top pager drawn as ONE filled shape.
//
// ── WHY A COMPONENT AT ALL ────────────────────────────────────────────────────
// The two rows are separate components and have to stay separate: the toolbar is six
// settings groups and the pager is navigation over one store, and neither knows
// anything about the other. What they now share is a SHAPE, and a shape cannot be
// assembled from two sibling boxes no matter how they are styled — which is the whole
// reason six previous attempts at this chrome failed (see `chrome-shape.ts`'s header).
//
// So the shape is a third thing, this component, and the two rows are its CONTENT laid
// over it exactly as `panel-notch.html:120-131` lays `.bar-content` over its own
// absolutely-positioned `<svg>`. The reference's arrangement is the one ported verbatim,
// and the alternative was rejected for a reason worth recording: the two seams are
// siblings in `.gv-main` today, and neither may be moved inside the other —
// `chrome-controls.spec.ts:81` asserts the toolbar is NOT a descendant of
// `.gv-pagination`, which is the contract that keeps a settings strip from inheriting a
// navigation landmark. A shared wrapper is the only arrangement that fuses them without
// nesting either inside the other.
//
// ── MEASURED, NOT ASSUMED ────────────────────────────────────────────────────
// Three numbers, and none of them is a literal:
//
//   * the PANEL's height is the toolbar row's own box. It was 38px when the toolbar
//     was a card and it is 41px now that the card is a path, because the owner asked
//     for the strip's own text 2px larger (`SettingsToolbar.css`'s 12px → 14px) and the
//     row's height follows its tallest control: 33 + 3 + 3 + the ring's 2 = 41. The 1px
//     ring is still load-bearing — drop it and this is 39 and every number below moves.
//   * the NOTCH's width is the pager's own box. Not the reference's 120px, which exists
//     to clear a 10px dot: this one has to clear a real pager, measured at 161px
//     compact and 442px expanded, and reading it off the content is what keeps the
//     notch gripping the pager in BOTH states of the `--gv-pager-wide` breakpoint
//     instead of one of them being a guess.
//   * the NOTCH's depth is then forced by the anatomy: the shoulder needs
//     `SHOULDER_DROP` of vertical room before the walls go straight, and the pager needs
//     its own measured height — so the depth is `SHOULDER_DROP + the pager's own height +
//     NOTCH_PAD_BOTTOM`, 54, measured off the rendered path at 1920 and at every width
//     below it. The corner radius is NOT a term: the arc curves inward, inside the depth
//     the pager already occupies, so paying it height was charging for a curve twice.
//     Anything less and `chrome-shape.ts` rescales `SHOULDER_DROP` and `CORNER` down to
//     fit, which is a correct shape and a different one from the one asked for.
//
// A `ResizeObserver` reads all of it — the pager's CARD as well as the frame around it,
// which is what the frame-width-only version got wrong — so the silhouette follows the
// pager across the compact/expanded breakpoint, across a page change that widens the
// window, and across a sidebar collapse, with no viewport listener — and, like every
// other measurement in this build, with no media query in JavaScript, of which the
// project permits exactly one (`use-hover-preview.spec.ts`).
//
// ── WHY THE SVG IS `pointer-events: none` AND THE CONTENT IS NOT ──────────────
// Ported from `panel-notch.html:44,64`. The silhouette is decoration over a moving
// background; the rows are nineteen controls and a pager. If the path took the press
// every one of them would be dead — the failure mode
// `scripts/verify-overlay-geometry.mjs` exists to catch, at five widths, for every
// control in the toolbar at its own centre.

// ── WHY THE NOTCH COLLAPSES, AND WHY IT IS NOT A `transition` ON `d` ─────────
// THE DEFECT. `GalleryPagination.vue` is `v-if="store.paginationVisible"`, so one
// page UNMOUNTS the pager. `read()` used to bail out when the pager's card was not
// in the DOM, which meant the LAST measured box stayed in `measured` forever: the
// outline went on drawing a 474 × 54 notch around a pager that no longer existed,
// and the toolbar's bottom edge wore an empty white tab. The fix is one line — an
// absent card measures ZERO — and the flight below is what makes it watchable
// rather than a jump.
//
// WHY THE NUMBERS MOVE AND THE PATH IS REBUILT. A path interpolates only between
// two paths with the SAME command sequence, and the closed shape is precisely the
// case where there is none: its `H` and `V` runs go to zero length and its arcs go
// degenerate. So `transition: d` would snap at best. Every frame instead re-runs
// `buildChromeShape` on a SMALLER `notchWidth` / `notchDepth`, which means every
// frame is still ONE closed subpath with ONE outline — the invariant the whole
// silhouette exists to keep ("one outline has no interior edge to draw") holds
// during the flight and not only at its ends. See `chrome-shape.ts` for the full
// argument and for the two pure helpers this file drives.
//
// ── WHY THE FLIGHT LIVES HERE AND NOT IN CSS ──────────────────────────────────
// The notch's geometry is JS-computed from four measured numbers, so it cannot be a
// CSS transition; but the SIDES of the flight are CSS-owned and stay that way. The
// one CSS value this component writes is `--gv-chrome-transition`, the notch frame's
// `margin-top` (`GalleryChrome.css`), and it is the SAME `reach` fraction the path
// is built from — so the frame the pager sits in and the silhouette drawn around it
// cannot drift apart by a frame. `--ease-out` is declared for the whole subtree at
// `GalleryView.vue:221`; the curve used here is the same `cubic-bezier(0.22, 1,
// 0.36, 1)`, evaluated in JS because the thing being eased is not a CSS property.
//
// ── REDUCED MOTION ────────────────────────────────────────────────────────────
// Read fresh at the START of every flight rather than watched, so there is no
// listener to leak and no state to go stale: a reader who turns motion off mid-flight
// gets the next notch change instantly, which is the whole of the promise. The gate
// snaps `reach` to its destination, so the closed shape is a plain rounded rectangle
// and the open one is exactly what it was before this file animated anything.
//
// ── NO MEASURING LOOP ─────────────────────────────────────────────────────────
// The flight changes `--gv-chrome-height`, the frame's `margin-top` and the `<svg>`'s
// height, all of which resize `root` — so `ResizeObserver` fires DURING the flight.
// It terminates because `read()` writes `measured` only when a number actually
// changed (see the guard there): the geometry the observer can influence is the
// pager's box, and the flight never touches it. Without that guard the observer
// would re-enter once per frame for 260ms, re-rendering the whole toolbar row sixty
// times for nothing.

// ── THE BAR LEAVES ON THE WAY DOWN, AND IT IS BACK ON THE FIRST PIXEL UP ─────
// The owner, 2026-11-22: «Если я скроллю вниз, то тулбар убирается, я чуток вверх
// поднимаю — тулбар показывается. Хочу, чтобы сайдбар можно было убрать всегда: не
// надо закреплять, просто показывать сразу, когда скроллю вверх.»
//
// The complaint underneath it is the SIDEBAR TOGGLE: it is a child of `.gv-chrome__panel`,
// so it left with the bar and could not be reached while scrolled down. But the
// instruction is about the BAR, and it deliberately refuses the easy answer («не
// надо закреплять» — do not pin it always). So the bar becomes DIRECTION-aware,
// not permanent: away while the reader goes down, back the instant he goes up.
//
// THE MECHANISM, IN THREE PARTS, AND EACH ONE LIVES WHERE IT BELONGS:
//
//   1. WHERE IT SITS. `GalleryChrome.css` makes this box `position: sticky;
//      top: 8px` and gives it a `z-index` that lifts it over the wall as the wall
//      passes under it. Sticky, not fixed: a fixed bar would stop being a child of
//      `.mv-main`'s flow, which is what keeps the FIRST TILE ROW where it is —
//      the row's y position is the chrome's in-flow height and a `fixed` bar would
//      give those 98px + 16px back to the wall and move every tile up by a row.
//      The 8px is the owner's «чуть ниже» (2026-11-25): the bar hung 16px under
//      the header at rest and pinned flush to it; now it hangs 24px at rest and
//      8px pinned. `GalleryChrome.css` carries the argument and the numbers.
//
//   2. WHETHER IT IS AWAY. `useGalleryChromeAutohide` finds the scroll container
//      above this element (`.mv-main`, never by name), listens to it, and resolves
//      each event through `core/chrome-autohide.ts` — a pure direction rule with a
//      downward threshold and NO upward one. It publishes `hidden` here.
//
//   3. HOW IT TRAVELS. The stylesheet slides it by its own height plus its shadow's
//      clearance (`transform`), and the numbers a reader perceives live THERE, in
//      `GalleryChrome.css`, not in an inline style on this component — the same
//      place `GallerySidebar.css` declares its own collapse, and the curve is the
//      gallery's `--ease-out`. The one attribute this template adds for motion is
//      `data-motion="reduce"`, which the stylesheet answers with `transition: none`:
//      the same hide and the same return, one frame instead of 200ms. That is also
//      why no `@media (prefers-reduced-motion)` block was added — this file's
//      stylesheet carries zero of them by contract (`GalleryUiFxMotionGates` pins
//      the count), and the component already reads that preference in JS for the
//      notch flight.
//
// NOTHING HERE TOUCHES THE SHAPE. The silhouette is still built from `measured`
// and drawn by one `<svg>`; the state is an attribute on the same root, so the
// ONE-outline invariant is untouched and no second box joins the figure.

import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'

import { buildChromeShape, lerpNotch, notchTargetOf, NOTCH_CLOSED, type NotchBox } from './chrome-shape'
import { useGalleryChromeAutohide } from './use-gallery-chrome-autohide'

/**
 * The notch's anatomy, in the units `chrome-shape.ts` takes. `transition` and `corner`
 * are the two radii the reference exposes as `R` and `r`; `softness` is its `K`. They
 * are NOT the reference's numbers (30 / 14 / 0.72).
 *
 * THE DEPTH IS NOT A SUM OF THE TWO RADII, and that is the whole of the owner's third
 * pass at this shape. It WAS `transition + the pager + corner + slack`, which priced the
 * corner radius as though it needed height of its own. It does not: the arc curves
 * INWARD, inside the depth the pager already occupies, so that term bought nothing. The
 * sum is `SHOULDER_DROP + the pager + NOTCH_PAD_BOTTOM` now, and `CORNER` is out of it.
 *
 * What buys the corner instead is `NOTCH_MARGIN`. The pager sits that far inside each
 * wall, so the arcs finish before the pager's x-range begins and the two cannot touch at
 * any width — which is also why `CORNER` is clamped to the margin below rather than left
 * free. The old numbers were the failure case: `CORNER` 18 against a margin of 16 put the
 * arcs 2px under the pager's own corners, and only the card's padding kept them apart.
 *
 * `TRANSITION` therefore stops being the depth's lever and is purely HORIZONTAL — how far
 * the sweep runs along the panel's underside, while `SHOULDER_DROP` is how far it falls.
 * Nothing vertical moves when `TRANSITION` moves, which is what "the notch is too tall"
 * needed: that was a vertical complaint, and the term answering it had to be vertical.
 *
 * The reference's own 30 / 14 was never reachable here. `S + r` has to fit in the depth,
 * so `S + r ≤ D`; the reference's single radius would need a depth of 44 + the pager's 38
 * plus slack. This brow is 54 and `S + r` is 24, so the guard in `chrome-shape.ts` has
 * 30px of headroom and does not fire. That headroom is asserted at EVERY width by
 * `chrome-shape.spec.ts`'s guard 4 rather than at one, because a guard that has room at
 * 1920 can still fire at 320.
 */
const TRANSITION = 100
/**
 * How far the shoulder FALLS, as against how far it sweeps. Split from `TRANSITION`
 * because the owner asked for both a wide droplet and a shallow notch, and one radius
 * cannot be both — the reference uses `R` on both axes, which ties the sweep to the
 * depth and forces the choice. Here the shoulder is an ellipse: 26px of sweep along
 * the panel's underside, and only `SHOULDER_DROP` of height spent getting there.
 *
 * 10 is the owner's number, arrived at from the notch's measured asymmetry: ~14px of
 * glass above the pager's card and ~23px below it, which is a brow whose drop is nearly
 * a third of its sweep and reads as a droplet rather than a tab. Their floor is 6 — below
 * that the sweep flattens into a step and the droplet is gone — and 6 is not a number to
 * spend without being asked.
 */
const SHOULDER_DROP = 10
/**
 * `k` for the NOTCH'S BOTTOM CORNERS, and it is now 0: a real quarter-circle, the same
 * rounding the panel's own edges draw.
 *
 * It shipped at 0.98, which is `b = r*(1-k)` = 2% of the radius — both control points
 * land on the elbow, so the corner was drawn as a sharp step filleted by a hair. Next
 * to the panel's 13px arcs that read as a CUT rather than as a round, and the owner
 * circled exactly that junction: «сделай как у краёв закругление». 0 puts the control
 * points a full radius out, which is the 0.5523-ish cubic a border-radius renders, so
 * the notch's corners and the card's corners are now the same gesture.
 *
 * The SHOULDER still does not use this: its two legs are shares of their own axes
 * (`SHOULDER_SWEEP_LEG` in `chrome-shape.ts`), because one `k` cannot serve a 3:1 box.
 */
const SOFTNESS = 0
/**
 * The panel's own four corner arcs.
 *
 * 13 is the OWNER'S number and it is a deliberate one, not a fallback. The panel is 41
 * tall, so `chrome-shape.ts` clamps its radius to half that — a cap of 20.5 — and the 28
 * this panel used to declare was silently drawn AT that cap, so its corners read as
 * half-circles rather than as rounds. 13 sits under the cap and is drawn as asked.
 *
 * The sibling cards no longer make that clamp their story, because the owner has since
 * given each of them a radius of its own and each now fits its own box: the header pill
 * still declares 28 and still RENDERS at 26 (CSS clamps it to half of its 52), the card
 * below the pager declares 13 and renders 13 (40 tall), and the sidebar card declares 14
 * and renders 14 (679 tall). One of them is still being clamped and it is not this one.
 *
 * The boundary of this change is the owner's, and it is the whole instruction: the
 * panel's four corners are IN, and the transitions from the panel down to the notch
 * are OUT. `TRANSITION`, `SHOULDER_DROP` and the shoulder cubics were not touched, and
 * `CORNER` below was not either — that 14 is the NOTCH's own bottom corners, not the
 * panel's. The clamp in `chrome-shape.ts` also stays: at 13 it no longer binds, but it
 * is what stops a future radius bump from drawing corners that cross each other.
 */
const RADIUS = 13
/** Half a stroke width, so a 1px hairline lands wholly inside the outermost pixel. */
const HAIRLINE_INSET = 0.5
/**
 * Vertical slack under the pager's own card, before the notch's bottom edge.
 *
 * This REPLACED `CORNER` in the depth sum. The corner radius does not need height
 * of its own: it curves inward inside the depth the pager already occupies, and the
 * pager sits `NOTCH_MARGIN` clear of each wall, so it never reaches the arcs. That
 * only holds while the radius stays inside the margin — which is why `CORNER` is
 * clamped to it below rather than left as a free number. With `CORNER` at 18 against a
 * margin of 16 it was already 2px INTO the pager's x-range, and only the padding
 * kept the two apart.
 */
const NOTCH_PAD_BOTTOM = 6
/**
 * The glass between the pager's own controls and the notch's walls, each side. Zero
 * would put a button's hover fill straight on the silhouette's edge, which reads as a
 * cut-off control rather than a margin — this is the reference's own relationship, its
 * 120px notch against a 10px dot.
 */
const NOTCH_MARGIN = 16
/**
 * The convex radius at the notch's bottom corners.
 *
 * CLAMPED TO THE MARGIN, and the clamp is LOAD-BEARING, not defensive. Dropping `CORNER`
 * from the depth sum leaves the pager out of the corner's budget entirely, and that is
 * only sound while the arcs finish before the pager's x-range begins. The bottom-right arc
 * runs from `xr` to `xr − CORNER` and the pager's card stops at `xr − NOTCH_MARGIN`, so
 * the two x-ranges are disjoint exactly while `CORNER ≤ NOTCH_MARGIN` — at 14 against 16
 * the margin wins by 2px, and there is no second mechanism anywhere that would catch a
 * radius raised past it. `chrome-shape.spec.ts` asserts the disjointness from the built
 * path rather than trusting this comment, which is why the clamp is in the source and not
 * only here.
 */
const CORNER = Math.min(RADIUS, NOTCH_MARGIN)

/** What the pager publishes as its own surface box, for the notch to be sized around. */
const PAGER_CARD = '.gv-pagination__card'

/**
 * The pager's own card. Read through the NOTCH frame rather than held in a ref because
 * the frame is full width and the card is not: with only the frame observed, a card that
 * changed width INSIDE a frame that did not — which is what a page change does, since the
 * window grows from 5 entries to 7 on the worst one — left the notch on its old width.
 * Measured before this was observed: at 1920 the card went 442 → 488 on page 6 and the
 * outline stayed at the 476 it was built for the resting window, 2px narrow at rest and
 * 14px narrow on the widest one. The card is observed as well as the frame for that
 * reason; `chrome-shape.spec.ts` pins the arithmetic, and this is the only way the
 * measured card width and the rendered notch can be the same number.
 */
function pageCard(): HTMLElement | null {
  return notch.value?.querySelector<HTMLElement>(PAGER_CARD) ?? null
}

const root = useTemplateRef<HTMLElement>('root')
const panel = useTemplateRef<HTMLElement>('panel')
const notch = useTemplateRef<HTMLElement>('notch')

/**
 * The direction-aware bar. Destructured because `hidden` is read by the template:
 * a ref nested in a plain object is NOT unwrapped by `strictTemplates`, exactly as
 * `GalleryView.vue` records for the sidebar toggle. The hook owns the listener and
 * the reduced-motion read; this file only renders what it publishes.
 */
const { hidden: chromeHidden, reduceMotion } = useGalleryChromeAutohide(root)

const measured = ref({ width: 0, panelHeight: 0, pagerWidth: 0, pagerHeight: 0 })

/**
 * How long the notch takes to open and to close, in ms. One number for both
 * directions on purpose: the two flights are the same gesture read forwards and
 * backwards, and a shape that took 260ms to leave and 400ms to come back would read
 * as two different decisions. 260 is `GallerySidebar.css`'s own 0.35s collapse
 * trimmed to what a 54px drop can carry without the last frames being invisible
 * motion.
 */
const NOTCH_FLIGHT_MS = 260

/** The query the gate reads. Read per flight, never watched — see the header. */
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_MOTION).matches
    : false
}

/** `--ease-out` from `GalleryView.vue:221`, evaluated rather than declared twice. */
function easeOutCubic(t: number): number {
  const u = 1 - t
  return 1 - u * u * u
}

/** Where the notch is DRAWN — the flight's output, never its destination. */
const drawn = ref<NotchBox>(NOTCH_CLOSED)

/**
 * The eased 0..1 fraction of the flight in progress: 1 with the pager, 0 without
 * it. Named for what it measures rather than how it works, because the same number
 * is written to three places — the path's `shoulderDrop` and `transition`, the
 * `--gv-chrome-transition` the notch frame's margin reads, and the frame's opacity —
 * and all three have to be the same frame of the same flight.
 */
const reach = ref(0)

let flight: number | null = null
let origin: NotchBox = NOTCH_CLOSED
let destination: NotchBox = NOTCH_CLOSED
let startedAt = 0
/**
 * Whether a real target has been DRAWN yet. The first one is set, not flown: it
 * arrives ~1.3s after load, when the pager mounts, and nothing the reader did caused
 * it (see `flyTo`).
 */
let drawnOnce = false

function stopFlight(): void {
  if (flight === null) return
  cancelAnimationFrame(flight)
  flight = null
}

function step(now: number): void {
  const linear = Math.min(1, Math.max(0, (now - startedAt) / NOTCH_FLIGHT_MS))
  const eased = easeOutCubic(linear)
  drawn.value = lerpNotch(origin, destination, eased)
  reach.value = eased
  if (linear >= 1) {
    flight = null
    return
  }
  flight = requestAnimationFrame(step)
}

function flyTo(to: NotchBox): void {
  stopFlight()
  destination = to
  // The gate SNAPS rather than skipping frames: `reach` lands on its destination and
  // every consumer of it — the path, the margin token, the opacity — is a pure
  // function of it, so one assignment is the complete reduced-motion answer.
  if (reducedMotion()) {
    drawn.value = to
    reach.value = to.depth > 0 ? 1 : 0
    drawnOnce = true
    return
  }

  /*
    ── TWO CASES WHERE THE SHAPE IS SET, NOT FLOWN ─────────────────────────────
    Both were measured in Firefox 1440x900 by tracing the `d` attribute from the
    first frame: the silhouette was drawn at 281ms, then REDRAWN FIVE TIMES between
    1596 and 1803ms (path length 209 → 284 → 286 → 290 → 284 → 227). The reader's
    report was «бровь как хочу, потом она перерисовывается», and this is that.

    1. THE FIRST DRAWN TARGET. The notch starts closed because no pager has been
       measured yet; the pager mounts when the gallery's first page lands, ~1.3s
       later, and the flight then animates the shape open over 260ms. Nothing the
       reader did caused that, so animating it reads as the chrome rebuilding
       itself after load. The first target is therefore SET.
    2. A SUB-PIXEL RETARGET. The measurements that arrive around that same moment
       are the same notch measured again across a font reflow — 2-6px apart. Flying
       to each of them is the visible jitter. Anything under 4px in both axes is not
       a state change, it is noise, and it is set too.

    Everything else — the pager disappearing under a filter, a page change widening
    the card, the sidebar opening — is a change the reader caused and still flies.
  */
  const same = Math.abs(to.width - drawn.value.width) < 4 && Math.abs(to.depth - drawn.value.depth) < 4
  if (!drawnOnce || same) {
    drawn.value = to
    reach.value = to.depth > 0 ? 1 : 0
    drawnOnce = true
    return
  }

  origin = drawn.value
  flight = requestAnimationFrame(function first(now: number): void {
    startedAt = now
    step(now)
  })
}

/**
 * The notch's destination. Computed from the measurement rather than stored, so the
 * measurement is the only holder of the pager's box — a second copy is the stale
 * measurement this file's header describes.
 */
const notchTarget = computed<NotchBox>(() =>
  notchTargetOf(
    measured.value.pagerWidth,
    measured.value.pagerHeight,
    // The bowl's HALF-OPENING, not a margin: the shape now spreads one sweep either
    // side of a floor narrower than the pager. Passing `NOTCH_MARGIN` here is what
    // drew a 32px bowl the first time — the number is now `TRANSITION`.
    TRANSITION,
    SHOULDER_DROP,
    NOTCH_PAD_BOTTOM,
  ),
)

// Compared by VALUE, not identity: `notchTargetOf` returns a fresh object on every
// recomputation, and a watcher that fired on identity would restart the flight on
// every measurement tick — including the ones the flight itself provokes.
watch(notchTarget, (to) => {
  if (to.width === destination.width && to.depth === destination.depth) return
  flyTo(to)
})

const outline = computed<{ d: string; hairline: string; bottom: number }>(() => {
  const { width, panelHeight } = measured.value
  const { width: notchWidth, depth: notchDepth } = drawn.value
  const k = reach.value
  // NOT `pagerWidth <= 0`, and that removed guard is the defect's other half. It
  // suppressed the WHOLE outline when there was no pager — including the panel, which
  // is the toolbar's own surface and has nothing to do with pagination. The panel is
  // drawn whenever it has been measured; only the notch answers to the pager, and it
  // answers by being zero.
  if (width <= 0 || panelHeight <= 0) return { d: '', hairline: '', bottom: 0 }
  const base = {
    width,
    height: panelHeight,
    notchWidth,
    notchDepth,
    transition: TRANSITION * k,
    shoulderDrop: SHOULDER_DROP * k,
    corner: CORNER,
    radius: RADIUS,
    softness: SOFTNESS,
  }
  const shape = buildChromeShape(base)
  return { d: shape.d, hairline: buildChromeShape({ ...base, inset: HAIRLINE_INSET }).d, bottom: shape.bottom }
})

let observer: ResizeObserver | null = null

function read(): void {
  const chromeWidth = root.value?.getBoundingClientRect().width ?? 0
  const panelBox = panel.value?.getBoundingClientRect()
  if (chromeWidth <= 0 || panelBox === undefined) return
  // The PAGER'S CARD, not the frame. The frame is the full width of `.gv-main` and the
  // card is centred inside it, so measuring the frame sized the notch to the whole wall
  // and let `N = min(N, W - 40)` clamp it to the panel minus 40 — a notch with no
  // shoulders at all. This held even after the readout left the nav and the frame became
  // 38px of card and nothing else.
  //
  // ABSENT IS ZERO, and this is the line the empty white tab died on. The early
  // return that used to sit here was correct about not writing a half-measurement and
  // wrong about what it wrote instead: nothing, which left the LAST real measurement
  // standing as though the pager were still there. `?? 0` is the honest value for a
  // box that is not in the document.
  const cardBox = pageCard()?.getBoundingClientRect()
  const next = {
    // Snapped to whole pixels: the path's guards compare lengths against one another,
    // so fractional input puts the silhouette's edges on half pixels and the hairline
    // renders at 2px on one side and 0 on the other.
    width: Math.round(chromeWidth),
    panelHeight: Math.round(panelBox.height),
    pagerWidth: Math.round(cardBox?.width ?? 0),
    pagerHeight: Math.round(cardBox?.height ?? 0),
  }
  // Write ONLY on a real change. Without this the flight's own resizes re-enter here
  // once per frame, each one replacing `measured` with an equal-but-new object and
  // re-rendering the whole toolbar row sixty times over 260ms.
  const current = measured.value
  if (
    current.width === next.width &&
    current.panelHeight === next.panelHeight &&
    current.pagerWidth === next.pagerWidth &&
    current.pagerHeight === next.pagerHeight
  ) {
    return
  }
  measured.value = next
}

onMounted(() => {
  read()
  // The inputs are the wrapper's width, the toolbar row's height and the pager's box, so
  // one observer over this subtree covers the sidebar collapse, the viewport and the
  // pager's own breakpoint without a window listener.
  observer = new ResizeObserver(read)
  for (const el of [root.value, panel.value, notch.value, pageCard()]) {
    if (el !== null) observer.observe(el)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  // A frame that outlives the component would write to refs Vue has already torn
  // down. `notch.value` goes null on unmount, so `read()` would no-op — but the
  // handle itself must not stay live.
  stopFlight()
})
</script>

<template>
  <!--
    `data-slot="chrome"` is the seam for this shape. It is on the WRAPPER rather than on
    either row so that a probe asking "is the shape there" cannot be answered by the
    toolbar, which was the answer it had to give before this component existed.
  -->
  <div
    ref="root"
    class="gv-chrome"
    data-slot="chrome"
    :data-hidden="chromeHidden ? 'true' : 'false'"
    :data-motion="reduceMotion ? 'reduce' : undefined"
    :style="{
      '--gv-chrome-height': `${outline.bottom}px`,
      '--gv-chrome-panel': `${measured.panelHeight}px`,
      '--gv-chrome-transition': `${SHOULDER_DROP * reach}px`,
    }"
  >
    <svg
      class="gv-chrome__shape"
      :viewBox="`0 0 ${measured.width} ${outline.bottom}`"
      :height="outline.bottom"
      width="100%"
      aria-hidden="true"
      focusable="false"
    >
      <path class="gv-chrome__fill" :d="outline.d" />
      <path class="gv-chrome__edge" :d="outline.hairline" />
    </svg>

    <div ref="panel" class="gv-chrome__panel"><slot name="panel" /></div>
    <!--
      The pager fades IN on the same `reach` the silhouette grows on, and not on a
      transition of its own. A CSS transition cannot help here: the pager is
      `v-if`-mounted, so on the way IN this frame is the element that persists and
      only its child arrives — the frame's opacity can therefore be driven straight
      from the flight, which costs no `@media` block and is already gated by the same
      reduced-motion read that snaps `reach`.

      On the way OUT it does nothing visible, and that is correct rather than wasted:
      the child is already gone by the first frame, so there is nothing left to fade
      and the shrinking silhouette carries the whole gesture.
    -->
    <div ref="notch" class="gv-chrome__notch" :style="{ opacity: reach }"><slot name="notch" /></div>
  </div>
</template>

<style scoped src="./GalleryChrome.css"></style>