<script setup lang="ts">
/**
 * ComicsCatalogPager — the catalogue's page strip, rendered TWICE (above and below the
 * grid) from one component and one piece of state.
 *
 * ── WHY THIS IS NOT `GalleryPagination` IMPORTED ────────────────────────────────
 * The gallery's pager is not a pager component, it is the gallery store wearing a
 * pager's clothes: every read is `store.page`, `store.pageCount`, `store.pageEntries`,
 * `store.paginationVisible`, every write goes through `useGalleryPageUrl()` (which also
 * pushes `?page=N` history), and its own header says it must never hold a second copy
 * of that state. Mounting it here would mean mounting the gallery's store and its URL
 * hook on the comics route, and a `«»` that writes `?page=` into an address the comics
 * page does not read. So the BEHAVIOUR is mirrored, the component is not:
 *
 *   · windowed numbers with `'gap'` runs, with the current page on the tonal plate;
 *   · a numeric JUMP FIELD that reads as a field — a border at REST, a `Стр.` prefix
 *     inside the box, an accented caret — digits only, `inputmode="numeric"`, committed
 *     on `change` (Enter, or the blur that ends an edit), Escape reverts, clamped to
 *     `[1, pageCount]`;
 *   · double chevrons stepping `PAGE_STEP = 10` pages at each end, which is the coarse
 *     move; the two-digit field is the precise one;
 *   · the compact `« ‹ Стр.[3]/4 › »` form below 860px and the numbers strip above it,
 *     the same 860 the gallery's notch pager uses.
 *
 * The state lives in the view (`page` ref) and arrives as props; this component emits
 * `go` and clamps nothing outside its own draft, so the two instances physically
 * cannot disagree about where the reader is.
 *
 * ── THREE WIDTH FACTS THAT DECIDE THE SHAPES ───────────────────────────────────
 * 1. A phone is the only place the four step buttons, the field and the `/ 4` total
 *    share one row. At 360px the column is 344 (the view's 8px gutters), the card's
 *    `3px 10px` inset leaves 324, and the row is `4 × 40 + 62 + 26 + 4 × 4 = 264` at
 *    these sizes — 60px of slack, so nothing shrinks and the page cannot scroll
 *    sideways. The field is 44px tall there for the finger, and its type is 16px.
 * 2. 16px is not a phone preference: iOS zooms the whole page when ANY field under
 *    16px takes focus, and a 768px tablet is in this same compact state. So the field
 *    is 16px in the base rule, not only in the media query.
 * 3. The double chevrons leave at 860 because above it every page in the window is
 *    already one click away — the same redundancy argument the gallery recorded.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhCaretDoubleLeft,
  PhCaretDoubleRight,
  PhCaretLeft,
  PhCaretRight,
} from '@phosphor-icons/vue'
import { pageWindow } from './comicsCatalogFilter'

const props = defineProps<{
  page: number
  pageCount: number
  /** Which seam this instance fills; also what it publishes for a probe. */
  placement: 'above' | 'below'
}>()

const emit = defineEmits<{ go: [page: number] }>()

const { t } = useI18n()

/** How far the double chevrons move. A tenth of a collection, one press, no overshoot. */
const PAGE_STEP = 10

const items = computed(() => pageWindow(props.page, props.pageCount))
const canPrev = computed(() => props.page > 1)
const canNext = computed(() => props.page < props.pageCount)

/**
 * The page number as the reader is typing it. A mirror seeded from the prop and never
 * the other way round: writing every keystroke into `page` would navigate on the first
 * digit of `17` — a jump to 1 and then to 17 for one intention.
 */
const draft = ref(String(props.page))
watch(
  () => props.page,
  (next) => {
    draft.value = String(next)
  },
)

function goTo(target: number): void {
  emit('go', target)
}

function step(delta: number): void {
  goTo(props.page + delta)
}

/** Digits only, at most three of them, and the box is written back so a rejected key
 *  cannot leave an unparsed character on screen while the model already dropped it. */
function onInput(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  draft.value = target.value.replace(/\D/g, '').slice(0, 3)
  target.value = draft.value
}

/** `change` is Enter and the blur that ends an edit — one gesture to a reader. */
function commitDraft(): void {
  const wanted = Number(draft.value)
  if (!Number.isFinite(wanted) || wanted < 1) {
    draft.value = String(props.page)
    return
  }
  const target = Math.min(wanted, props.pageCount)
  draft.value = String(target)
  goTo(target)
}

