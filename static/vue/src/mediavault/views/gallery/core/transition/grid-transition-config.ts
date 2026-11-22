/**
 * Every tunable of the page-change flight, in ONE object.
 *
 * ── TWO GESTURES, ONE FLIGHT SKELETON ────────────────────────────────────────
 * `motion` picks the gesture; the phases are the same three beats either way, and
 * BOTH share the box morph in `morph` (that beat belongs to the pack, not to a
 * gesture).
 *
 * `veil` (DEFAULT — the morph the owner reversed back to on 2026-11-14):
 *   1. `leave`  — the PICTURE pulls back inside its own card and sinks.
 *   2. `morph`  — the page swaps, and every card that exists on both pages TRAVELS
 *                 from its old box to its new one (position first, size after —
 *                 the tail), under an opaque ghost of the outgoing photograph
 *                 that cross-dissolves into the arriving one.
 *   3. `reveal` — the picture expands back to its box.
 *
 * THERE IS NO DEFOCUS, AND IT HAS NOW BEEN CHASED TWICE. `filter: blur()` on a media
 * box is a filter layer, and Firefox re-rasterizes a filter layer inside any box that
 * animates, every frame; thirty of them cost this flight 2-4x its frame budget at
 * 1440x900. Every cheap substitute on that construction was built and measured — the
 * photo layer's own `opacity`, a flat per-tile scrim, a wall-sized scrim, a scrim on
 * only the tiles on screen — and each one doubles the frame time while it ramps. Then
 * the one construction the first pass had NOT covered was built and measured too: a
 * STATIC blurred copy ramped by `opacity` alone, so that no `filter` value is ever
 * interpolated. It costs a vsync per frame in every arrangement tried, and its table
 * is on `shrinkScale` below. Only `transform` stays inside a frame; the way back is a
 * BAKED blurred variant out of `/api/thumbnail`, a server pass nobody has approved.
 *
 * What DID come out of that pass is the reason this gesture is now at the idle floor:
 * the flight's missing frames were being spent on the ANIMATED BACKGROUND, which is
 * held for the length of the flight (`ui/GalleryBackground.vue`). See `shrinkScale`.
 *
 * `deform` (the owner's «та самая анимация слайда», restored from `978ad5e` /
 * `7bcde72`, one field away):
 *   1. `leave`  — the PICTURE slides aside inside its own card, a third of the
 *                 wall tilts and a quarter flips on its Y axis, and each tile
 *                 starts `--gv-step` after its left neighbour, and it contracts
 *                 first (`--gv-fx-shrink`) before the wave reaches the swap.
 *   2. `morph`  — the same swap and the same box morph, plus every tile's picture
 *                 jumping to the OPPOSITE vector (`--gv-fx-in`) so the next photo
 *                 arrives from the side the last one did not leave by. The jump
 *                 cannot be seen: the plot is covered by an opaque copy of itself
 *                 and both live inside `.gv-media`, so they move together.
 *   3. `reveal` — the picture slides back to rest and brightens, on the
 *                 same wave.
 *
 * There is no accent colour anywhere in either: a picture leaves, the page changes
 * under its own swap frame, the next picture arrives.
 *
 * ── THE BOX MORPH, AND THE ONE THING IT MUST NOT ANIMATE ─────────────────────
 * The owner, 2026-11-14, with a screenshot: «карточка не меняет свой размер без
 * анимации… Я хочу, чтобы она не резко изменяла форму… с таким хвостом. Чтобы я
 * видел, что карточка чуть меняется в форме». So a surviving card DOES change
 * shape now, visibly, during `morph` — and the mechanism is chosen to keep the
 * failure that retired the old travel out of the flight.
 *
 * WHAT FAILED BEFORE, TWICE, AND WHY IT WAS A DIFFERENT THING. The old flight
 * interpolated `width` / `height` / `transform` per tile from the old pack to the
 * new one. Its arithmetic was sound under ONE shared `t`: `masonry.ts` packs a
 * column as `y_next = y + height + extraHeight + gap` with `x`, `width` and the
 * slot's column identical on both pages, so
 *
 *   y_below(t) − y_above(t) − height_above(t)
 *     = (1 − t) · (extra + WALL_GAP) + t · (extra′ + WALL_GAP)  ≥  WALL_GAP
 *
 * — and a per-tile GEOMETRY delay breaks exactly that (shipped twice: 24 px, 78
 * pairs). Worse, measured in Firefox 158: `transform` interpolates on the
 * compositor while `height` is a main-thread LAYOUT property, and at 90 tiles the
 * two timelines parted company — 44 overlapping frame-samples, worst 102 px.
 *
 * THE PACK IS STILL WRITTEN IN ONE FRAME, AND IT IS STILL NOT ANIMATED. `morph`
 * writes the new pack (new absolute boxes = real layout) in a single patch, and
 * then each SURVIVING tile plays a FLIP inversion on its own box: a `translate`
 * back to the old top-left and a `scale` back to the old size, both of which are
 * PAINT — `transform-origin` is `0 0`, so the composition reproduces the old
 * rectangle exactly — and both of which the compositor owns end to end. Nothing
 * that `masonry.ts` computed is re-interpolated, no layout property is animated,
 * and a slow frame is a late frame rather than a card in the wrong place. The
 * inversion lives in `ui/GalleryGrid.vue` (`--gv-from-pos` / `--gv-from-shape`,
 * written per tile from the slot's OLD placement) and runs during `morph` only.
 *
 * WHY IT STILL CANNOT OVERLAP AS BADLY AS BEFORE, AND WHAT IS *NOT* FREE. Every
 * tile starts its inversion on the SAME frame, with the SAME duration and the SAME
 * position curve — one clock, `t`, exactly as the old proof assumed. Under that
 * condition the gap between two stacked cards interpolates linearly between two
 * non-negative numbers and can never fall below `WALL_GAP`; MEASURED, it does not:
 * sweeping a real 30-tile pack at 1440x900 in 4 ms steps across the whole phase found
 * **no overlapping pair in any sample**.
 *
 * The tail is a deviation from that clock, and it is not free — so it is small and it
 * is measured. The SHAPE leg keeps `durations.morph` but runs `easing.shape`, which
 * is the position curve with the second control point lifted past 1: the size
 * overshoots its final value by ~3 % and settles back, so the far edge of the card is
 * still moving for the last ~50 ms after the corner has arrived. The price is the
 * gap it can close while it overshoots: **0 px**, re-measured 2026-11-15 across a
 * whole live page change at 1440x900 (`below`, 30 tiles) — no same-column pair ever
 * overlapped, in any frame, with the overshoot in place. The older "7.5 px of a
 * 220 px card for ~40 ms" belonged to the MEDIA-box inversion, which also made the
 * card pop 58 px at the swap itself; the inversion now starts from the box the card
 * is wearing (`ui/GalleryGrid.vue`'s `occupiedShapeFrom`), so it starts where the
 * card actually was and the overshoot grows from a correct origin. Recorded, and the
 * dial is `easing.shape`.
 *
 * WHAT WAS TRIED AND REJECTED, WITH THE NUMBERS, because it is the obvious idea:
 * starting the POSITION earlier than the shape (a temporal lead, 76 % or 88 % of the
 * phase, or the shape on a conventional ease-out-back) makes the two axes diverge at
 * the steep part of the curve and costs **50–69 px of overlap** between stacked
 * cards — visible, and worse than the defect this flight already shipped twice. Same
 * for a per-tile delay ramp: it is that divergence, applied on purpose. So the tail
 * lives in the CURVE, never in the clock.
 *
 * What both gestures STILL animate besides the box is `.gv-media` — a box that is
 * `inset: 0` INSIDE a card clipped by `overflow: hidden`, and not a member of the
 * pack — so `deform`'s per-tile `step` remains legal: it delays a paint inside a
 * placed box, never a placement.
 *
 * ── WHAT IS *NOT* HERE ───────────────────────────────────────────────────────
 * No CSS literal in this file and no duration in a stylesheet: everything below is
 * projected to custom properties by {@link gridTransitionVars} and written inline
 * on the wall. A number written twice is a number that will disagree with itself.
 */


