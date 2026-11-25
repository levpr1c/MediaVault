<!-- GalleryCardStyleToggle — the settings owner of `show_gallery_tags` (Todo 25).
     A three-way choice between three LAYOUTS, not between amounts of metadata:
     `card` (Todo 23's permanent strip), `simple` (Todo 24's hover overlay) or
     `below` (the file name and chips in flow under the photo).

     ── THE KEY ALREADY EXISTED; NOBODY OWNED IT ──────────────────────────────
     `src/app/config.py:186` ships `'show_gallery_tags': False` and
     `settings_ops.py:36,111-112` already writes it. This component is the owner
     Todo 25 restored, not a new setting: it writes THAT key and no other, so
     there is no second owner to remove later.

     This component NEVER SPELLS the key. It calls `setGalleryCardStyle()`, and
     the two places that do spell `show_gallery_tags` are the store (the writer)
     and `useGalleryCardStyle.ts` (the reader). That is deliberate: a UI that
     builds its own patch object would be a second place a key name lives, and a
     key name spelled in four files is a key name that drifts. It is also why a
     second spelling — `gallery_card_style`, `card_style`,
     `show_tags_on_tile` — must never appear here; the store never grows a
     neighbour to `show_gallery_tags`.

     ── THE NAMING COLLISION, AND WHY THE LABEL AVOIDS IT ──────────────────────
     The gallery toolbar already shows a control labelled "card style"
     (`GalleryToolbar.vue:81-99`) — and that control is the store's `layout`
     (`masonry | bento`), the PACKING algorithm, per
     `useGalleryToolbarFilters.ts:19-25`. Same word, different meaning. So this
     group is named for what it changes, not for the word the toolbar borrowed:
     the label is about TILE TAGS and the three options describe WHERE the tags
     sit ("On tile" / "On hover" / "Below"). The hint is one line, and it only
     says where the chips land. This control is deliberately ABSENT from the
     toolbar.

     ── IT WRITES THE MODE, AND BACK-COMPAT IS THE BACKEND'S JOB ──────────────
     `setGalleryCardStyle(next)` posts `{show_gallery_tags: 'card' | 'simple' |
     'below'}`. The legacy bool is NOT what this control sends any more: a
     settings.json holding `true`/`false` is still read correctly by
     `useGalleryCardStyle.styleModeFor` (`true → card`, `false → simple`), and
     `settings_ops.normalize_gallery_tag_style` still accepts a bool unchanged,
     so any older client keeps working. Writing the mode string instead is what
     lets one key name three layouts without a second key.

     ── IT OWNS THE WRITE PATH AND NOTHING ELSE ───────────────────────────────
     The choice goes out through the store's existing `save()` — one POST to
     `/api/settings` whose body is exactly `{show_gallery_tags: <mode>}` — and
     the live value comes back from the same store. No local copy of the flag:
     a second local state is a second source of truth, which is the failure this
     whole task exists to remove. Re-clicking the active option is a no-op, so
     a double click never puts two POSTs on the wire.

     ── A REFUSED WRITE LEAVES THE CONTROL WHERE IT WAS ───────────────────────
     `save()` merges the patch into state only AFTER `mutateJson` resolves, so a
     network or backend refusal throws with the state untouched and the active
     option stays put. There is nothing to roll back, and the failure is
     surfaced through the same `settings.saveFailed` toast every other control
     on this page uses.

     ── THE GROUP WRAPS; IT DOES NOT RUN OFF THE CARD ──────────────────────────
     `HANDOFF §400`: the page's effects segment already reaches the edge of its
     card, and a control wider than its row loses its first and last characters
     silently. So this group is `flex-wrap: wrap` with `min-width: 0` on both
     buttons and `max-width: 100%` on the group: it reflows INSIDE the card
     instead of being shaved by it. Below 560px the row stacks — label above,
     the three options as a full-width grid.

     ── IT DOES NOT RESTYLE THE PAGE ──────────────────────────────────────────
     Every token is the settings build's own (`--accent`, `--surface2`,
     `--border`, `--radius`, `--text`, `--text2`), because this bundle's `:root`
     has no `--v2c-*` layer and copying a mediavault token name here would
     resolve to nothing. The parent card supplies the surface. -->
