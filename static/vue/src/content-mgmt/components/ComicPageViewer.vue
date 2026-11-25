<script setup lang="ts">
/**
 * ComicPageViewer — SINGLE viewer overlay for content-mgmt.
 *
 * Two modes:
 * 1. Preview mode (default): wraps shared ComicViewer with zoom/pan.
 *    Props: pageUrl, title, show. Emits: close.
 * 2. Tagger mode (taggerMode=true): page image + prev/next nav + tag panel
 *    with add/remove/search. Props: pages, currentPageIndex, etc.
 *    Emits: close, navigate, addTag, removeTag, update:tagSearch.
 *
 * Merged from the former ComicsTaggerTab inline Teleport overlay and the
 * standalone ComicPageViewer wrapper. Escape closes; body overflow is
 * locked while open.
 */
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AnimatePresence } from 'motion-v'
import { PhX } from '@phosphor-icons/vue'
import ComicViewer from '../../shared/viewer/ComicViewer.vue'
import ModalShell from '../../shared/modal/ModalShell.vue'
import { useModalMotion } from '../../shared/modal/useModalMotion'
import { useOverlayHistory } from '../../shared/modal/useOverlayHistory'
import { isSfwMasked, revealFile, sfwCopy } from '../../shared/sfw'
import SfwPlate from '../../shared/sfw/SfwPlate.vue'
import { chipStyle } from './tagfetch/categoryColors'
import { tagChipStyle } from '@/shared/tagChipStyle'
import { uiTheme } from '@/shared/themeSource'
import { isSelected, toggleTag } from '@/shared/tagSelect'
import type { ComicPage } from '../../shared/viewer/types'

export type TagSuggestion = { name: string }

/** Page row from composable (path-based, not id-based like shared ComicPage). */
export interface TaggerPage {
  page_number: number
  path: string
}

const props = withDefaults(defineProps<{
  /** Whether the overlay is visible. */
  show?: boolean
  /** Header title (preview mode). Also used as img alt in tagger mode. */
  title?: string
  /** Page URL for preview mode (/api/media?path= or /api/thumbnail?path=). */
  pageUrl?: string
  /** Enable tagger mode with nav + tag panel. */
  taggerMode?: boolean
  /** Ordered pages for tagger navigation (path-based, from composable). */
  pages?: TaggerPage[]
  /** 0-based index of the currently displayed page. */
  currentPageIndex?: number
  /** Tags of the currently displayed page. */
  currentPageTags?: string[]
  /** True while a save operation is in progress. */
  saving?: boolean
  /** Current value of the tag search input. */
  tagSearch?: string
  /** Autocomplete suggestions for the tag search. */
  suggestions?: TagSuggestion[]
  /** Build a thumbnail URL from a file path. */
  thumbnailUrl?: (path: string | null | undefined) => string
  /** Get the color for a tag chip. */
  tagColor?: (tag: string) => string
}>(), {
  show: true,
  title: '',
  pageUrl: '',
  taggerMode: false,
  currentPageIndex: 0,
  saving: false,
  tagSearch: '',
})

const emit = defineEmits<{
  close: []
  navigate: [direction: -1 | 1]
  addTag: [tag: string]
  removeTag: [tag: string]
  'update:tagSearch': [value: string]
}>()

const { t } = useI18n()

/* Один motion-диалект на всё модальное семейство (см. shared/modal/useModalMotion). */
const modalMotion = useModalMotion()

// ── Preview mode ─────────────────────────────────────────────────────────────

/** Extract file path from pageUrl (media or thumbnail endpoint). */
function extractPath(url: string): string {
  try {
    const u = new URL(url, window.location.origin)
    return u.searchParams.get('path') ?? url
  } catch {
    return url
  }
}

const filePath = computed(() => extractPath(props.pageUrl))

const previewPages = computed<ComicPage[]>(() => [{
  id: 0,
  file_path: filePath.value,
  page_number: 1,
}])

// ── Tagger mode computed ─────────────────────────────────────────────────────

const pageCount = computed(() => props.pages?.length ?? 0)

const currentPagePath = computed(() => {
  const page = props.pages?.[props.currentPageIndex]
  return page ? (props.thumbnailUrl?.(page.path) ?? '') : ''
})