/** Which way the reader moved. Drives the per-tile DOM order and nothing else. */
export type Direction = 'next' | 'prev'

/**
 * WHICH FLIGHT IS PLAYING. One skeleton, two triggers — the page change and the
 * re-layout — and this is the only thing that differs between them at the config
 * level: which `durations` block the phases read.
 *
 * It is NOT a second motion. Everything about the gesture — the contraction, the
 * baked defocus, the box morph, the resolve — is the same code, the same CSS and
 * the same three phases; a rebuild simply spends less time on each beat, because a
 * collapse is a 160 ms panel and a page turn is a deliberate act.
 */
export type FlightKind = 'page' | 'rebuild'

/**
 * WHICH page-change gesture the wall plays. One config, two gestures, and the
 * DEFAULT is the restored one.
 *
 *   `veil`   — THE DEFAULT (owner, 2026-11-14: «когда была анимация, что просто
 *              блюр, потом фото уменьшается, потом перестановка грида и фото
 *              увеличивается, блюр снимается — вот это нормально было; а то,
 *              что сейчас, мне не заходит»). Kept first because it is the one
 *              the owner actually ships.
 *   `deform` — «та самая анимация слайда»: every picture slides aside
 *              (and some tilt or flip) INSIDE its own card on a wave, the page
 *              swaps, and the arriving picture slides in from the opposite side.
 *              Restored from `978ad5e` / `7bcde72`, whose per-tile variants were
 *              dropped in `b384a65`.
 *   `veil`   — the morph that replaced it: the picture contracts with no travel
 *              at all, the page swaps, the picture expands. Kept selectable,
 *              never forced.
 *
 * BOTH are safe to run because NEITHER animates the pack: the deform travels
 * `.gv-media`, which is `inset: 0` inside a `overflow: hidden` card and is not a
 * member of the pack, and the veil animates only the picture's scale. The pack
 * itself is replaced in one frame. See the header: the geometry proof belongs to
 * a box morph, and this file no longer has one to prove.
 */
export type PageChangeMotion = 'deform' | 'veil'

/**
 * The deform gesture's own numbers. All of them feed the PICTURE, never the box:
 * `travel` / `lift` / `tilt` become a per-tile `--gv-fx`, `scale` is what
 * `--gv-scale` resolves to in this mode, and `shrink` is the contraction + slide
 * leg, which has to fit inside `durations.leave` or the swap would land on a
 * picture that was still moving.
 *
 * `blurDelay` / `blur` USED TO LIVE HERE and are gone with the Gaussian: they
 * existed to stage «уменьшение, ПОТОМ блюр», and a defocus no longer exists to
 * stage (`ui/GalleryGrid.vue`'s VEIL block has the measurements). Removing them
 * rather than leaving them published keeps the rule this file is built on — a
 * number nobody reads is a number that will disagree with itself.
 */
export interface DeformMotion {
  /** Px the picture slides aside inside its clipped card. */
  readonly travel: number
  /** Px of vertical lift for the third variant. */
  readonly lift: number
  /** Degrees of tilt for the third variant. */
  readonly tilt: number
  /**
   * Milliseconds between two NEIGHBOURING tiles of the wave — the number the old
   * flight called `stagger`. It delays `transform`, `opacity` and `filter` on the
   * PICTURE, so it cannot open a gap in the pack or close one: what is delayed is
   * a paint inside a box that has already been placed.
   */
  readonly step: number
  /** Ceiling for the whole wave, in ms. The clamp is `min(step, maxSpan/(n−1))`. */
  readonly maxSpan: number
  /** The picture's scale at the deepest point of the gesture. */
  readonly scale: number
  /** The contraction + slide leg, in ms. Must fit inside `durations.leave`. */
  readonly shrink: number
}

/**
 * The REBUILD's own numbers — the flight the wall plays when its own box changes
 * under it, i.e. when the sidebar collapses (or a density / grid mode is picked).
 *
 * ── THE OWNER'S GESTURE, FIFTH REVISION (2026-11-23): ONE LEG, BOTH HALVES ───
 * «Всё ещё есть эффект шахматной перестановки, а не изменения карточек.» The previous
 * revision kept the page change's FLIP for the position and only morphed the size, and it
 * still read as pieces being moved — because the PACK changed which cell each card was
 * in. That is a GEOMETRY bug and the fix is in `use-grid-layout`: the toggled wall is
 * packed at the track count it already wears, so no card changes column and no card ever
 * changes cell. What is left is a card's own cell getting wider — and a masonry card's
 * height follows its width, so its `y` moves with it. A reflow, not a permutation.
 *
 * So the beats are now:
 *
 *   1. DEFOCUS (only when a card DID change cell — a density or mode pick, which really
 *      does permute) — 0 → 1 across `leave` (180) with nothing moving, so a permutation is
 *      never watched sharp. A sidebar toggle skips this beat entirely: with no cell
 *      reassigned there is nothing to hide, and `use-grid-transition`'s `playRebuild`
 *      opens straight on the leg. The wall is then watched CHANGING, which is the whole
 *      point.
 *   2. THE LEG — `morph` (260). The pack is written in one frame with every card still
 *      carrying its old box, and each card inverts its new rectangle to that box and flies
 *      POSITION AND SIZE home together, on `--gv-morph`, with `gv-box-travel` +
 *      `gv-box-shape` — the page change's own pair, not a rebuild-only mechanism. On a
 *      toggle this is the only beat the reader sees: cards grow ~24 % in place while the
 *      rightmost column travels right with the wall.
 *   3. RESOLVE (`reveal`, 200) — the picture expands back and the defocus clears. Skipped
 *      with the defocus: with no blur on the wall there is nothing to resolve, and holding
 *      a finished gesture `inert` for another 200 ms is a cost with no frame in it.
 *
 * ── WHY A TWO-CLOCK SPLIT WAS RETIRED, NOT TUNED ────────────────────────────
 * Between the fourth and fifth revisions the position ran in `leave` on the panel's clock
 * and the size in `morph`. Two motions for one change of shape: the reader saw a shift and
 * then a growth, with a frame between them where the pack was written. One leg is not a
 * simplification, it is the requirement — «изменения карточки» has to be visible as ONE
 * change.
 *
 * What a rebuild still does NOT do is the page change's ghost: the arriving picture IS
 * the outgoing one, so there is nothing to cross-dissolve (`ghostSrc` stays null).
 *
 * ── WHAT COUNTS AS "REARRANGED" — the one per-tile question a rebuild asks ──
 * The owner: «Первые четыре-пять фотографий блюрить не надо — они не перестраиваются
 * и остаются на месте». The question is asked of the SLOT IN THE PACK, never of the
 * rectangle: `column` alone (`use-grid-transition`'s `rearrangedPlacement`). A resize
 * gives every card a new width and every card below the top row a new `y`, so a rectangle
 * comparison answers "all of them" and blurs the wall again — the complaint, not the fix.
 * `column` is exactly the cell, and vertical order inside a column cannot change under a
 * reflow, so it is sufficient as well as necessary.
 *
 * ── WHY THE PACK IS STILL WAITED FOR ON THE FALLBACK PATH ──────────────────
 * The set of changed cards is not knowable until a pack exists. With a precomputed
 * target it is known on the click (`RebuildTarget`); without one (a density pick, a
 * cold wall) `rebuild()` waits for the packer's commit BEFORE it opens `leave`, which
 * is the only way the defocus can be mounted on the changed cards and withheld from
 * the rest. That wait is spent while the panel is visibly sliding (160 ms) plus the
 * packer's 60 ms window, so the reader is watching motion throughout.
 */