<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useSettingsStore } from '../stores/useSettingsStore'
import { useNotify } from '../../shared/notify'
import type { GalleryStyleMode } from '../../shared/galleryCardStyle'

const { t } = useI18n()
const store = useSettingsStore()
const { notify } = useNotify()

/**
 * The three layouts, not three amounts of metadata. Typed against the gallery's
 * OWN union — re-declaring `'card' | 'simple'` here is exactly the fork that let
 * a rename compile on this side and render nothing on the other, so it is
 * imported instead (both groups live under the single `settings` namespace).
 */
type CardMode = GalleryStyleMode

/**
 * Live value, straight from the store — never a local mirror. The store resolves
 * the LEGACY bool (`true` → `card`, `false`/`absent` → `simple`) as well as a
 * stored mode string, so a settings.json written by any earlier build still
 * highlights the right segment.
 */
const mode = computed<CardMode>(() => store.galleryCardStyle)

const OPTIONS: ReadonlyArray<{ value: CardMode; label: string }> = [
  { value: 'card', label: 'onTile' },
  { value: 'simple', label: 'onHover' },
  { value: 'below', label: 'below' },
]

async function choose(next: CardMode): Promise<void> {
  if (next === mode.value) return
  try {
    await store.setGalleryCardStyle(next)
    notify(t('settings.saved'), 'success')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    notify(t('settings.saveFailed', { error: message }), 'error')
  }
}
</script>

<template>
  <div class="gcs" :data-card-style="mode">
    <div class="gcs__text">
      <div class="gcs__label">{{ t('settings.galleryCardStyle.label') }}</div>
      <p class="gcs__hint">{{ t('settings.galleryCardStyle.hint') }}</p>
    </div>
    <div
      class="gcs__seg"
      role="group"
      data-testid="gallery-card-style"
      :aria-label="t('settings.galleryCardStyle.label')"
    >
      <button
        v-for="option in OPTIONS"
        :key="option.value"
        type="button"
        class="gcs__btn"
        :class="{ 'gcs__btn--on': mode === option.value }"
        data-testid="gallery-card-style-option"
        :data-card-style-option="option.value"
        :aria-pressed="mode === option.value ? 'true' : 'false'"
        @click="choose(option.value)"
      >
        {{ t(`settings.galleryCardStyle.${option.label}`) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* Same row grammar as SettingsApp's `.st-row`: label left, control right, and
   the two stack below 560px. The parent's label/hint classes are `scoped` there,
   so the pair's typography is repeated here instead of borrowed. */
.gcs {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  padding: 12px 0;
  min-width: 0;
}

.gcs__text {
  min-width: 0;
}

.gcs__label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--text, #e0e0e0);
}

.gcs__hint {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2, #999);
}

.gcs__seg {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  max-width: 100%;
  min-width: 0;
  padding: 3px;
  background: var(--surface2, #2a2a2a);
  border: 1px solid var(--border, #333);
  border-radius: var(--radius, 8px);
}

/* `flex: 1 1 auto` + `min-width: 0`: the three buttons share the row, each keeps
   its own width down to the text, and the group wraps rather than overflowing. */
.gcs__btn {
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 12px;
  border: 1px solid transparent;
  border-radius: calc(var(--radius, 8px) - 3px);
  background: transparent;
  color: var(--text2, #999);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.gcs__btn:hover:not(.gcs__btn--on) {
  color: var(--text, #e0e0e0);
}

.gcs__btn--on {
  background: color-mix(in srgb, var(--accent, #64b5f6) 12%, transparent);
  border-color: var(--accent, #64b5f6);
  color: var(--accent, #64b5f6);
}

.gcs__btn:focus-visible {
  outline: none;
  border-color: var(--accent, #64b5f6);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #64b5f6) 22%, transparent);
}

@media (max-width: 560px) {
  .gcs {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .gcs__seg {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .gcs__btn { min-height: 44px; }
}

@media (prefers-reduced-motion: reduce) {
  .gcs__btn { transition: none; }
}
</style>