/** Escape abandons the edit. Blurring afterwards fires `change` once more, which
 *  commits the reverted value — the page the reader is already on, so a no-op. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  draft.value = String(props.page)
  const target = event.target
  if (target instanceof HTMLInputElement) target.blur()
}
</script>

<template>
  <nav
    v-if="pageCount > 1"
    class="cc-pagination"
    role="navigation"
    :aria-label="t('mv.catalog.pagination', 'Pages')"
    :data-placement="placement"
    :data-testid="`catalog-pager-${placement}`"
  >
    <div class="cc-pagination__row">
      <!-- Coarse on the way in: ten pages back, then one. -->
      <button
        class="cc-pagination__step cc-pagination__jump"
        type="button"
        data-testid="catalog-page-jump-back"
        :aria-label="t('mv.catalog.pagerJumpBack', 'Back {n} pages', { named: { n: PAGE_STEP } })"
        :disabled="!canPrev"
        @click="step(-PAGE_STEP)"
      >
        <PhCaretDoubleLeft :size="14" aria-hidden="true" focusable="false" />
      </button>

      <button
        class="cc-pagination__step"
        type="button"
        data-testid="catalog-page-prev"
        :disabled="!canPrev"
        @click="step(-1)"
      >
        <PhCaretLeft :size="14" aria-hidden="true" focusable="false" />
        <span class="cc-pagination__step-label">{{ t('mv.catalog.pagerPrev', 'Prev') }}</span>
      </button>

      <!-- The resting form below 860px, and it is a CONTROL, not a readout. -->
      <span class="cc-pagination__compact">
        <span class="cc-pagination__status" aria-live="polite">
          {{ t('mv.catalog.pagerStatus', 'Page {page} of {pages}', { named: { page, pages: pageCount } }) }}
        </span>
        <label class="cc-pagination__field">
          <span class="cc-pagination__field-label" aria-hidden="true">{{
            t('mv.catalog.pagerFieldPrefix', 'p.')
          }}</span>
          <input
            class="cc-pagination__input"
            data-testid="catalog-page-picker"
            type="text"
            inputmode="numeric"
            maxlength="3"
            autocomplete="off"
            enterkeyhint="go"
            :value="draft"
            :aria-label="
              t('mv.catalog.pagerPageOf', 'Page {page} of {pages}', {
                named: { page, pages: pageCount },
              })
            "
            @input="onInput"
            @change="commitDraft"
            @keydown="onKeydown"
          />
        </label>
        <span class="cc-pagination__compact-total" aria-hidden="true">/ {{ pageCount }}</span>
      </span>

      <!-- The numbers strip, shown at 860 and above. -->
      <span class="cc-pagination__numbers">
        <template v-for="(item, i) in items" :key="`${item}-${i}`">
          <span v-if="item === 'gap'" class="cc-pagination__gap" aria-hidden="true">…</span>
          <button
            v-else
            class="cc-pagination__num"
            type="button"
            :data-page="String(item)"
            :aria-current="item === page ? 'page' : undefined"
            @click="goTo(item)"
          >{{ item }}</button>
        </template>
      </span>

      <button
        class="cc-pagination__step"
        type="button"
        data-testid="catalog-page-next"
        :disabled="!canNext"
        @click="step(1)"
      >
        <span class="cc-pagination__step-label">{{ t('mv.catalog.pagerNext', 'Next') }}</span>
        <PhCaretRight :size="14" aria-hidden="true" focusable="false" />
      </button>

      <!-- Coarse on the way out: ten pages on, then one. -->
      <button
        class="cc-pagination__step cc-pagination__jump"
        type="button"
        data-testid="catalog-page-jump-forward"
        :aria-label="t('mv.catalog.pagerJumpForward', 'Forward {n} pages', { named: { n: PAGE_STEP } })"
        :disabled="!canNext"
        @click="step(PAGE_STEP)"
      >
        <PhCaretDoubleRight :size="14" aria-hidden="true" focusable="false" />
      </button>

      <!-- Typing a page is not a phone-only wish: the strip grows one too at 860. -->
      <label class="cc-pagination__field cc-pagination__field--wide">
        <span class="cc-pagination__field-label" aria-hidden="true">{{
          t('mv.catalog.pagerFieldPrefix', 'p.')
        }}</span>
        <input
          class="cc-pagination__input"
          data-testid="catalog-page-field"
          type="text"
          inputmode="numeric"
          maxlength="3"
          autocomplete="off"
          enterkeyhint="go"
          :value="draft"
          :aria-label="
            t('mv.catalog.pagerPageOf', 'Page {page} of {pages}', {
              named: { page, pages: pageCount },
            })
          "
          @input="onInput"
          @change="commitDraft"
          @keydown="onKeydown"
        />
        <span class="cc-pagination__compact-total" aria-hidden="true">/ {{ pageCount }}</span>
      </label>
    </div>
  </nav>
</template>

<style scoped>
/* ─── The strip ───
   `GalleryPagination`'s below-wall card, transcribed: one centred pill, `3px 10px`
   inset, radius 13, 88% surface, an 8% accent hairline, the two-layer shadow.
   No `max-width` — full-bleed, like every other surface in this build. */
.cc-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
}

