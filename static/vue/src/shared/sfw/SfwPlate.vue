<script setup lang="ts">
/**
 * SfwPlate — the plate drawn over a masked preview.
 *
 * ── WHY THE ROOT IS A `<span>` AND THE BUTTON IS OPTIONAL ───────────────────
 * The plate is drawn INSIDE a control the caller already owns, and that control
 * is a `<button>` in both places it appears, so a second button in here would be
 * invalid HTML with no tab stop of its own. The SAME plate therefore serves two
 * callers with one difference:
 *
 *   · `interactive` (default) — the lightbox and the comic reader, where the
 *     plate sits in a plain `<div>` and carries its own «ОК» button. This is the
 *     owner's literal request: click the photo, press OK.
 *   · `:interactive="false"` — the label of a control somebody else made a real
 *     button: the gallery wall's reveal (`GalleryGrid.vue`'s `.gv-sfw-reveal`,
 *     which is a sibling of the tile, never a child of it) and content-mgmt's
 *     `SfwVeil`. Here the plate is pure text: it adds no focus stop, and the
 *     button around it takes its accessible name from this label.
 *
 * ── THE COPY IS LANGUAGE-AWARE, NOT i18n ─────────────────────────────────────
 * This file is compiled into the lightbox IIFE build, which registers NO i18n
 * instance (`static/vue/src/shared/AGENTS.md`). `sfwCopy()` reads the one signal
 * both builds already agree on — `<html lang>` — so a Russian page prints the
 * owner's «Показать фото» / «ОК» and an English one prints "Show photo" / "OK".
 * A caller with its own catalogue can still override `label` / `button-label`.
 *
 * ── MOTION ──────────────────────────────────────────────────────────────────
 * One short fade, and it is the only motion this file declares. It is gated by
 * `prefers-reduced-motion` in this same file, so the plate still appears for a
 * reader who asked for less motion — it just arrives without the fade.
 *
 * ── THE MATERIAL IS THE GALLERY TOOLBAR'S (owner, 2026-11-09) ────────────────
 * «кнопку show сделай в дизайне toolbar с gallery v2». The plate is no longer a
 * card with its own recipe: it is the gallery's ONE floating-plate material, the
 * same one `.gv-pagination[data-placement='below-wall']` and the sort menu wear
 * (`views/gallery/ui/GalleryPagination.css:114-121` and
 * `views/gallery/ui/SettingsToolbar.css` `.gv-menu`, token for token):
 *
 *   · an OPAQUE surface fill — the menu's choice, not the pager card's 88% mix,
 *     because this plate floats over a PHOTOGRAPH and 12% of a bright photo
 *     through a plate's own text is the legibility bug the menu's comment names;
 *     the tile variant keeps the 88% mix, since it is a stamp on a small box;
 *   · a 1px `8%`-of-primary hairline — the gallery's edge colour, never the raw
 *     accent as a line colour;
 *   · the two-layer shadow stack, `0 1px 2px` then `0 4px 8px`;
 *   · 8-10px corners: 10 on the card, 8 on the stamp and on the button
 *     (`.gv-btn`'s own 8, chosen there because the control is 30px tall);
 *   · 600 weight, the `.gv-btn[aria-pressed='true']` / pager `[aria-current]`
 *     weight.
 *
 * The CONFIRM BUTTON is a `.gv-btn`: transparent at rest behind the same
 * `1px solid transparent` box, the 22%-mix hairline on hover, and the SELECTED
 * PLATE — `background: rgba(99,102,241,0.12)` (the M3 `primary-container` wash,
 * the identical value in both gallery themes) with `#d6d7ff` ink
 * (`on-primary-container`) — while pressed. That is
 * `SettingsToolbar.css:229-236`, the owner's 2026-11-05 "the selected control
 * wears the pager's plate" rule, restated here because `--v2c-*` does not exist
 * in the lightbox IIFE. The scale-down on `:active` is gone with it: the toolbar
 * states its press in paint, not in geometry, so the plate declares no transform
 * to gate.
 *
 * LITERAL COLOURS, not tokens — the reason above `background` in the stylesheet.
 * They are the DARK-tier values (`--v2c-surface` `#1a1c26`, `--v2c-on-surface`
 * `#e2e3ee`, `--v2c-primary` `#6366f1`), which is what every surface this plate
 * is drawn on already is: the lightbox, the gallery wall, the comic reader. On a
 * light-theme admin or content-mgmt card the stamp stays a dark control, exactly
 * as the previous `rgba(8,10,14,0.62)` recipe did.
 */
import { sfwCopy } from './index'

withDefaults(
  defineProps<{
    /** The hint printed on the plate. Defaults to the page language's copy. */
    label?: string
    /** The confirm button's own text. Only rendered when `interactive`. */
    buttonLabel?: string
    /** Render the confirm button. `false` inside a tile, which is itself a button. */
    interactive?: boolean
  }>(),
  {
    label: undefined,
    buttonLabel: undefined,
    interactive: true,
  },
)

const emit = defineEmits<{
  /** The reader confirmed. Only ever emitted by the interactive plate. */
  reveal: []
}>()
</script>

