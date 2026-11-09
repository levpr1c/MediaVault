<script setup lang="ts">
/**
 * SfwPlate — the plate drawn over a masked preview.
 *
 * ── ONE CONTROL, AND IT NAMES ITS ACTION (owner, 2026-11-10) ────────────────
 * The plate used to be a hint plus a second, generic «ОК» button under it. The
 * owner's verdict, verbatim: «просто сделай кнопку show foto, убери OK везде в
 * подобных кнопках и местах». So the action IS the button now: one press, one
 * label, no confirmation step that repeats what the label already said. The same
 * sweep removed nothing else — every dialog's Cancel is the only escape from it
 * and had to stay.
 *
 * ── WHY THE INTERACTIVE ROOT IS A `<button>` AND THE STAMP IS A `<span>` ────
 * The two callers differ in who owns the control:
 *
 *   · `interactive` (default) — the lightbox and the comic reader, where the
 *     plate floats in a plain `<div>` layer. Here the plate OWNS the press, so
 *     its root is `<button type="button">`: one focus stop, one accessible name,
 *     no nested control to trap a keystroke in.
 *   · `:interactive="false"` — the label of a control somebody else made a real
 *     button: the gallery wall's reveal (`GalleryGrid.vue`'s `.gv-sfw-reveal`,
 *     which is a sibling of the tile, never a child of it), `SfwVeil`, the admin
 *     modals. Here the plate is pure text in a `<span>`: it adds no focus stop,
 *     and the button around it takes its accessible name from this label.
 *
 * ── THE COPY IS LANGUAGE-AWARE, NOT i18n ─────────────────────────────────────
 * This file is compiled into the lightbox IIFE build, which registers NO i18n
 * instance (`static/vue/src/shared/AGENTS.md`). `sfwCopy()` reads the one signal
 * both builds already agree on — `<html lang>` — so a Russian page prints the
 * owner's «Показать фото» and an English one prints "Show photo". A caller with
 * its own catalogue can still override `label`.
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
 *     the stamp variant keeps the 88% mix, since it is a stamp on a small box;
 *   · a 1px hairline — 8% of the primary at rest on the stamp, 22% on the action,
 *     because at rest the action has to read as a CONTROL and not as a caption;
 *   · the two-layer shadow stack, `0 1px 2px` then `0 4px 8px`;
 *   · 8-10px corners: 10 on the plate, 8 on the stamp;
 *   · 600 weight, the `.gv-btn[aria-pressed='true']` / pager `[aria-current]`
 *     weight.
 *
 * The action's INK is `#d6d7ff` — `--v2c-on-primary-container`, the value the
 * selected plate uses in both gallery themes. That wash is measured at 10.9:1 on
 * the composited plate, far above the 4.5:1 floor the gallery holds this ink to,
 * and it is the ink the plate's previous confirm button already wore. The press
 * is stated in PAINT and in the shadow, never in geometry: the toolbar the plate
 * mirrors does not scale its own buttons, so neither does this file.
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
    /** The action's own text. Defaults to the page language's copy. */
    label?: string
    /** Render the plate as a control of its own. `false` inside a tile, which is itself a button. */
    interactive?: boolean
  }>(),
  {
    label: undefined,
    interactive: true,
  },
)

const emit = defineEmits<{
  /** The reader pressed the plate. Only ever emitted by the interactive variant. */
  reveal: []
}>()
</script>

<template>
  <button
    v-if="interactive"
    class="sfw-plate sfw-plate--action"
    type="button"
    data-interactive="true"
    data-testid="sfw-plate"
    @click.stop.prevent="emit('reveal')"
  >
    <span class="sfw-plate__label">{{ label ?? sfwCopy().label }}</span>
  </button>
  <span
    v-else
    class="sfw-plate sfw-plate--passive"
    data-interactive="false"
    data-testid="sfw-plate"
  >
    <span class="sfw-plate__label">{{ label ?? sfwCopy().label }}</span>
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
  gap: 0;
  max-width: min(240px, 80%);
  padding: 9px 16px;
  /* `GalleryPagination.css:117` — the gallery's edge colour: 8% of the primary,
     never the raw accent as a line colour. The action variant raises it below. */
  border: 1px solid rgba(99, 102, 241, 0.08);
  /* 10, not the pager card's 13: this box is one control tall, and 13 on that
     height reads as a capsule. Inside the 8-10 range the toolbar's own radius
     takes. */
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
  /* 600: `.gv-btn[aria-pressed='true']`'s weight, and inside the font family's
     100-700 range, so the face is real and not a synthesised bold. */
  font-weight: 600;
  line-height: 1.35;
  text-align: center;
  animation: sfw-plate-in 180ms var(--ease-out, ease-out) both;
}

/*
  THE ACTION (owner, 2026-11-10): the plate is a BUTTON, and there is nothing
  else in it. 34px tall — the toolbar's own control height plus the 1px box — so
  it is a comfortable pointer target on top of a photograph without becoming a
  banner. The 22% hairline is `.gv-btn:hover`'s edge: at rest this control has to
  read as pressable, and the stamp's 8% reads as a caption.
*/
.sfw-plate--action {
  min-height: 34px;
  /* 4px, and 8px vertically: a 16px radius on a 34px box is a capsule, and the
     toolbar's own buttons are rectangles. */
  padding: 6px 16px;
  border-color: rgba(99, 102, 241, 0.22);
  /* `--v2c-on-primary-container`, the pressed-plate ink: 10.9:1 on this fill. */
  color: #d6d7ff;
  cursor: pointer;
  /* The gallery's own three-property list (`SettingsToolbar.css:186-188`):
     colour, edge and fill, so the hover fades rather than snapping. Gated below. */
  transition:
    color 160ms ease,
    border-color 160ms ease,
    background-color 160ms ease,
    box-shadow 160ms ease;
}

/* `.gv-btn:hover` — the edge lights up and the plate lifts off the photograph. */
.sfw-plate--action:hover {
  border-color: rgba(99, 102, 241, 0.45);
  background: #1f2231;
  color: #e6e7ff;
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.5),
    0 6px 14px rgba(0, 0, 0, 0.5);
}

/* Pressed: the plate settles back down and the fill takes the primary's wash —
   `SettingsToolbar.css:229-236`'s selected plate, in literals. No transform: the
   toolbar states a press in paint, not in geometry. */
.sfw-plate--action:active {
  border-color: rgba(99, 102, 241, 0.55);
  background: #12131b;
  color: #ffffff;
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.45),
    0 2px 4px rgba(0, 0, 0, 0.45);
}

/* `.gv-btn:focus-visible` (`SettingsToolbar.css:239-241`). */
.sfw-plate--action:focus-visible {
  outline: 2px solid #6366f1;
  outline-offset: 2px;
}

/* The stamp's variant: the plate is a HINT on a surface that is 160-300px wide,
   so it stays a compact stamp rather than a control. Same material, smaller box:
   the pager card's 88% surface mix (12% of a photograph behind an 11px stamp is
   not the menu's legibility problem), the same hairline, and the toolbar button's
   own 8px corner. */
.sfw-plate--passive {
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

  .sfw-plate--action {
    transition: none;
  }
}
</style>