export interface RebuildMotion {
  /**
   * The three phase lengths used INSTEAD of {@link TransitionConfig.durations}
   * while a rebuild flies. **180 / 260 / 200 = 640 ms at most, and 260 on a toggle.**
   *
   * ── WHICH BEATS A REBUILD ACTUALLY PLAYS, AND WHY IT IS NOT ALWAYS THREE ────
   * `leave` and `reveal` exist for the DEFOCUS: `leave` ramps it in and `reveal` clears
   * it. Both are played only when a card changed CELL in the pack — a density or grid-mode
   * pick. A sidebar toggle changes no card's cell (the wall is packed at its current track
   * count), so there is no blur to ramp and nothing to clear: the gesture is `morph`
   * alone, 260 ms, one leg, position and size together, sharp. Holding the wall `inert`
   * for 640 ms behind a 260 ms gesture that has visibly finished is a cost with no frame
   * in it, so the two beats are skipped rather than shrunk.
   *
   * `morph` is the LONGEST beat by construction: it is the leg, and the leg is the
   * transformation he says he cannot see («изменения карточки»). 260 is what reads as a
   * frame changing shape rather than as a cut — 190 measured as «изменения карточки не
   * происходит» on the previous revision.
   *
   * History, kept because each number was bought with a report: 90/150/110 → «супер
   * резкое, можно чуть-чуть медленнее»; 110/190/180 → a single-frame swap,
   * «изменения карточки не происходит»; 180/90/200 → the blur completed but nothing
   * moved under it; 180/260/200 with the FLIP on every card → «в демо нету
   * трансформации»; 180/260/200 with the position in `leave` and the size in `morph` →
   * «эффект шахматной перестановки, а не изменения карточек». The numbers stayed through
   * the last two revisions; what changed is which beats run and how many cards move.
   *
   * ── THE SIZE LEG CANNOT OVERLAP ITS NEIGHBOUR, AND THAT IS ARITHMETIC ────────
   * Position and size run the SAME duration on purpose (see the BOX MORPH in
   * `ui/GalleryGrid.vue`): with one shared `t`, the gap between two stacked cards
   * interpolates between two non-negative numbers and cannot fall below `WALL_GAP`. That
   * was measured over a live page change — no same-column pair ever overlapped in any
   * frame — and it is the reason the two properties are one animation rather than two.
   */
  readonly durations: {
    /**
     * THE DEFOCUS RAMP — beat 1, played ONLY when a card changed cell in the pack (a
     * density or mode pick). The CSS ramp is `--gv-shrink`, i.e. exactly this number, so
     * the wall is at 1.0 on the frame the pack is written. A changed card's photograph
     * also contracts here (the page change's `.gv-media` leg), which is the beat he
     * described as «фото уменьшается».
     */
    readonly leave: number
    /**
     * THE SIZE LEG — beat 2, and on a toggle the ONLY beat. The pack is written on its
     * first frame with every card still carrying its old box; each card then inverts its
     * new rectangle to that box and flies POSITION AND SIZE home together on `--gv-morph`
     * (`gv-box-travel` + `gv-box-shape`). The wall's own height glides on the same number,
     * so the pager under it does not jump beneath a wall still moving.
     */
    readonly morph: number
    /**
     * THE RESOLVE — beat 3, and SKIPPED when nothing was defocused. The photograph
     * expands back and the defocus clears (`--gv-reveal`) over boxes that have already
     * arrived; with no defocus on the wall (a sidebar toggle) the beat is not played at
     * all and the wall lands on the frame the leg ends.
     */
    readonly reveal: number
  }
  /**
   * How long `rebuild()` may WAIT for the packer's new pack before giving up, in ms.
   *
   * The wait is not a phase: nothing is painted during it and the wall is simply
   * `busy` while the panel slides. It exists because the pack cannot be committed
   * until the width has STOPPED moving — `use-grid-layout`'s `fire()` refuses a
   * width a running transition has not finished — and the pack is what says which
   * cards were rearranged.
   *
   * 900 covers the sidebar's 160 ms + the 60 ms window + the window's own re-measure +
   * observer slack: measured 2026-11-22, the commit lands ~260 ms after the click at
   * 1440x900 and ~570 ms at 2560x1080. If it expires, NOTHING changed, and the flight
   * releases without playing a single phase rather than repacking a wall that did not
   * need it — which is why the ceiling is generous: a timeout here is not a shorter
   * gesture, it is no gesture.
   */
  readonly packWait: number
  /**
   * Px a newly revealed card starts OUTSIDE its own box, along the wall edge it
   * enters from.
   *
   * A widening wall pushes some cards that were below the fold up into the frame;
   * they must not pop. The edge is chosen per card by {@link enterEdgeFor} — the
   * nearest of the pack's four edges to the card's own centre — so a card arriving
   * at the right of the wall slides in from the right and one that came up from
   * below slides in from below, which is the owner's own description («она
   * выезжает — скажем, сверху; для другой карточки может снизу»).
   */
  readonly enter: number
  /**
   * MILLISECONDS BETWEEN TWO NEIGHBOURING CARDS' BLURRED GROUNDS COMING BACK, after
   * the wall has landed — the one number that repairs the gesture's TAIL.
   *
   * ── THE TAIL WAS MEASURED, AND IT WAS NOT THE FLIGHT ────────────────────────
   * The owner, 2026-11-23: «странная анимация… она дёрганая». A bare `rAF` heartbeat
   * (no DOM reads) across one toggle at 1440x900, Firefox against the live build,
   * four gestures: the flight itself is clean inside a frame or two, and then
   * **183 / 167 / 133 ms** land 100–500 ms AFTER the wall has come to rest. Same
   * string at 2560x1080: 350 / 300 ms in the tail. Instrumenting what starts on
   * those frames named it exactly: at the landing frame 60 animations begin — the
   * 30 cards' (no-op) `transform` transitions and, the expensive half, **30
   * `.gv-backdrop` `opacity` transitions**, each of which brings back a
   * `blur(16px) brightness(.5) saturate(.5)` filter layer at a NEW card size.
   * Thirty of those re-rastered through one landing frame is the stall.
   *
   * Which of them costs was then measured as an overridden stylesheet, four gestures
   * each, same session: hiding `.gv-backdrop` for good → worst frame **50 ms**;
   * leaving it visible for the whole gesture → worst **417 ms** (the flight pays
   * every frame instead, so hiding it during the air is correct and stays);
   * `transition: none` on it, so all thirty come back in ONE frame → **400 ms**.
   * And spreading them, which this number does, → worst **84 ms**.
   *
   * 48 ms is 3 frames apart at 120 Hz and ~2.9 at 60 Hz, i.e. at most one ground
   * per painted frame: measured, that is what keeps the return under a frame while
   * 30 cards take ~1.4 s to get their grounds back. Nothing is seen: the layer is
   * fully occluded by the photograph (`.gv-media` is `inset: 0` over it and its
   * `<img>` is opaque — that is why the hiding rule can exist at all), so the
   * stagger is invisible and only the bill changes.
   */
  readonly groundStep: number
}

