<script setup lang="ts">
/**
 * SfwToggle — content-mgmt's switch for the client-side SFW mask.
 *
 * ── WHY A BUTTON AND NOT A SWITCH-TRACK ──────────────────────────────────────
 * Both homes for it are 32px chrome rows: `AppHeader`'s `#actions` (rendered
 * below a 2:1 aspect ratio) and the shell sidebar's footer (rendered above it).
 * A 38px track plus a 12px label does not fit either without pushing the row
 * over. So this is the shell's own control shape — `.cm-theme-btn`'s 32px
 * pill on `--surface2` — with `role="switch"` + `aria-checked` carrying the
 * state. A pressed-looking pill an assistive reader announces as "switch,
 * checked" is the same bargain the gallery's track makes with less furniture.
 *
 * The glyph is the state, not decoration: an eye WITH the slash while the mask
 * is on (content hidden), a plain eye while it is off. In the header the words
 * follow the glyph; in the 220px sidebar rail the button is icon-only and its
 * accessible name / tooltip carry the wording (`cm.sfw.label`).
 *
 * ── NO SERVER, NO STORE ──────────────────────────────────────────────────────
 * `sfwEnabled` is the shared module's `ref` — the same one the gallery SPA, the
 * shared lightbox and every masked surface in this build read, so flipping it
 * here repaints a tag-manager card, a scan result and a comic page at once.
 * Persistence is one `localStorage` byte inside that module; this file writes
 * nothing.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhEye, PhEyeSlash } from '@phosphor-icons/vue'
import { sfwEnabled, toggleSfwEnabled } from '../../shared/sfw'

withDefaults(
  defineProps<{
    /** Drop the text label — for the 32px sidebar footer row. */
    iconOnly?: boolean
  }>(),
  { iconOnly: false },
)

const { t } = useI18n()

const on = computed<boolean>(() => sfwEnabled.value)
</script>

<template>
  <button
    class="cm-sfw-toggle"
    :class="{ 'cm-sfw-toggle--on': on, 'cm-sfw-toggle--icon': iconOnly }"
    type="button"
    role="switch"
    data-testid="cm-sfw-toggle"
    :aria-checked="on ? 'true' : 'false'"
    :aria-label="t('cm.sfw.label')"
    :title="t('cm.sfw.hint')"
    data-ripple
    @click="toggleSfwEnabled()"
  >
    <PhEyeSlash v-if="on" :size="18" aria-hidden="true" />
    <PhEye v-else :size="18" aria-hidden="true" />
    <span v-if="!iconOnly" class="cm-sfw-toggle__label">{{ t('cm.sfw.label') }}</span>
  </button>
</template>

<style scoped>
/* `.cm-theme-btn`'s recipe: 32px, hairline on --surface2, --radius. */
.cm-sfw-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  position: relative;
  overflow: hidden;
  height: 32px;
  min-width: 32px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.cm-sfw-toggle:hover {
  background: var(--surface3);
  color: var(--text);
}

.cm-sfw-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* ON: the shell's single accent language — the same amber wash and hairline
   the active nav item and the active filter chip use. */
.cm-sfw-toggle--on {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--accent-glow);
  color: var(--accent);
}

.cm-sfw-toggle--on:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  color: var(--accent);
}

.cm-sfw-toggle--icon {
  flex: 0 0 auto;
  padding: 0 7px;
}

@media (max-width: 900px) {
  /* At the width where the header's nav labels collapse, the switch keeps its
     glyph and drops its words — the pill must not be the thing that overflows
     the bar it sits in. The name survives in `aria-label` / `title`. */
  .cm-sfw-toggle__label {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cm-sfw-toggle {
    transition: none;
  }
}
</style>