/**
 * ── SFW: THE TAGGER'S PAGE, NOT THE READER'S ────────────────────────────────
 * Only TAGGER mode is masked. Its page is a plain `<img>` between two nav
 * buttons: nothing zooms it, nothing pans it, so a mask over it cannot fight a
 * gesture that is not there. PREVIEW mode wraps the shared `ComicViewer`, whose
 * zoom / pan / spread flow belongs to the reader and to four other builds — a
 * filter injected from here would land on that component's own layout, so the
 * mask stops at the catalog cover that opened it (see `ComicsEditorView.vue`).
 *
 * The reveal is ONE extra control over the page, only while masked: the page has
 * no button of its own and the nav buttons must stay reachable, so the overlay
 * is a sibling of the image, not a wrapper around the nav. `SfwPlate` is the
 * passive variant inside it — a plate with its own confirm button would be a
 * button inside this button.
 */
const currentPageFile = computed<string>(() => props.pages?.[props.currentPageIndex]?.path ?? '')

const currentPageMasked = computed<boolean>(() => isSfwMasked(currentPageFile.value))

function revealCurrentPage(): void {
  revealFile(currentPageFile.value)
}

function onTagInput(event: Event): void {
  emit('update:tagSearch', (event.target as HTMLInputElement).value)
}

/**
 * The marked/unmarked tag chip's inline paint — `shared/tagChipStyle`, with the
 * live theme passed in.
 *
 * A function rather than an inline call in the template because `uiTheme` is a
 * ref: the template auto-unwraps a top-level binding, so `uiTheme.value` there
 * would read `.value` off a string. Reading it HERE keeps the render effect
 * subscribed, so a theme flip repaints the chip strip — and keeps the helper's
 * `'dark'` default from measuring a light-theme chip against a dark ground
 * (measured 2.8:1 on the light comics editor).
 */
function pageChipPaint(tag: string): Record<string, string> {
  return tagChipStyle(props.tagColor?.(tag) ?? '#ccc', isSelected(tag), { theme: uiTheme.value })
}

// ── Escape key + body overflow ───────────────────────────────────────────────

/*
 * Back closes the viewer. The overlay is the topmost thing on screen, so the
 * browser's Back has to consume IT before it can consume the page — otherwise
 * pressing Back over the viewer left `/content-mgmt/comics` (or `/tags`) and
 * unmounted the route under the dialog. Both call sites (the tag manager's
 * comics tab and the comics editor) pass an explicit `show`, so the push
 * happens on the transition into `true`, not on mount.
 */
useOverlayHistory(() => props.show, () => emit('close'))

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  if (!props.show) return
  if (document.querySelector('.cv-zoom-overlay')) return
  emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

watch(() => props.show, (open) => {
  document.body.style.overflow = open ? 'hidden' : ''
})
</script>