export interface TransitionConfig {
  /**
   * The gesture. `veil` is the DEFAULT as of 2026-11-14: the owner asked for the
   * deform by name («ТА САМАЯ АНИМАЦИЯ СЛАЙДА ИСЧЕЗЛА»), we restored it, he
   * lived with it and reversed the call in favour of the morph he had before. `deform` stays one field away — do not delete either path without
   * him naming it.
   */
  readonly motion: PageChangeMotion
  /**
   * The deform gesture's numbers. Read ONLY while `motion` is `deform`, and
   * published to CSS by {@link gridTransitionVars}.
   */
  readonly deform: DeformMotion
  /**
   * Per-TILE, not per-wall: every tile runs all three, on one shared curve.
   *
   * 150 / 200 / 140 = **490 ms** of gesture. The previous flight was 300 / 320 / 320
   * = 940 ms and the owner's verdict on it was «эта перестройка происходит немного
   * медленно». The rebalance is not a uniform trim: `leave` gave up the most (a
   * contraction plus a 16 px defocus is legible well before 150 ms) and `morph` kept
   * the largest share, because the box morph happens there and it is the beat the
   * reader is being asked to watch.
   *
   * The chain is `leave + morph + reveal` plus one `FRAME_MS` per phase plus the
   * visible wave twice, so the whole gesture is ~490 + 48 + `2 × 5 ms × (visible − 1)`
   * ≈ **690 ms at ten to sixteen tiles on screen** — pager released, swap landing on
   * a fully defocused picture.
   */
  readonly durations: {
    /** The contraction: the picture pulls back inside its own card. */
    readonly leave: number
    /**
     * The swap, the box morph and the ghost's dissolve. Published as `--gv-morph`
     * because it is not a JS timer only: it is the duration of the tiles' box
     * animation (`translate` + `scale`), of the wall's own height, and of the
     * ghost's fade — so the JS wait and the CSS move cannot drift apart.
     *
     * The outgoing photograph's fade runs across this whole phase: the crossfade is
     * fixed at full length, there is no fraction knob for it.
     */
    readonly morph: number
    /** The resolve: the picture returns to 1 and its light comes back up. */
    readonly reveal: number
  }
  /**
   * THE BOX MORPH'S ONE KNOB, AND THE ONLY THING WHICH IS NOT ON THE SHARED CLOCK.
   *
   * Every surviving card inverts its own new rectangle back to the old one and flies
   * home as `translate` + `scale`. The POSITION leg runs `durations.morph` on
   * `easing.morph`; the SHAPE leg runs the same `durations.morph` on `easing.shape`,
   * which is that curve with its second control point lifted past 1 — an overshoot of
   * ~3 % that settles back, so the far edge of the card is still moving after the
   * corner has arrived. THAT is the tail the owner asked for («с таким хвостом»),
   * and it is a deviation inside one tile's own rectangle, not a delay.
   *
   * The duration is deliberately NOT split between the two legs. Measured on a real
   * 30-tile pack at 1440x900, sweeping every 4 ms of the phase: any temporal lead
   * (position at 76 % or 88 % of the phase, or the shape on a conventional
   * ease-out-back) makes the axes diverge at the steep part of the curve and closes
   * **50–69 px** of a card against its neighbour — visible. On one clock the pack
   * never overlaps at all: re-measured on 2026-11-15 over a whole live page change,
   * the worst same-column overlap between two cards was **0 px** in every frame, with
   * the overshoot in place. (That sweep was taken after the inversion began using the
   * tile's OCCUPIED height rather than the media box's — `ui/GalleryGrid.vue`'s
   * `occupiedShapeFrom` — which also removed a 58 px shape pop at the swap itself. The
   * older "7.5 px for ~40 ms" figure belonged to the media-box inversion.)
   *
   * Both numbers are re-measurable: `--gv-ease-shape` is the dial, and the flight is
   * a paused-animation sweep over `--gv-from-pos` / `--gv-from-shape`.
   */
  /**
   * ALWAYS `0`, AND THAT IS THE RULE, NOT A TUNING.
   *
   * Per-tile GEOMETRY delay is what produced the overlap defect, twice. With one
   * shared `t` a stacked pair interpolates between two non-negative gaps and the
   * result can never fall below `WALL_GAP`; with a per-tile delay it can, because
   * the upper tile is still growing while the lower one has already moved up.
   *
   * The flight no longer re-packs at all (the new pack is written in one frame and
   * each surviving tile inverts its own box as a PAINT — see the header), so the
   * one clock every tile shares is now the box animation's own start. That is
   * exactly what this key protects: the box morph IS geometry on screen, so every
   * tile must begin it on the same frame. A delay here would stagger the inversion
   * itself, which is the recorded defect one more time.
   *
   * The distinction matters and is the whole design: a per-tile delay on the PACK
   * is the defect, a per-tile delay on a PAINT is the gesture (`deform.step` below,
   * and `swapStagger` for the veil).
   */
  readonly stagger: number
  /**
   * The ceiling the wave used to be clamped to. Inert while `stagger` is `0`
   * (`transitionStep` returns `0` for any count), kept so the clamp keeps one shape
   * and a future reader cannot mistake `stagger` for unbounded.
   */
  readonly maxStagger: number
  /**
   * THE VEIL'S WAVE — milliseconds between two NEIGHBOURING VISIBLE tiles, applied
   * to the ghost's dissolve in `morph` and the picture's return in `reveal`.
   *
   * **GEOMETRY IS NEVER STAGGERED** — not `width`, not `height`, not a tile's box
   * animation. Every surviving tile starts its inversion on the swap frame (see
   * `stagger` and the header); the wave delays only what is PAINTED inside the box.
   * A delayed placement would be a delayed snap: a card landing after its
   * neighbours had already finished changing shape, under a page that had settled.
   *
   * The wave spans `swapStagger × (visibleCount − 1)`, and `visibleCount` is what
   * is ON SCREEN — not what is mounted. The owner's rule is `5 ms × the photo's
   * number` over the photos the reader can see, so ten tiles span ~45 ms and the
   * ninety mounted ones do not stretch it. Only the wall knows which tiles those
   * are, so it computes the span and hands it back through
   * `GridTransitionOptions.waveMs`, which is what keeps `morph`/`reveal` from
   * flipping to `idle` while the last tile is still mid-transition.
   *
   * `deform` uses its own, longer wave (`deform.step`) and this number is then
   * read only by the ghost's dissolve — which both gestures share.
   */
  readonly swapStagger: number
  /**
   * How far the PHOTOGRAPH contracts inside its card in the `veil` gesture —
   * `.gv-media`, which is `inset: 0` in all three card styles. (The `deform`
   * gesture reads its own, slightly deeper `deform.scale`; {@link
   * gridTransitionVars} publishes whichever one the active mode uses, so the
   * stylesheet only ever sees one `--gv-scale`.)
   *
   * It is not the card that shrinks HERE — this number is the PICTURE pulling back
   * inside its own card, and the ring it opens is the card's plate. The card's BOX
   * does change size during `morph`, but that is the box morph (`easing.shape` /
   * the box keyframes), a separate thing with a separate purpose: this one is the
   * photograph receding, that one is the slot being refilled. Two different reads,
   * deliberately on two different layers — scaling the picture rather than the card
   * is what keeps the caption and the chips readable through the departure instead
   * of squashing with the photograph.
   *
   * It is a uniform contraction about the picture's own centre with ONE shared
   * value, so it cannot create an overlap — and because it is a paint transform on a
   * box that is not a member of the pack, it cannot open a gap in the pack either.
   * What the number decides is how much of the card's plate shows around the
   * picture. It was `0.9` — a 5 % ring, a subtle formal detail — for as long as the
   * ring was only the SECOND cue next to a 16 px defocus. With the defocus retired
   * (2026-11-14) the contraction is the whole gesture, so it is `0.75`: a 12.5 % ring
   * on every edge, which is the owner's own description of the beat («фото
   * уменьшается») at a size that reads at a glance instead of needing a comparison.
   *
   * It is still ONE shared value on a box that is not a member of the pack, so it can
   * neither open a gap in the wall nor create an overlap.
   */
  readonly shrinkScale: number
  /*
   * ── THE FLIGHT'S FRAME BUDGET WAS NEVER BEING SPENT ON THE FLIGHT ──────────
   * Re-measured on 2026-11-14, because the numbers above did not reproduce. "The
   * contraction alone costs 17.1 ms" is what this file recorded; the same flight on
   * today's tree measures **33.2 ms** (49.3 with the browser busy). The difference is
   * ONE thing, and it is not the wall: the animated gallery background. Two 96px-
   * blurred, `will-change: transform` blobs drift under the wall at all times, and
   * while the flight is rebuilding thirty tiles the compositor re-blends both. Hiding
   * that layer for the flight measured 17.1 ms — the idle floor — which is how the
   * cost was found at all.
   *
   * THAT FIX WAS A HOLD, AND THE HOLD IS NOW MOOT. Later on 2026-11-14 the whole
   * animated ground was REPLACED: `ui/GalleryBackground.vue` is a static vignette —
   * variant C of the seven static grounds in
   * `.slim/deepwork/foundation/mockups/gallery-backgrounds.html`, the owner's pick —
   * so there is no drift to pause, no `data-drift` attribute and no rule reading it.
   * The background composes nothing per frame now (one `background-image`, no
   * `will-change`, no blurred layer), which is the same 17.1 ms the pause bought and
   * a cheaper way to buy it. `galleryTransitionBusy` STAYS: the two pagers read it to
   * refuse a click the wall is not ready for — it just no longer has a second
   * consumer in the stylesheet.
   *
   * ── WITH THAT FIX IN, THE DEFOCUS QUESTION WAS ASKED AGAIN ─────────────────
   * The static plate — a still, blurred copy of the photograph whose `opacity` alone
   * the flight ramps, so that no `filter` VALUE is ever interpolated — is the
   * construction the original table never covered. Four rows, ONE browser session,
   * variants interleaved round by round so no row inherits another's ambient load
   * (Firefox, 1440x900, built bundle, thumbnails blanked to a 1×1 PNG, one page change,
   * `rAF` deltas over the 1.2 s from the click, 30 tiles, 4 rounds each):
   *
   *   A  before this pass — drift running, no plate .... p50 49.3 / p90 133.7 / 21.0 f
   *   B  drift paused, no plate ....................... p50 17.1 / p90  83.5 / 32.8 f
   *   C  paused + the static plate, mounted at `leave` . p50 33.3 / p90 116.7 / 21.5 f
   *   D  paused + the plate pre-rastered one frame early p50 34.2 / p90 100.6 / 23.0 f
   *
   * C and D did not fit, so the plate was NOT shipped in that pass: it cost exactly
   * the vsync the background fix bought back. (D answered the obvious follow-up — "is
   * it the first raster?" — no: pre-mounting the plate one frame before the click was
   * 34.2, i.e. no better. The cost is per-frame compositing, not the one-off raster.)
   *
   * ── THE SAME QUESTION, ASKED AGAIN ONCE THE GROUND WAS STATIC (2026-11-14) ──
   * Every row above was taken with two 96px-blurred layers compositing UNDER the wall.
   * The ground is now ONE static vignette (`ui/GalleryBackground.vue`, variant C of
   * `.slim/deepwork/foundation/mockups/gallery-backgrounds.html`), so the scene has
   * fewer layers and the plate was re-measured on it — same harness, same viewport,
   * same blanked thumbnails, three rows INTERLEAVED round by round, six rounds, median
   * of the six per-gesture p50s and frame counts:
   *
   *   static ground, no plate ......................... p50 17.1 / 29.0 f per gesture
   *   static ground + client-side `blur(16px)` plate ... p50 17.1 / 22.0 f
   *   static ground + the BAKED `<img>` defocus ........ p50 17.1 / 26.5 f
   *
   * All three sit on the idle floor, so the plate FITS the budget again — the animated
   * background was the whole cost, exactly as this file said it was. It is still NOT
   * shipped, and the reason changed: the flight already mounts a defocused twin out of
   * `/api/thumbnail?…&blur=16` (`media.ts`'s `blurUrl`, the tile's `img.gv-defocus`),
   * and a DECODED BITMAP costs under half the frames the filtered plate loses (26.5 vs
   * 22 per gesture, against 29 with no defocus at all). Two mechanisms for one beat
   * would only disagree later.
   *
   * WHAT THAT DOES TO THE SWEEP BELOW: it was run with the drift animating, so its
   * absolute numbers sit ~33 ms high; the comparisons within the window are what matter,
   * and its verdict — the RAMP is free, the FILTERED SURFACE is the price — is what the
   * three new rows re-confirm.
   *
   *   + the plate inside `.gv-media`, opacity ramp ................. p50 83.6
   *   + `will-change: opacity` on the plate ....................... p50 50.3
   *   + `translateZ(0)` instead .................................. p50 49.3
   *   + the plate escaping the animated ancestor entirely ......... p50 50.3
   *   + the plate at CONSTANT opacity, ramp removed ............... p50 50.3
   *   + the plate pre-mounted at rest (warm raster) ............... p50 83.5
   *   + a FLAT plate (no filter) with the same ramp ............... p50 33.2
   *   + the plate hidden (control) ............................... p50 33.2
   *   + `filter: blur(4px)` / `blur(8px)` instead of 16 ........... p50 83.6 / 67.5
   *   + the filter on only 8 of the 30 tiles ..................... p50 66.4
   *   + a 1/16-size plate scaled back up 16×, no filter ........... p50 66.5
   *
   * THE RAMP IS FREE AND THE SURFACE IS THE PRICE. A flat layer with the identical
   * opacity ramp measures the flight exactly (33.2 = the control); the same layer with
   * a `filter` on it costs a vsync per frame more, in every arrangement — promoted,
   * unpromoted, inside or outside the animated box, ramped or held, thirty surfaces or
   * eight, radius 16 or 4. That is the same "the price is the surface count, not the
   * radius" verdict the Gaussian got, arrived at from the other side, and it is why
   * this flight still animates nothing but `transform`, `translate`, `scale` and
   * `opacity`, and why the way back to a real defocus is a BAKED small blurred variant
   * out of `/api/thumbnail?…&blur=16` — which the endpoint serves now, on its own cache
   * key, and which the flight mounts from a decoded bitmap. Its client-side cost is bounded by the
   * FLAT-plate row, because a decoded bitmap is free to paint.
   */
  /*
   * THERE IS STILL NO `blurMax`, NO `revealBlur` AND NO `veilOpacity`, AND THAT IS
   * THE RESULT, NOT AN OMISSION. Those three drove the RETIRED construction — a
   * Gaussian whose radius, or an alpha ramp whose area, was interpolated per frame on
   * thirty tiles. Both are recorded in `ui/GalleryGrid.vue`'s VEIL block with the
   * numbers, because the next person to reach for either of them deserves to know
   * what it costs at thirty tiles. What is left of the retreat is `shrinkScale`
   * above — a transform, the one property this engine will animate per frame for
   * free. A static blurred plate was tried after that and is recorded at
   * {@link TransitionConfig.shrinkScale} too; it is not here either.
   */
  readonly easing: {
    /** The contraction — accelerates out, lands softly. */
    readonly leave: string
    /**
     * The morph — the box morph's POSITION leg, the ghost's fade, and the wall's
     * height. Shared on purpose: a card's corner and the page's own swap must
     * arrive together.
     */
    readonly morph: string
    /**
     * The morph's SHAPE leg, and the tail: `easing.morph` with its second control
     * point lifted past 1, so the size overshoots ~3 % and settles back. THAT is the
     * tail («с таким хвостом») — the far edge of the card keeps moving after its
     * corner has arrived — and it is a deviation in the CURVE, never in the clock:
     * the two legs share `durations.morph` on purpose, because any temporal split
     * between them costs 50–69 px of overlap between stacked cards (measured; see
     * the class doc above).
     */
    readonly shape: string
    /**
     * THE REBUILD'S SIZE CURVE — the same leg, a different clock's worth of it.
     *
     * `easing.shape` is the PAGE CHANGE's tail: an overshoot that settles, bought for a
     * gesture where the card's position is still travelling. Read off its own control
     * points, it reaches 50 % at 0.32 of the phase, 90 % at 0.52 and 99 % at 0.63, and it
     * then spends the last third of the leg inside a 3.3 % overshoot. On a 220 px card that
     * overshoot is 0.26 px — invisible — so what is left is a size change that is over at
     * 63 % of the clock, on a leg whose whole job is to be the visible transformation.
     *
     * A rebuild therefore runs a symmetric ease-in-out on the same `--gv-morph`: 50 % at
     * 0.50, 90 % at 0.76, 99 % at 0.92 — the change uses ~90 % of the leg (~240 ms, ~14
     * frames at 60 fps) and lands without an overshoot, which a leg with no position
     * beside it has nothing to explain. MEASURED on the live wall (Firefox, 30 tiles): the
     * painted scale changed on **11–13 of the 19 frames** sampled inside `morph` at
     * 1440x900 and **6–8 of 13** at 2560x1080 — every sampled card, both directions. Published as `--gv-ease-shape` by {@link gridTransitionVars}
     * for `kind === 'rebuild'`, so the stylesheet still reads ONE name per leg and the two
     * numbers cannot be swapped by accident.
     */
    readonly rebuildShape: string
    /** The resolve — the picture returns early and settles gently. */
    readonly reveal: string
  }
  /**
   * The budget for the next page's images to decode — AND for the document's web
   * fonts. It is spent as the tail of `leave`: the picture contracts whether or not
   * the page is ready, and the swap frame waits for the remainder. A cold disk can
   * therefore only DELAY the swap, never let it paint undecoded pictures, and a font
   * that lands late can never move a caption row after the settle has read it.
   *
   * ── WHY 1000 AND NOT 420 (2026-11-22, the owner's cold-page report) ────────
   * «Нажимаю перейти, и у меня фотография уменьшается, дублёр не вызывается, и
   * перестройка алгоритма происходит очень резко». Measured against the live server
   * with the incoming page's thumbnails delayed 900 ms (Firefox, 1440x900; one page
   * change, sampled every frame): the outgoing ghost was painted for all 30 tiles,
   * the defocus for the 16 on screen — and **0 of 30 arriving `.gv-img` elements had
   * a decoded bitmap** from the swap frame until ~700 ms after the wall had landed.
   * The ghost dissolved over empty boxes and the photographs then popped in.
   *
   * The hold is not a delay the reader sees as nothing: `leave`'s end pose is the
   * contracted, defocused picture, which is exactly the beat the gesture is made of,
   * so waiting there IS the animation. 420 ms was measured on a warm cache, where the
   * decode resolves in the first frame and the number was never spent. On a cold page
   * 30 on-demand thumbnails do not arrive in 270 ms.
   *
   * The price is bounded and one-sided: a page holding one genuinely slow file waits
   * this long once (a failed decode is cached as settled, `warmImage`), and a warm
   * page pays nothing at all. Nothing here is on the wall's landing path.
   */
  readonly preloadTimeout: number
  /**
   * The rebuild's numbers — the flight a sidebar collapse (or a density / grid
   * mode pick) plays. Same phases, shorter budget, no ghost. See
   * {@link RebuildMotion}.
   */
  readonly rebuild: RebuildMotion
  /**
   * How long after the wall comes to rest its VISIBLE defocused twins are fetched,
   * in ms.
   *
   * This was `DEFOCUS_WARM_DELAY` in `ui/GalleryGrid.vue`; it lives here because it
   * is a duration and this file owns every duration the wall reads. Measured: a
   * burst started on the landing frame put its decodes inside the gesture's tail and
   * measured a vsync per frame worse than no warm queue at all — so it waits for the
   * landing's own re-raster to be over. Below ~300 ms it re-enters the flight.
   *
   * It does NOT apply to the first warm after mount: there is no landing to stay out
   * of, and a reader who pages before it has run gets a defocus with no bitmap under
   * it (the cold-page defect — see `preloadTimeout`).
   */
  readonly defocusWarmDelay: number
  /** Move focus to the first tile when the flight lands. */
  readonly focus: boolean
}

