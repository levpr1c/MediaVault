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
  padding: 14px 18px 16px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  background: rgba(8, 10, 14, 0.72);
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
  color: #f4f6fa;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.35;
  text-align: center;
  animation: sfw-plate-in 180ms var(--ease-out, ease-out) both;
}

/* The tile's variant: the plate is a HINT on a surface that is 160-300px wide,
   so it stays a compact stamp rather than the lightbox's confirmation card. */
.sfw-plate--passive {
  gap: 0;
  max-width: min(200px, calc(100% - 16px));
  padding: 7px 11px;
  border-radius: 10px;
  background: rgba(8, 10, 14, 0.62);
  box-shadow: none;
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

.sfw-plate__btn {
  min-width: 72px;
  padding: 7px 18px;
  border: none;
  border-radius: 8px;
  background: #6366f1;
  color: #fff;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition:
    background 140ms var(--ease-out, ease-out),
    transform 140ms var(--ease-out, ease-out);
}

.sfw-plate__btn:hover {
  background: #7a7df3;
}

.sfw-plate__btn:active {
  transform: scale(0.97);
}

.sfw-plate__btn:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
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