<template>
  <Teleport to="body">
    <AnimatePresence>
      <ModalShell
        v-if="show" key="cpv" :motion-preset="modalMotion"
        overlay-class="cpv-backdrop" panel-class="cpv-panel-host"
        :close-on-backdrop="true" @close="emit('close')"
      >
        <!-- ═══ Preview mode ═══ -->
        <div v-if="!taggerMode" class="cpv-panel" role="dialog" aria-modal="true">
          <header class="cpv-header">
            <span class="cpv-title">{{ t('cm.tagfetch.preview') }}</span>
            <button
              class="cpv-btn cpv-btn--icon"
              type="button"
              :aria-label="t('cm.tags.close')"
              @click="emit('close')"
            >
              <PhX :size="18" weight="bold" />
            </button>
          </header>
          <div class="cpv-body">
            <ComicViewer :pages="previewPages" />
          </div>
        </div>

        <!-- ═══ Tagger mode ═══ -->
        <div v-else class="cpv-panel cpv-panel--tagger" role="dialog" aria-modal="true">
          <div class="cpv-body cpv-body--tagger">
            <div class="cpv-viewer-main">
              <button
                type="button"
                class="cpv-page-nav"
                :disabled="currentPageIndex <= 0"
                :aria-label="t('cm.tags.prevPage')"
                @click="emit('navigate', -1)"
              >
                {{ t('cm.tags.prevPage') }}
              </button>
              <div
                class="cpv-page-frame"
                :data-sfw-mask="currentPageMasked ? 'true' : 'false'"
              >
                <img
                  v-if="currentPagePath"
                  :src="currentPagePath"
                  class="cpv-page-image"
                  :alt="title"
                >
                <!--
                  The reveal. A sibling of the image, never a wrapper around the
                  two nav buttons: those must keep their own activation. The
                  plate inside is the passive variant, so this button holds text
                  and no second button.
                -->
                <button
                  v-if="currentPageMasked"
                  type="button"
                  class="cpv-page-reveal"
                  data-testid="cpv-sfw-reveal"
                  :aria-label="sfwCopy().label"
                  @click="revealCurrentPage"
                >
                  <SfwPlate :interactive="false" />
                </button>
              </div>
              <button
                type="button"
                class="cpv-page-nav"
                :disabled="currentPageIndex >= pageCount - 1"
                :aria-label="t('cm.tags.nextPage')"
                @click="emit('navigate', 1)"
              >
                {{ t('cm.tags.nextPage') }}
              </button>
            </div>

            <div class="cpv-tag-panel">
              <div class="cpv-tag-header">
                <span class="cpv-tag-title">
                  {{ t('cm.tags.pageTags') }} ({{ currentPageIndex + 1 }}/{{ pageCount }})
                </span>
                <span v-if="saving" class="cpv-saving">{{ t('cm.common.saving') }}</span>
                <button
                  type="button"
                  class="cpv-btn cpv-btn--icon cpv-btn--small"
                  :aria-label="t('cm.tags.close')"
                  @click="emit('close')"
                >
                  <PhX :size="14" weight="bold" />
                </button>
              </div>

              <div class="cpv-tag-list">
                <!--
                  THE CHIP IS A CONTAINER, NOT A CONTROL (2026-11-09). It already
                  holds a real remove `<button>`, so it cannot itself be a button —
                  two nested controls is invalid even for the DOM-level build. The
                  LABEL therefore becomes its own `<button type="button">` and the
                  container keeps the paint, which is the state the helper computes.
                  Both states are also carried by an underline, so the choice is
                  never signalled by colour alone.
                -->
                <span
                  v-for="tag in (currentPageTags ?? [])"
                  :key="tag"
                  class="cm-chip cm-chip--static cpv-tag-chip"
                  :style="pageChipPaint(tag)"
                  :aria-pressed="isSelected(tag)"
                >
                  <button
                    type="button"
                    class="cpv-tag-mark"
                    :aria-pressed="isSelected(tag)"
                    :aria-label="t('cm.tags.markForSearch', { tag })"
                    @click.stop="toggleTag(tag)"
                  >{{ tag }}</button>
                  <button
                    type="button"
                    class="cpv-tag-remove"
                    :aria-label="t('cm.tags.removeTag')"
                    @click="emit('removeTag', tag)"
                  >
                    <PhX :size="14" weight="bold" />
                  </button>
                </span>
                <span v-if="!(currentPageTags?.length)" class="cpv-notags">
                  {{ t('cm.tags.noPageTags') }}
                </span>
              </div>

              <div class="cpv-tag-add">
                <input
                  :value="tagSearch"
                  type="search"
                  class="cpv-tag-input"
                  :placeholder="t('cm.tags.searchTags')"
                  @input="onTagInput"
                >
                <div v-if="tagSearch && suggestions?.length" class="cpv-tag-suggestions">
                  <button
                    v-for="s in suggestions"
                    :key="s.name"
                    type="button"
                    class="cpv-tag-suggestion"
                    :style="chipStyle(tagColor?.(s.name) ?? '#ccc')"
                    @click="emit('addTag', s.name)"
                  >
                    {{ s.name }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </ModalShell>
    </AnimatePresence>
  </Teleport>
</template>

<style scoped>

/* ═══════════════════════════════════════════════════════════════════════════
   ComicPageViewer — vision 2f overlay (ported from the mockup's
   ComicPageViewer.vue). The two modes share one shell: a floating glass panel
   on a tinted, blurred backdrop.

   The panel USED to be `background: var(--bg)` — the same near-black the
   backdrop paints — so its edges were invisible and the reader read as a
   full-bleed frame. Glass fixes that with a hairline and a lifted shadow, which
   is exactly what the mockup's `.cpv-panel.glass-panel` does.
   ═══════════════════════════════════════════════════════════════════════════ */

/* ── Base overlay (shared between modes) ── */
.cpv-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
}

.cpv-panel {
  display: flex;
  flex-direction: column;
  width: min(96vw, 1400px);
  height: min(92vh, 920px);
  border-radius: var(--radius-panel);
  overflow: hidden;
  background: var(--glass-bg);
  border: 1px solid var(--glass-border-strong);
  box-shadow: var(--glass-shadow-lift);
  color: var(--text);
}

/* ── Header: a caps label, closed by a hairline ── */
.cpv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  height: 44px;
  padding: 0 10px 0 16px;
  background: color-mix(in srgb, var(--surface) 55%, transparent);
  border-bottom: 1px solid var(--border);
}

.cpv-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--text2);
}

.cpv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.cpv-btn:hover {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--border-light);
}