.cc-pagination__row {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 3px 10px;
  border-radius: 13px;
  background: color-mix(in srgb, var(--v2c-surface, #1a1c26) 88%, transparent);
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  box-shadow:
    0 1px 2px var(--v2c-shadow, rgba(0, 0, 0, 0.45)),
    0 4px 8px var(--v2c-shadow, rgba(0, 0, 0, 0.45));
}

.cc-pagination__step,
.cc-pagination__num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md, 12px);
  background: transparent;
  font-family: inherit;
  color: var(--v2c-on-surface-variant, #9395a6);
  cursor: pointer;
  transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
}

.cc-pagination__step {
  gap: 4px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid transparent;
  font-size: 12px;
}

.cc-pagination__step:disabled {
  opacity: 0.3;
  cursor: default;
  pointer-events: none;
}

/* The word is the button's accessible name. Below 860 it is clipped, not removed, so
   the compact row is chevrons only while the name survives the width. */
.cc-pagination__step-label {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.cc-pagination__num {
  min-width: 30px;
  height: 30px;
  padding: 0 6px;
  border: 1px solid transparent;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.cc-pagination__step:hover:not(:disabled),
.cc-pagination__num:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--v2c-on-surface, #e2e3ee);
}

.cc-pagination__num[aria-current='page'] {
  background: var(--v2c-primary-container, rgba(99, 102, 241, 0.12));
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
  color: var(--v2c-on-primary-container, #d6d7ff);
  font-weight: 600;
}

.cc-pagination__gap {
  min-width: 18px;
  text-align: center;
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
}

.cc-pagination__step:focus-visible,
.cc-pagination__num:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 2px;
}

/* ─── The jump field ───
   A FIELD, not a badge, and it says so three ways: a border that is present at REST
   (a phone shows neither hover nor focus before the tap), a word inside the box, and
   a caret in the accent. `--input-bg` / `--input-border` are the pair this build
   already spends on its search field, declared in BOTH themes, so the pager is the
   same object as every other field here rather than a fourth control style. */
.cc-pagination__field {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  height: 26px;
  padding: 0 4px 0 6px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  background: var(--input-bg);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.cc-pagination__field:focus-within {
  border-color: var(--v2c-primary, #6366f1);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
}

.cc-pagination__field-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--v2c-on-surface-variant, #9395a6);
  user-select: none;
}

/* 16px in the BASE rule: the iOS zoom it prevents applies at every width below 860,
   not only on a phone. Two digits plus the caret, so 30px of box is enough. */
.cc-pagination__input {
  width: 30px;
  min-width: 0;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--v2c-on-surface, #e2e3ee);
  caret-color: var(--v2c-primary, #6366f1);
  font-family: inherit;
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
  appearance: none;
  outline: none;
  cursor: text;
}

/* The `/ 4` inside the wide field: decoration for the eye only. */
.cc-pagination__field .cc-pagination__compact-total {
  padding: 0 2px 0 0;
}

/* ─── The compact cluster (the resting form) ─── */
.cc-pagination__compact {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 2px;
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
}

.cc-pagination__compact-total {
  color: var(--v2c-on-surface-variant, #9395a6);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* The page announcement is a live region, not a visible number: a live region on a form
   control announces nothing when its value changes, so the sentence has its own node
   and the clip keeps it out of the layout. */
.cc-pagination__status {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.cc-pagination__numbers {
  display: none;
  align-items: center;
  gap: 2px;
  flex-wrap: nowrap;
}

.cc-pagination__field--wide {
  display: none;
}

/* ─── 860: the numbers strip takes over; the compact cluster and the jump pair go ───
   `display: none`, not `visibility`: those controls leave the tab order exactly where
   their function is redundant. The field STAYS — typing a page is not a narrow-screen
   wish — so it moves from the compact cluster into the strip. */
@media (min-width: 860px) {
  .cc-pagination__numbers {
    display: flex;
  }

  .cc-pagination__compact {
    display: none;
  }

  .cc-pagination__jump {
    display: none;
  }

  .cc-pagination__field--wide {
    display: inline-flex;
  }

  .cc-pagination__step-label {
    position: static;
    width: auto;
    height: auto;
    padding: 0;
    overflow: visible;
    clip-path: none;
  }
}

/* ─── The phone: 44px targets, and not a pixel of horizontal scroll ───
   `(max-width: 599.98px)` is the width where a finger is the only pointer. The step
   buttons grow in HEIGHT only — their width is the chevron plus 12px of inset, which is
   already inside a 44px target's circle. The field gets the same 44. */
@media (max-width: 599.98px) {
  .cc-pagination__step {
    min-height: 44px;
  }

  .cc-pagination__field {
    height: 44px;
  }

  .cc-pagination__compact {
    gap: 3px;
  }

  .cc-pagination__row {
    gap: 2px;
    padding: 3px 6px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cc-pagination__step,
  .cc-pagination__num,
  .cc-pagination__field {
    transition: none;
  }
}
</style>