export const GRID_TRANSITION: TransitionConfig = {
  // THE OWNER'S OWN GESTURE IS THE DEFAULT. «я бы хотел юзать ту с деформациями,
  // которая у нас была для смены через пагинацию» — so `deform`, and `veil` is
  // one field away rather than deleted.
  motion: 'veil',
  deform: {
    travel: 34,
    lift: 14,
    tilt: 7,
    step: 20,
    maxSpan: 160,
    scale: 0.86,
    // `shrink` must fit inside `durations.leave` (150 ms) or the swap lands on a
    // picture that is still sliding. It was 80 of a 200/130/170 budget when the
    // contraction shared the phase with the defocus; with the defocus retired the
    // leg keeps its own head start and the remaining 70 ms are the wave's.
    shrink: 80,
  },
  // 490 ms of gesture, down from 940. See the `durations` doc: `morph` kept the
  // largest share because the box morph lives there, and `leave` gave up the most
  // because a contraction plus a 16 px defocus is legible well before 200 ms.
  durations: { leave: 150, morph: 200, reveal: 140 },
  stagger: 0,
  maxStagger: 0,
  swapStagger: 5,
  shrinkScale: 0.75,
  easing: {
    leave: 'cubic-bezier(0.4, 0, 0.2, 1)',
    morph: 'cubic-bezier(0.4, 0, 0.2, 1)',
    // The tail: `morph`'s curve with y2 lifted from 1 to 1.25 — a ~3 % overshoot
    // that settles back in the last ~40 ms. Measured cost on the occupied-box
    // inversion: 0 px of overlap anywhere (2026-11-15); with the shape on a temporal
    // LEAD instead it is 50–69 px. This number IS the trade.
    shape: 'cubic-bezier(0.4, 0, 0.2, 1.25)',
    // The rebuild's size leg: no overshoot, and the change spread over the leg instead
    // of spent in its first fifth. See the field's doc for the measurement.
    rebuildShape: 'cubic-bezier(0.5, 0, 0.5, 1)',
    reveal: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  preloadTimeout: 1000,
  // 640 ms of gesture — LONGER than the page change's 490, deliberately. See
  // `RebuildMotion`: the three beats are serialised (blur complete, then travel, then
  // resolve) because the owner asked to watch each one, and a rebuild squeezed into the
  // page change's budget puts the travel back inside a partly-sharp window. `morph` is
  // the travel leg and therefore the longest of the three.
  rebuild: {
    // 180 / 260 / 200 = 640 мс. Сумма БОЛЬШЕ пагинации (490) — осознанная смена
    // контракта, а не дрейф: у смены страницы ноги перекрываются по смыслу (фото
    // сжимается И страница меняется под ним), а здесь каждая нога должна быть видна
    // отдельно. `leave` = 180 — кривая блюра заканчивается ровно на кадре подмены,
    // поэтому боксы начинают ехать на 100 % размытия. `morph` = 260 — это и есть
    // переезд (прежние 90 были «удержанием», и именно поэтому владелец не видел
    // изменения рамки: «Изменения карточки НЕ происходит»). `reveal` = 200 — возврат.
    durations: { leave: 180, morph: 260, reveal: 200 },
    // 140 ms — the panel's own 160 ms, minus the 20 ms of margin the hand-over needs:
    // the glide has to be FINISHED on the swap frame or the pack write cuts it mid-curve
    // 160 ms of panel + the packer's 60 ms window + observer slack + the window's own
    // re-measure. Measured on the live wall, 2026-11-22: the commit lands ~260 ms after
    // the click at 1440x900 and ~570 ms at 2560x1080, so this is a ceiling, not a
    // budget. It is spent ONLY on the fallback path now: a rebuild handed a precomputed
    // pack (`RebuildTarget`) never waits, so this number is what a cold wall pays.
    // Timing out is not a nicer version of the gesture, it is no gesture at all.
    packWait: 900,
    // Half a column gutter at the widest density — enough to read as "from outside",
    // short enough that a card near the middle of the wall does not travel across it.
    enter: 48,
    // Three frames apart, so the blurred grounds come back one card per painted
    // frame instead of thirty in the landing frame. See `groundStep`.
    groundStep: 48,
  },
  defocusWarmDelay: 400,
  focus: true,
}

export function resolveGridTransition(override?: Partial<TransitionConfig>): TransitionConfig {
  if (override === undefined) return GRID_TRANSITION
  return {
    ...GRID_TRANSITION,
    ...override,
    durations: { ...GRID_TRANSITION.durations, ...override.durations },
    deform: { ...GRID_TRANSITION.deform, ...override.deform },
    easing: { ...GRID_TRANSITION.easing, ...override.easing },
    rebuild: {
      ...GRID_TRANSITION.rebuild,
      ...override.rebuild,
      durations: { ...GRID_TRANSITION.rebuild.durations, ...override.rebuild?.durations },
    },
  }
}

/**
 * The per-tile GEOMETRY stagger for a wave of `count` tiles.
 *
 * Always `0`, because `stagger` is `0` — a per-tile geometry delay is forbidden
 * (see {@link TransitionConfig.stagger} and the header). The clamp stays so the
 * number has exactly one source: `min(stagger, maxStagger / (n - 1))` is `0` for
 * every page size and every override that keeps `stagger` at its shipped value.
 * `1` or `0` tiles have nothing to stagger against, so the answer is `0` there too.
 *
 * THIS IS NOT THE STEP THE STYLESHEET USES. `--gv-step` is
 * {@link TransitionConfig.swapStagger} — the wave over the visible replacement —
 * and the two numbers are deliberately separate, because one is legal and the
 * other is the defect.
 */
export function transitionStep(config: TransitionConfig, count: number): number {
  if (!Number.isFinite(count) || count < 2) return 0
  return Math.min(config.stagger, config.maxStagger / (count - 1))
}

/**
 * The gap between two NEIGHBOURING tiles of the `deform` wave, in ms.
 *
 * This is the one stagger the restored gesture is built on, and it is legal for
 * exactly the reason {@link transitionStep}'s is not: it delays a `transform` /
 * `filter` / `opacity` on `.gv-media`, which is `inset: 0` INSIDE a clipped card
 * and is not a member of the pack. Nothing that has a placement is on a delay, so
 * no two boxes can be at different points of an interpolation and no gap can
 * shrink below `WALL_GAP`.
 *
 * Clamped like the old flight clamped it (`min(step, maxSpan / (n − 1))`), so a
 * wall with thirty tiles on screen does not spend 600 ms waiting for the wave:
 * the ceiling is the number that matters, the step is only its preference.
 */
export function deformStepFor(config: TransitionConfig, count: number): number {
  if (!Number.isFinite(count) || count < 2) return 0
  return Math.min(config.deform.step, config.deform.maxSpan / (count - 1))
}

/** The two per-tile transform vectors of one deform variant. */
export interface DeformVectors {
  /** Where the picture slides TO on its way out. Read in `leave`. */
  readonly out: string
  /** Where the arriving picture starts FROM. Read in `morph`. */
  readonly back: string
}

/**
 * The per-tile deformation, restored from the flight that had it (`978ad5e`,
 * «у каждой плитки свой --gv-fx: слайд, спин, переворот под блюром»).
 *
 * FOUR VARIANTS, chosen by the tile's rank in the visible wave, so the wall reads
 * as a wave with variety rather than as one synchronised move:
 *
 *   0  slide right        1  slide left
 *   2  rise + tilt        3  flip on its Y axis
 *
 * `out` and `back` are the SAME vector with the opposite sign — the picture leaves
 * to one side and the next one arrives from the other. That pair is what turns
 * the gesture into a slide-THROUGH rather than a bounce: the swap frame writes
 * `back` while the outgoing copy is still opaque over it, so
 * the change of side is invisible, and `reveal` then travels from `back` to rest.
 *
 * Every vector carries ALL FOUR transform functions (`translate3d`, `rotate`,
 * `rotateY`, `scale`), even the ones a variant leaves at zero, so two values can
 * be interpolated FUNCTION BY FUNCTION. A variant that emitted only
 * `translateX(34px)` against a rest of `translate(0,0) scale(1)` would fall back
 * to matrix interpolation, and a mirrored `rotateY` cannot be expressed that way.
 *
 * Deterministic, never random: the rank is stable for a slot across a flight, so
 * a card keeps its variant while it moves instead of re-rolling mid-air.
 */
export function deformVectorFor(rank: number, config: TransitionConfig): DeformVectors {
  const { travel, lift, tilt } = config.deform
  const flat = 'translate3d(0, 0, 0) rotate(0deg)'
  switch (((rank % 4) + 4) % 4) {
    case 0:
      return {
        out: `translate3d(${travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
        back: `translate3d(${-travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
      }
    case 1:
      return {
        out: `translate3d(${-travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
        back: `translate3d(${travel}px, 0, 0) rotate(0deg) rotateY(0deg)`,
      }
    case 2:
      return {
        out: `translate3d(0, ${lift}px, 0) rotate(${tilt}deg) rotateY(0deg)`,
        back: `translate3d(0, ${-lift}px, 0) rotate(${-tilt}deg) rotateY(0deg)`,
      }
    default:
      return {
        out: `${flat} rotateY(180deg)`,
        back: `${flat} rotateY(-180deg)`,
      }
  }
}

/**
 * The config projected to CSS custom properties, written inline on the wall.
 *
 * `--gv-step` here is `swapStagger` — the VEIL's wave over the visible
 * replacement. The wall re-publishes the same token with the CLAMPED deform step
 * while `motion` is `deform`, because only the wall knows how many tiles are on
 * screen; publishing the unclamped `deform.step` here would hand CSS a longer wave
 * than the JS waits for, which is the defect the previous flight shipped (29 slots
 * at 24 ms = 696 ms of delay against a 500 ms wait).
 *
 * `kind` picks WHICH `durations` block the three clocks resolve to — the only
 * difference between the page change and the rebuild. It is a parameter rather than
 * a second set of tokens (`--gv-morph-rebuild`, …) on purpose: the stylesheet reads
 * one name per phase, and a rebuild that published a parallel set would be a second
 * place for the two to disagree.
 */
export function gridTransitionVars(
  config: TransitionConfig,
  kind: FlightKind = 'page',
): Record<string, string> {
  const durations = kind === 'rebuild' ? config.rebuild.durations : config.durations
  return {
    // FROZEN NAMES. `--gv-shrink` / `--gv-reveal` / `--gv-ease-out` /
    // `--gv-ease-reveal` predate the phase rename and are whitelisted by
    // `GalleryPortTokensAndBackground.test.ts`; the CSS reads them. The mapping to
    // the honest config keys is here, in one place, and nowhere else.
    '--gv-shrink': `${durations.leave}ms`,
    // `--gv-morph` and `--gv-ease-morph` are back: they were dropped together with
    // the pass-2 hold, and `morph` is now both the swap AND the travel, so the
    // boxes, the wall's height and the ghost's fade all need the duration and the
    // curve the JS waits on.
    '--gv-morph': `${durations.morph}ms`,
    '--gv-reveal': `${durations.reveal}ms`,
    // The WAVE: `--gv-i` is a tile's rank among the tiles ON SCREEN, and this is
    // the gap between neighbours — owner's rule, 5 ms × the photo's number. It is
    // read by EXACTLY two rules: the ghost's dissolve in `morph` and the picture's
    // `filter`/`transform` in `reveal`. Never by a box property and never by
    // `leave` — the box morph starts on one frame for every tile. Keep writing it:
    // the stylesheet's `calc(var(--gv-i, 0) * var(--gv-step, 5ms))` falls back to
    // the same 5ms if the token ever stops being written, and a wall with no step
    // would drop the wave silently.
    '--gv-step': `${config.swapStagger}ms`,
    // The PICTURE's scale: read by the `leave` / `morph` rules on `.gv-media`, not
    // by `.gv-tile`'s. The photograph pulls back inside its card; the card's own box
    // is animated only by the box morph, on `--gv-from-*` and `--gv-ease-shape`,
    // which is a different thing (see `easing.shape`).
    //
    // ONE number, chosen by the mode: the deform gesture pulls back a little
    // further (`deform.scale`) than the veil does, and the stylesheet must not
    // learn about two of them.
    '--gv-scale': `${config.motion === 'deform' ? config.deform.scale : config.shrinkScale}`,
    // THE DEFORM'S CLOCK. `--gv-fx-shrink` is the contraction + slide leg, and it has
    // to fit inside `--gv-shrink` or the swap lands on a picture that is still moving.
    // The two defocus clocks that used to be published beside it
    // (`--gv-fx-blur-delay`, `--gv-blur-in`) went with the Gaussian — see
    // `DeformMotion`. Nothing is left to stage, so nothing is left to publish.
    '--gv-fx-shrink': `${config.deform.shrink}ms`,
    '--gv-ease-out': config.easing.leave,
    '--gv-ease-morph': config.easing.morph,
    // THE TAIL. The box morph runs TWO animations over the SAME `--gv-morph`: the
    // position on `--gv-ease-morph`, the size on this curve — the same shape with its
    // second control point lifted past 1, so the size overshoots ~3 % and settles
    // back while the corner has already arrived. Two curves, ONE clock: a split
    // clock costs 50–69 px of overlap between stacked cards (measured), this costs
    // 0 px (re-measured 2026-11-15 on the occupied-box inversion; the old 7.5 px
    // came from inverting a media box onto a tile that also carries its caption).
    // Read by `ui/GalleryGrid.vue`'s box keyframes and nowhere else.
    //
    // ── AND THE REBUILD READS A DIFFERENT ONE, UNDER THE SAME NAME ────────────
    // A page change's size leg has a position travelling beside it, so the overshoot
    // reads as a tail. A rebuild's has no position in `morph` at all, so the same curve
    // only ends the visible change early (99 % at 0.63 of the phase) and then settles an
    // invisible 0.26 px — so a rebuild publishes `easing.rebuildShape` here instead: the
    // change fills ~90 % of the leg. ONE name, one reader, no second token for the
    // stylesheet to forget.
    '--gv-ease-shape':
      kind === 'rebuild' ? config.easing.rebuildShape : config.easing.shape,
    '--gv-ease-reveal': config.easing.reveal,
    // THE GROUND'S RETURN CLOCK — read by ONE rule, `.gv-wall--flown[data-phase=
    // 'idle'] :deep(.gv-backdrop)` in `ui/GalleryGrid.vue`, where it multiplies the
    // tile's own index. It is a DELAY between cards, not a duration, which is why it
    // is not in a `durations` block: nothing is animated, the grounds are merely
    // allowed back one painted frame at a time. See `RebuildMotion.groundStep`.
    '--gv-ground-step': `${config.rebuild.groundStep}ms`,
  }
}

/** The four walls a card can enter from. Fixed order, and it is the tie-break. */
export type EnterEdge = 'top' | 'right' | 'bottom' | 'left'

/** A rectangle in the wall's own coordinate space — the packer's units, no DOM. */
export interface PackBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * WHICH EDGE OF THE PACK a newly revealed card enters from.
 *
 * A rebuild that WIDENS the wall (a sidebar collapse) gives the pack more columns,
 * so cards that were below the fold are pushed up into the frame — and a freshly
 * assembled pack must not simply appear. Each such card slides in from the wall edge
 * NEAREST ITS OWN CENTRE, which is the reading the owner asked for («она выезжает —
 * скажем, сверху; для другой карточки может снизу или с другой стороны, зависит от
 * высоты экрана»): a card landing at the right of the wall enters from the right, one
 * that came up from below enters from below, and the travel stays short enough to
 * read as an arrival rather than as a flight across the wall.
 *
 * PURE, and that is the point: it takes the pack's own numbers (which `masonry.ts`
 * produced) and the box's, and returns a name. No rect, no viewport, no measurement
 * — so the swap frame reads nothing from the layout, and the rule is testable
 * without a browser.
 *
 * Ties resolve in {@link EnterEdge} order (top, right, bottom, left), so a card dead
 * centre in a square pack always enters from the top instead of flipping between
 * frames.
 */
export function enterEdgeFor(box: PackBox, pack: { readonly width: number; readonly height: number }): EnterEdge {
  const centreX = box.x + box.width / 2
  const centreY = box.y + box.height / 2
  const distances: Readonly<Record<EnterEdge, number>> = {
    top: Math.abs(centreY),
    right: Math.abs(pack.width - centreX),
    bottom: Math.abs(pack.height - centreY),
    left: Math.abs(centreX),
  }
  const order: readonly EnterEdge[] = ['top', 'right', 'bottom', 'left']
  let best: EnterEdge = 'top'
  for (const edge of order) {
    if (distances[edge] < distances[best]) best = edge
  }
  return best
}