.cpv-btn:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.cpv-btn--small {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: var(--radius-chip);
  background: transparent;
  font-size: 13px;
}

.cpv-btn--small:hover {
  background: var(--surface2);
  color: var(--text);
}

/* ── Body (preview mode) ──
   A quiet ground of its own: the glass panel is translucent, so without this
   the reader's gutters would show the catalog wall behind it. The page image
   stays the only bright thing on screen. */
.cpv-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
}

.cpv-body :deep(.cv-root) {
  flex: 1 1 auto;
  min-height: 0;
}

/* ── Tagger mode ── */
.cpv-panel--tagger {
  width: min(1200px, 96vw);
  height: min(860px, 92vh);
}

.cpv-body--tagger {
  display: flex;
  flex: 1;
  min-height: 0;
}

.cpv-viewer-main {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  padding: 12px;
}

.cpv-page-nav {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 48px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--surface) 80%, transparent);
  color: var(--text2);
  font-family: inherit;
  font-size: 16px;
  cursor: pointer;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.cpv-page-nav:hover:not(:disabled) {
  background: var(--surface2);
  color: var(--text);
  border-color: var(--border-light);
}

.cpv-page-nav:disabled {
  opacity: 0.35;
  cursor: default;
}

.cpv-page-nav:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.cpv-page-frame {
  position: relative;
  display: flex;
  flex: 1;
  align-self: stretch;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

.cpv-page-image {
  flex: 1;
  min-width: 0;
  max-height: 100%;
  object-fit: contain;
  border-radius: var(--radius-chip);
}

/* SFW: the page's reveal. It sits OVER the photograph only, so the two nav
   buttons beside the frame keep their own hit areas. Transparent by design —
   the visible stamp is the passive `SfwPlate` it centres. */
.cpv-page-reveal {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}

.cpv-page-reveal:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

/* ── Tag panel: a flat surface inside the glass, separated by a hairline ── */
.cpv-tag-panel {
  display: flex;
  flex-direction: column;
  width: 280px;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface) 70%, transparent);
}

.cpv-tag-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text2);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.cpv-tag-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cpv-saving {
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
  white-space: nowrap;
}

.cpv-tag-list {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  gap: 5px;
  padding: 10px 12px;
  overflow-y: auto;
}

.cpv-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px 2px 9px;
}

/* The label half of the chip, and the half that carries the MARK (2026-11-09). A
   `<button>` inside the chip's `<span>`, because the chip already contains the
   remove control. Reset to look like the text it replaces, then give the selected
   state an underline as the non-colour cue. */
.cpv-tag-mark {
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: inherit;
  line-height: inherit;
  cursor: pointer;
  text-align: left;
}

.cpv-tag-mark:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.cpv-tag-mark[aria-pressed='true'] {
  font-weight: 700;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.cpv-tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  font-size: 9px;
  line-height: 1;
  cursor: pointer;
  transition: background var(--transition);
}

.cpv-tag-remove:hover {
  background: color-mix(in srgb, currentColor 25%, transparent);
}

.cpv-notags {
  color: var(--text2);
  font-size: 12px;
  font-style: italic;
}

.cpv-tag-add {
  position: relative;
  padding: 10px 12px;
  border-top: 1px solid var(--border);
}

.cpv-tag-input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  transition: border-color var(--transition), box-shadow var(--transition);
}

.cpv-tag-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.cpv-tag-suggestions {
  position: absolute;
  right: 12px;
  bottom: calc(100% + 4px);
  left: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 200px;
  padding: 6px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  background: var(--surface);
  box-shadow: var(--glass-shadow-lift);
}

.cpv-tag-suggestion {
  padding: 5px 9px;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: filter var(--transition);
}

.cpv-tag-suggestion:hover {
  filter: brightness(1.25);
}

/* ── Responsive ── */
@media (max-width: 900px) {
  .cpv-panel--tagger {
    flex-direction: column;
  }

  .cpv-tag-panel {
    width: 100%;
    max-height: 40%;
    border-left: none;
    border-top: 1px solid var(--border);
  }
}

/* ── Transition ──
   Семейство `cpv-modal-enter-*` удалено: вход/выход анимирует
   AnimatePresence + shared/modal/useModalMotion.ts. Reduce-гейт ниже
   ПО-ПРЕЖНЕМУ нужен — он гасит hover-переходы кнопок и навигации. */
@media (prefers-reduced-motion: reduce) {
  .cpv-btn,
  .cpv-page-nav,
  .cpv-tag-input,
  .cpv-tag-suggestion {
    animation: none !important;
    transition: none !important;
  }
}
</style>