<template>
  <span
    class="sfw-plate"
    :class="{ 'sfw-plate--passive': !interactive }"
    :data-interactive="interactive ? 'true' : 'false'"
    data-testid="sfw-plate"
  >
    <span class="sfw-plate__label">{{ label ?? sfwCopy().label }}</span>
    <button
      v-if="interactive"
      class="sfw-plate__btn"
      type="button"
      data-testid="sfw-plate-ok"
      @click.stop.prevent="emit('reveal')"
    >
      {{ buttonLabel ?? sfwCopy().ok }}
    </button>
  </span>
</template>

<style scoped>
/*
  Literal values, not build tokens: this plate ships in the mediavault SPA AND in
  the lightbox IIFE, and the token dialects of the six builds are not portable
  (`--text` here, `--fg` there, no shared token file at all). A colour invented
  once is honest; a `var()` that resolves nowhere is transparent.
*/
.sfw-plate {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: min(240px, 80%);
  padding: 12px 14px 14px;
  /* `GalleryPagination.css:117` — the gallery's edge colour: 8% of the primary,
     never the raw accent as a line colour. */
  border: 1px solid rgba(99, 102, 241, 0.08);
  /* 10, not the pager card's 13: this box is ~86px tall (a label plus a 30px
     button), and 13 on that height reads as a capsule. Inside the 8-10 range the
     toolbar's own radius takes. */
  border-radius: 10px;
  /* OPAQUE `--v2c-surface` `#1a1c26` — the sort menu's material
     (`SettingsToolbar.css` `.gv-menu`), chosen over the pager card's 88% mix
     because this plate floats over a photograph. */
  background: #1a1c26;
  /* `GalleryPagination.css:118-120` / `.gv-menu`'s stack, token for token:
     `--v2c-shadow` is `rgba(0,0,0,0.45)` on the dark tier. */
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.45),
    0 4px 8px rgba(0, 0, 0, 0.45);
  color: #e2e3ee;
  font-family: inherit;
  font-size: 13px;
  /* 600: `.gv-btn[aria-pressed='true']`'s weight, and inside `medeo-font/sans.css`'s
     100-700 range, so the face is real and not a synthesised bold. */
  font-weight: 600;
  line-height: 1.35;
  text-align: center;
  animation: sfw-plate-in 180ms var(--ease-out, ease-out) both;
}

/* The tile's variant: the plate is a HINT on a surface that is 160-300px wide,
   so it stays a compact stamp rather than the lightbox's confirmation card. Same
   material, smaller box: the pager card's 88% surface mix (12% of a photograph
   behind an 11px stamp is not the menu's legibility problem), the same hairline,
   and the toolbar button's own 8px corner. */
.sfw-plate--passive {
  gap: 0;
  max-width: min(200px, calc(100% - 16px));
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(26, 28, 38, 0.88);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

/* `nowrap`, and it is a MEASURED fix rather than tidying. The gallery renders
   this plate inside a shrink-to-fit button (the reveal control is only as big as
   the stamp, so the rest of the picture stays clickable), and `max-width` above
   is a percentage of a width that is itself derived from this text — a cyclic
   dependency the browser settles at MIN-CONTENT, which wrapped the hint onto two
   lines ("Show" / "photo") in Firefox at 1440x900. With the label's max-content
   equal to its min-content there is nothing to break, so the stamp stays one
   line. The label is always this short hint; a caller with a long override still
   gets the 200px cap and can wrap by overriding this. */
.sfw-plate--passive .sfw-plate__label {
  white-space: nowrap;
}

.sfw-plate__label {
  display: block;
}

/*
  THE CONFIRM BUTTON IS A `.gv-btn` (`views/gallery/ui/SettingsToolbar.css:166-190`).
  Resting: transparent inside a `1px solid transparent` box, so switching state
  cannot reflow the plate.
*/
.sfw-plate__btn {
  min-width: 72px;
  padding: 5px 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  /* `--v2c-on-surface-variant` `#9395a6`, the toolbar button's resting ink. */
  color: #9395a6;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  cursor: pointer;
  /* The gallery's own three-property list (`SettingsToolbar.css:186-188`):
     colour, edge and fill, so a selection fades rather than snapping. Gated below. */
  transition:
    color 200ms ease,
    border-color 200ms ease,
    background-color 200ms ease;
}

/* `.gv-btn:hover` — the 22%-mix hairline and the on-surface ink. */
.sfw-plate__btn:hover {
  border-color: rgba(99, 102, 241, 0.22);
  color: #e2e3ee;
}

/* THE SELECTED PLATE, pressed — `SettingsToolbar.css:229-236` verbatim in
   literals: `--v2c-primary-container` (the 12% wash, identical in both gallery
   themes) plus `--v2c-on-primary-container` (`#d6d7ff`) and 600 weight. Measured
   pair: 10.9:1 on the composited plate, far above the 4.5:1 floor the gallery
   holds this ink to. */
.sfw-plate__btn:active {
  border-color: rgba(99, 102, 241, 0.22);
  background: rgba(99, 102, 241, 0.12);
  color: #d6d7ff;
  font-weight: 600;
}

/* `.gv-btn:focus-visible` (`SettingsToolbar.css:239-241`). */
.sfw-plate__btn:focus-visible {
  outline: 2px solid #6366f1;
  outline-offset: 1px;
}

@keyframes sfw-plate-in {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .sfw-plate {
    animation: none;
  }

  .sfw-plate__btn {
    transition: none;
  }
}
</style>
