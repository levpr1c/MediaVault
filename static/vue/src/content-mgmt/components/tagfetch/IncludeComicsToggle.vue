<script setup lang="ts">
/**
 * IncludeComicsToggle — «Учитывать комиксы» / "Include comics".
 *
 * WHY A TRACK SWITCH AND NOT THE HEADER'S PILL: `SfwToggle` is a 32px pill in a
 * 32px chrome row, where words do not fit. This one sits in a panel, has room
 * for its own label, and governs a COUNT that changes right below it — a
 * switch-shaped control is what a reader recognises as "on/off", and the
 * adjacent counts are the feedback that it did something.
 *
 * WHY THE CONTROL OWNS ITS OWN COPY: the sentence is the whole explanation of
 * why the default is off (comic pages are pages of an archive, not standalone
 * files). Keeping it in the component means the auto screen gets the same
 * wording when it drops the same control in — see `includeComics.ts`.
 *
 * State and persistence live in `includeComics.ts`; this file only reads the
 * shared ref and calls the setter, so a flip here repaints every consumer.
 */
import { useI18n } from 'vue-i18n'
import { setIncludeComics, useIncludeComics } from './includeComics'

const { t } = useI18n()

const on = useIncludeComics()

function toggle(): void {
  setIncludeComics(!on.value)
}
</script>

<template>
  <div class="ic">
    <button
      type="button"
      class="ic-switch"
      :class="{ 'ic-switch--on': on }"
      role="switch"
      data-testid="tu-include-comics"
      :aria-checked="on ? 'true' : 'false'"
      :aria-label="t('cm.tagfetch.comicsToggle.label')"
      @click="toggle"
    >
      <span class="ic-track" aria-hidden="true">
        <span class="ic-knob" />
      </span>
      <span class="ic-label">{{ t('cm.tagfetch.comicsToggle.label') }}</span>
    </button>

    <p class="ic-hint">{{ t('cm.tagfetch.comicsToggle.hint') }}</p>
  </div>
</template>

<style scoped>
.ic {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

/* The whole row is the hit area: 32px tall, so the label is clickable and the
   control clears the pointer target a 18px track alone would not. */
.ic-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
  height: 32px;
  padding: 0 8px 0 4px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition), background var(--transition);
}

.ic-switch:hover {
  border-color: var(--glass-border);
  background: var(--surface2);
  color: var(--text);
}

.ic-switch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* ── The track. Off = recessed on --surface2; on = the build's amber.
   Radius is the BUTTON tier, not `--radius-pill`: pills are reserved for count
   badges in this build's scale (a control never borrows the badge tier). ── */
.ic-track {
  position: relative;
  flex: 0 0 auto;
  width: 32px;
  height: 18px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  transition: background var(--transition), border-color var(--transition);
}

.ic-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--text2);
  transition: transform var(--transition), background var(--transition);
}

/* ON: pigment on the track, and the knob travels the 32 − 2·2 − 12 = 14px
   track. `--accent-contrast` is the documented ink for amber fill
   (#f59e0b under white is 2.2:1). */
.ic-switch--on {
  color: var(--text);
}

.ic-switch--on .ic-track {
  border-color: transparent;
  background: var(--accent);
}

.ic-switch--on .ic-knob {
  transform: translateX(14px);
  background: var(--accent-contrast);
}

.ic-label {
  min-width: 0;
}

.ic-hint {
  margin: 0;
  max-width: 78ch;
  font-size: 12px;
  color: var(--text2);
  text-wrap: pretty;
}

@media (prefers-reduced-motion: reduce) {
  .ic-switch,
  .ic-track,
  .ic-knob {
    transition: none !important;
  }
}
</style>
