<script setup lang="ts">
/**
 * UploadModal — «add a file to the library, then borrow its tags».
 *
 * ── THE FLOW, AND WHY IT IS TWO PANES ────────────────────────────────────────
 * Owner: «слева загруженный файл (превью/лайтбокс), справа компактный поиск в
 * стиле mediavault, потом кнопка "перенести теги в загруженный файл"». That is
 * one task with two halves that must be visible at once: the bytes land in the
 * library first (`POST /api/admin/upload`), and only THEN can the reader find the
 * source post whose tags should describe them (`POST /api/admin/upload/tags`).
 * Sequencing them as two screens would hide the thing being tagged while the
 * reader looks for the tags.
 *
 * ── THE UPLOAD IS AUTOMATIC, THE TAG COPY IS NOT ────────────────────────────
 * Picking a file uploads it immediately: there is nothing to confirm (the server
 * picks a non-colliding name and never overwrites), and a second "upload" press
 * would be a step that cannot say no. Copying tags IS a decision, so it is a
 * button — and it MERGES server-side, so pressing it twice is not destructive.
 *
 * ── THE ONE SEARCH ──────────────────────────────────────────────────────────
 * The right pane drives `hooks/useSearch.ts` — the SAME hook the content-search
 * SPA runs — and renders its `pageItems`. A second fetch-and-flatten would be a
 * second definition of what a search answer is (per-source failure buckets,
 * `_source` tokens, CDN proxying), and the first one is already written.
 *
 * ── THE PREVIEW IS AN IN-MODAL TOP-LAYER VIEWER ────────────────────────────
 * The left pane shows the local object URL while the file is in flight, then the
 * library path. Pressing it opens a nested `<dialog>` (`showModal()`), which the
 * browser places in the top layer above this dialog. The global lightbox is a
 * body overlay and therefore paints BEHIND an open `<dialog>`; reusing it here
 * showed nothing at all, so the preview keeps its own top-layer surface and the
 * upload/tag state is untouched while it is open.
 */

import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import {
  PhArrowRight,
  PhCaretLeft,
  PhCaretRight,
  PhMagnifyingGlass,
  PhUploadSimple,
  PhX,
} from '@phosphor-icons/vue'

import { postJson, postMultipart } from '@/shared/api'
import { proxiedCdnUrl } from '@/shared/cdnProxy'
import { useModalSurface } from '@/shared/modal/useModalSurface'
import { can, readShellPerms } from '@/shared/perms'
import { SITE_LABELS } from '../../../hooks/sourceLabels'
import { useGalleryStore } from '../../../stores/useGallery'
import { useSearch, type CsResultWithSource } from '../../../hooks/useSearch'
import { countTags, tagSuggestions, tagDisplayName } from './use-gallery-sidebar-groups'
import { t } from './gallery-i18n'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const store = useGalleryStore()

/** The server's answer for one upload. Mirrors `LibraryUploadResult`. */
interface UploadedFile {
  path: string
  name: string
  type: string
  size: number
  width: number
  height: number
}

type Phase = 'idle' | 'uploading' | 'done' | 'error'

const rootEl = useTemplateRef<HTMLDialogElement>('root')
const panelEl = useTemplateRef<HTMLElement>('panel')
const viewerEl = useTemplateRef<HTMLDialogElement>('viewer')
const viewerCloseEl = useTemplateRef<HTMLButtonElement>('viewerClose')

const file = ref<File | null>(null)
const previewUrl = ref<string>('')
const uploaded = ref<UploadedFile | null>(null)
const phase = ref<Phase>('idle')
const failure = ref<string>('')
const copied = ref(false)
const picked = ref<CsResultWithSource | null>(null)
/** The upload modal's own query box — separate from the wall's `store.query`. */
const localQuery = ref('')
/** Server-side AI filter, passed to `useSearch(q, filterAi)`. */
const aiOnly = ref(false)

/** The nested top-layer preview's view state. */
const viewerOpen = ref(false)
let viewerTrigger: HTMLElement | null = null

const canUpload = computed<boolean>(() => can(readShellPerms(), 'download'))

/** Media-only, because the server's whitelist is `_MEDIA_EXTS` — same list. */
const ACCEPT = 'image/*,video/*,audio/*'

/* `useSearch` is created once per modal, not per search: its block cache is what
 * makes a second search cheap, and recreating it would throw that away. Sites
 * are the two boorus that describe art (the defaults `STATIC_SOURCES` ships
 * checked). The destructured refs unwrap in the template like top-level refs. */
const searchState = useSearch()
const {
  query: csQuery,
  pageItems,
  loading: csLoading,
  error: csError,
  search: runCsSearch,
  setSelectedSites,
  setPageSize,
} = searchState
setSelectedSites(['r34', 'dan'])
setPageSize(48)

const currentPage = computed<number>(() => {
  const page = searchState.currentPage
  const value = typeof page?.value === 'number' ? page.value : 1
  return Math.max(1, Math.trunc(value))
})
const totalPages = computed<number>(() => {
  const pages = searchState.totalPages
  const value = typeof pages?.value === 'number' ? pages.value : 1
  return Math.max(1, Math.trunc(value))
})

function goToPage(page: number): void {
  const target = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages.value)
  if (target === currentPage.value) return
  const go = (searchState as { goToPage?: (p: number) => unknown }).goToPage
  if (typeof go === 'function') void go.call(searchState, target)
}

function prevPage(): void {
  goToPage(currentPage.value - 1)
}

function nextPage(): void {
  goToPage(currentPage.value + 1)
}

// ── Local-library tag autocomplete ─────────────────────────────────────────

const libraryCounts = computed<ReadonlyMap<string, number>>(() => countTags(store.items))
const tagChoices = computed(() => tagSuggestions(libraryCounts.value, localQuery.value))
const suggestionsOpen = ref(false)
const activeSuggestion = ref(-1)
const showSuggestions = computed<boolean>(
  () => suggestionsOpen.value && tagChoices.value.length > 0,
)

function suggestionId(index: number): string {
  return `up-suggestion-${index}`
}

function activeDescendant(): string | undefined {
  return showSuggestions.value && activeSuggestion.value >= 0
    ? suggestionId(activeSuggestion.value)
    : undefined
}

function closeSuggestions(): void {
  suggestionsOpen.value = false
  activeSuggestion.value = -1
}

function onQueryInput(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  localQuery.value = target.value
  activeSuggestion.value = -1
  suggestionsOpen.value = target.value.trim() !== ''
}

function onQueryFocus(): void {
  if (localQuery.value.trim() !== '') suggestionsOpen.value = true
}

function pickSuggestion(tag: string): void {
  localQuery.value = tag
  closeSuggestions()
  runSearch()
}

function onSearchKeydown(event: KeyboardEvent): void {
  const list = tagChoices.value
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (list.length === 0) return
    event.preventDefault()
    suggestionsOpen.value = true
    const current = activeSuggestion.value
    activeSuggestion.value =
      event.key === 'ArrowDown'
        ? current < 0
          ? 0
          : (current + 1) % list.length
        : current <= 0
          ? list.length - 1
          : current - 1
    return
  }
  if (event.key === 'Enter') {
    if (
      showSuggestions.value &&
      activeSuggestion.value >= 0 &&
      activeSuggestion.value < list.length
    ) {
      event.preventDefault()
      const choice = list[activeSuggestion.value]
      if (choice) pickSuggestion(choice.tag)
    }
    return
  }
  if (event.key === 'Escape' && suggestionsOpen.value) {
    event.preventDefault()
    closeSuggestions()
  }
}

function reset(): void {
  closePreview()
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  file.value = null
  uploaded.value = null
  phase.value = 'idle'
  failure.value = ''
  copied.value = false
  picked.value = null
  localQuery.value = ''
  aiOnly.value = false
  closeSuggestions()
}

function runSearch(): void {
  closeSuggestions()
  const q = localQuery.value.trim()
  if (q === '') return
  void runCsSearch(q, aiOnly.value)
}

function onAiChange(): void {
  if (localQuery.value.trim() !== '') runSearch()
}

/** `tags_by_category` is already grouped; flatten in the server's own order. */
function tagsOf(row: CsResultWithSource): string[] {
  const grouped = row.tags_by_category
  const out: string[] = []
  if (grouped) {
    for (const list of Object.values(grouped)) {
      for (const tag of list) if (tag && !out.includes(tag)) out.push(tag)
    }
  }
  if (out.length > 0) return out
  if (Array.isArray(row.tags)) return row.tags.filter(Boolean)
  return String(row.tags ?? '')
    .split(/[,\s]+/)
    .filter(Boolean)
}

const pickedTags = computed<string[]>(() => (picked.value ? tagsOf(picked.value) : []))

function thumbOf(row: CsResultWithSource): string {
  const raw = row.preview_url || row.sample_url || row.thumbnail || row.file_url || ''
  return proxiedCdnUrl(raw)
}

function labelOf(row: CsResultWithSource): string {
  return row.title || row.name || String(row.id)
}

function sourceLabelOf(row: CsResultWithSource): string {
  return SITE_LABELS[row._source] ?? row._source
}

function titleOf(row: CsResultWithSource): string {
  return `${labelOf(row)} · ${sourceLabelOf(row)}`
}

/** Selection is by (source, id): `id` alone collides across sites. */
function isPicked(row: CsResultWithSource): boolean {
  return picked.value !== null && picked.value._source === row._source && picked.value.id === row.id
}

// ── The upload ─────────────────────────────────────────────────────────────

function onInputChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const chosen = input.files?.[0] ?? null
  input.value = ''
  if (chosen) void startUpload(chosen)
}

function onDrop(event: DragEvent): void {
  const chosen = event.dataTransfer?.files?.[0] ?? null
  if (chosen) void startUpload(chosen)
}

async function startUpload(chosen: File): Promise<void> {
  closePreview()
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  file.value = chosen
  previewUrl.value = URL.createObjectURL(chosen)
  uploaded.value = null
  copied.value = false
  failure.value = ''
  phase.value = 'uploading'
  try {
    const info = await postMultipart<UploadedFile>('/api/admin/upload', chosen)
    uploaded.value = info
    phase.value = 'done'
    // The row is indexed on the server; reload so the wall sees it even if the
    // user closes without copying tags. `store.load()` is the gallery's one
    // refresh path (it replaces the whole collection atomically).
    void store.load()
  } catch (e) {
    phase.value = 'error'
    failure.value = e instanceof Error ? e.message : 'upload_failed'
  }
}

const previewIsVideo = computed<boolean>(() => {
  if (file.value?.type.startsWith('video/') === true) return true
  return uploaded.value?.type === 'video'
})

function restoreViewerFocus(): void {
  const trigger = viewerTrigger
  viewerTrigger = null
  if (trigger !== null && trigger.isConnected) trigger.focus({ preventScroll: true })
}

function openPreview(): void {
  if (!previewUrl.value) return
  viewerTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  viewerOpen.value = true
  const el = viewerEl.value
  if (el !== null && !el.open) {
    if (typeof el.showModal === 'function') {
      try {
        el.showModal()
      } catch {
        el.setAttribute('open', '')
      }
    } else {
      el.setAttribute('open', '')
    }
  }
  void nextTick(() => {
    viewerCloseEl.value?.focus({ preventScroll: true })
  })
}

function closePreview(): void {
  const el = viewerEl.value
  const wasOpen = viewerOpen.value || el?.open === true
  viewerOpen.value = false
  if (el !== null && el.open) {
    if (typeof el.close === 'function') {
      try {
        el.close()
      } catch {
        el.removeAttribute('open')
      }
    } else {
      el.removeAttribute('open')
    }
  }
  if (wasOpen) restoreViewerFocus()
}

function onViewerClosed(): void {
  viewerOpen.value = false
  restoreViewerFocus()
}

function onViewerBackdrop(event: MouseEvent): void {
  if (event.target === viewerEl.value) closePreview()
}

function onViewerKeydown(event: KeyboardEvent): void {
  // The outer modal's useModalSurface listens on document for Tab/Escape; the
  // nested top-layer dialog owns those keys while it is open.
  event.stopPropagation()
  if (event.key === 'Escape') {
    event.preventDefault()
    closePreview()
    return
  }
  if (event.key !== 'Tab') return
  const el = viewerEl.value
  if (el === null) return
  const items = Array.from(
    el.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((item) => item.getAttribute('aria-hidden') !== 'true' && !item.hasAttribute('hidden'))
  event.preventDefault()
  if (items.length === 0) return
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const current = active === null ? -1 : items.indexOf(active)
  const next = event.shiftKey
    ? current <= 0
      ? items.length - 1
      : current - 1
    : current === -1 || current === items.length - 1
      ? 0
      : current + 1
  items[next]?.focus({ preventScroll: true })
}

// ── The tag copy ───────────────────────────────────────────────────────────

/**
 * Category map for the tags we are about to copy, so a tag's source (artist /
 * character / copyright / general / meta) survives the hand-off. The flat CSV is
 * enough for `files.tags`, but without a `tag_category_members` row a copied tag
 * falls back to "uncategorized" in the lightbox — which reads as "everything lost
 * its category" and, worse, lets a stale/wrong DB row win. We send only the
 * categories that actually hold a tag we picked; `uncategorized` is not a real
 * category and is dropped.
 */
function pickedTagsByCategory(): Record<string, string[]> | null {
  const row = picked.value
  if (row === null || !row.tags_by_category) return null
  const wanted = new Set(pickedTags.value)
  const out: Record<string, string[]> = {}
  for (const [cat, list] of Object.entries(row.tags_by_category)) {
    if (cat === 'uncategorized') continue
    const kept = list.filter((tag) => wanted.has(tag))
    if (kept.length > 0) out[cat] = kept
  }
  return Object.keys(out).length > 0 ? out : null
}

async function copyTags(): Promise<void> {
  const up = uploaded.value
  if (up === null || pickedTags.value.length === 0) return
  failure.value = ''
  try {
    const body: { path: string; tags: string; tags_by_category?: Record<string, string[]> } = {
      path: up.path,
      tags: pickedTags.value.join(','),
    }
    const byCat = pickedTagsByCategory()
    if (byCat) body.tags_by_category = byCat
    await postJson('/api/admin/upload/tags', body)
    copied.value = true
    await store.load()
  } catch (e) {
    failure.value = e instanceof Error ? e.message : 'save_failed'
  }
}

// ── The surface ────────────────────────────────────────────────────────────

function closeModal(): void {
  if (props.open) emit('close')
}

function onDialogClose(): void {
  // The native close event (only reachable through our own `root.close()`) must
  // not outlive the state: the watch on `open` already ran by then.
  if (props.open) emit('close')
}

function onBackdrop(event: MouseEvent): void {
  if (event.target === rootEl.value) closeModal()
}

useModalSurface({
  open: () => props.open,
  close: closeModal,
  root: rootEl,
  panel: panelEl,
})

watch(
  () => props.open,
  (open) => {
    if (open) reset()
    else closePreview()
  },
)

onBeforeUnmount(() => {
  closePreview()
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
})
</script>

<template>
  <dialog
    ref="root"
    class="up"
    aria-labelledby="up-title"
    @close="onDialogClose"
    @click="onBackdrop"
  >
    <div ref="panel" class="up__panel">
      <div class="up__head">
        <h2 id="up-title" class="up__title">{{ t('mv.gallery.uploadTitle') }}</h2>
        <button
          class="up__icon"
          type="button"
          data-testid="upload-close"
          :aria-label="t('mv.gallery.sidebarClose')"
          @click="closeModal"
        >
          <PhX :size="18" aria-hidden="true" focusable="false" />
        </button>
      </div>

      <div class="up__body">
        <!-- ── LEFT: the file, its bytes, and the in-modal top-layer viewer ── -->
        <section class="up__left" :aria-label="t('mv.gallery.uploadPreview')">
          <input
            id="up-file"
            class="up__file"
            type="file"
            :accept="ACCEPT"
            :disabled="!canUpload"
            @change="onInputChange"
          />

          <div
            v-if="phase === 'idle' || phase === 'error'"
            class="up__drop"
            data-testid="upload-drop"
            @dragover.prevent
            @drop.prevent="onDrop"
          >
            <PhUploadSimple :size="28" aria-hidden="true" focusable="false" />
            <label class="up__pick" for="up-file">{{ t('mv.gallery.uploadPick') }}</label>
            <span class="up__hint">{{ t('mv.gallery.uploadHint') }}</span>
            <p v-if="phase === 'error'" class="up__error" role="alert">
              {{ failure ? t('mv.gallery.uploadFailed') + ' · ' + failure : t('mv.gallery.uploadFailed') }}
            </p>
          </div>

          <template v-else>
            <button
              class="up__preview"
              type="button"
              data-testid="upload-preview"
              :disabled="!previewUrl"
              :aria-label="t('mv.gallery.uploadPreview')"
              @click="openPreview"
            >
              <video v-if="previewIsVideo && previewUrl" :src="previewUrl" muted playsinline />
              <img v-else-if="previewUrl" :src="previewUrl" :alt="file?.name ?? ''" />
            </button>

            <p class="up__status" :data-phase="phase" role="status">
              <template v-if="phase === 'uploading'">{{ t('mv.gallery.uploadUploading') }}</template>
              <template v-else-if="phase === 'done'">{{ t('mv.gallery.uploadAdded') }}</template>
            </p>

            <dl v-if="uploaded" class="up__meta">
              <dt>{{ t('mv.gallery.uploadName') }}</dt>
              <dd>{{ uploaded.name }}</dd>
              <dt>{{ t('mv.gallery.uploadSize') }}</dt>
              <dd>{{ Math.max(1, Math.round(uploaded.size / 1024)) }} KB</dd>
              <template v-if="uploaded.width && uploaded.height">
                <dt>{{ t('mv.gallery.uploadDims') }}</dt>
                <dd>{{ uploaded.width }}×{{ uploaded.height }}</dd>
              </template>
            </dl>

            <label class="up__replace" for="up-file">{{ t('mv.gallery.uploadReplace') }}</label>
            <p v-if="failure" class="up__error" role="alert">{{ failure }}</p>
          </template>
        </section>

        <!-- ── RIGHT: the source search, and the tag hand-off ─────────────── -->
        <section class="up__right" :aria-label="t('mv.gallery.uploadSearchTitle')">
          <form class="up__search" @submit.prevent="runSearch">
            <div class="up__field">
              <input
                class="up__input"
                type="search"
                data-testid="upload-search-input"
                :value="localQuery"
                :placeholder="t('mv.gallery.uploadSearchPlaceholder')"
                :aria-label="t('mv.gallery.uploadSearchTitle')"
                role="combobox"
                aria-autocomplete="list"
                aria-controls="up-tag-suggestions"
                :aria-expanded="showSuggestions"
                :aria-activedescendant="activeDescendant()"
                autocomplete="off"
                @input="onQueryInput"
                @focus="onQueryFocus"
                @blur="closeSuggestions"
                @keydown="onSearchKeydown"
              />
              <ul
                v-if="showSuggestions"
                id="up-tag-suggestions"
                class="up__suggestions"
                role="listbox"
                :aria-label="t('mv.gallery.searchSuggest')"
              >
                <li
                  v-for="(chip, index) in tagChoices"
                  :id="suggestionId(index)"
                  :key="chip.tag"
                  class="up__suggestion"
                  role="option"
                  :aria-selected="index === activeSuggestion"
                  data-testid="upload-suggestion"
                  :title="t('mv.gallery.searchSuggest')"
                  @mousedown.prevent
                  @click="pickSuggestion(chip.tag)"
                >
                  <span class="up__suggestion-label">{{ tagDisplayName(chip.tag) }}</span>
                  <span class="up__suggestion-count">{{ chip.count }}</span>
                </li>
              </ul>
            </div>
            <button class="up__go" type="submit" data-testid="upload-search-go">
              <PhMagnifyingGlass :size="18" aria-hidden="true" focusable="false" />
              <span>{{ t('mv.gallery.uploadSearch') }}</span>
            </button>
          </form>

          <label class="up__ai">
            <input
              v-model="aiOnly"
              type="checkbox"
              data-testid="upload-ai-filter"
              @change="onAiChange"
            />
            <span>{{ t('cm.tagfetch.portal.search.aiFilter') }}</span>
          </label>

          <p v-if="csError" class="up__error" role="alert">{{ csError }}</p>
          <p v-else-if="csLoading" class="up__hint" role="status">
            {{ t('mv.gallery.uploadSearching') }}
          </p>
          <p v-else-if="pageItems.length === 0 && csQuery" class="up__hint">
            {{ t('mv.gallery.uploadSearchEmpty') }}
          </p>

          <ul v-if="pageItems.length > 0" class="up__grid">
            <li v-for="row in pageItems" :key="row._source + ':' + row.id">
              <button
                class="up__result"
                type="button"
                :aria-pressed="isPicked(row)"
                :aria-label="titleOf(row)"
                :title="titleOf(row)"
                @click="picked = row"
              >
                <img :src="thumbOf(row)" :alt="titleOf(row)" loading="lazy" />
              </button>
            </li>
          </ul>

          <nav
            v-if="csQuery && pageItems.length > 0"
            class="up__pager"
            data-testid="upload-pager"
            :aria-label="t('mv.gallery.pagerPageOf', { page: currentPage, pages: totalPages })"
          >
            <button
              class="up__pager-btn"
              type="button"
              data-testid="upload-page-prev"
              :disabled="csLoading || currentPage <= 1"
              @click="prevPage"
            >
              <PhCaretLeft :size="16" aria-hidden="true" focusable="false" />
              <span>{{ t('mv.gallery.pagerPrev') }}</span>
            </button>
            <p class="up__pager-status" data-testid="upload-page-status" role="status">
              {{ t('mv.gallery.pagerPageOf', { page: currentPage, pages: totalPages }) }}
            </p>
            <button
              class="up__pager-btn"
              type="button"
              data-testid="upload-page-next"
              :disabled="csLoading || currentPage >= totalPages"
              @click="nextPage"
            >
              <span>{{ t('mv.gallery.pagerNext') }}</span>
              <PhCaretRight :size="16" aria-hidden="true" focusable="false" />
            </button>
          </nav>

          <div v-if="picked" class="up__handoff">
            <p class="up__tags">
              <span v-for="tag in pickedTags" :key="tag" class="up__tag">{{ tag }}</span>
            </p>
            <button
              class="up__copy"
              type="button"
              data-testid="upload-copy-tags"
              :disabled="uploaded === null || pickedTags.length === 0 || copied"
              @click="copyTags"
            >
              <PhArrowRight :size="18" aria-hidden="true" focusable="false" />
              <span>{{ copied ? t('mv.gallery.uploadTagsSaved') : t('mv.gallery.uploadCopyTags') }}</span>
            </button>
            <p v-if="uploaded === null" class="up__hint">{{ t('mv.gallery.uploadNeedFile') }}</p>
          </div>
        </section>
      </div>

      <!-- The preview's own top layer: a nested <dialog> opened with
           showModal(), so it paints ABOVE the upload dialog instead of behind
           it. It lives inside `.up__panel` so the outer modal's focus trap
           still recognises it as part of its own surface. -->
      <dialog
        ref="viewer"
        class="up__viewer"
        data-testid="upload-viewer"
        :aria-label="t('mv.gallery.uploadPreview')"
        @cancel.prevent="closePreview"
        @close="onViewerClosed"
        @click="onViewerBackdrop"
        @keydown="onViewerKeydown"
      >
        <template v-if="viewerOpen">
          <div class="up__viewer-head">
            <button
              ref="viewerClose"
              class="up__viewer-close"
              type="button"
              data-testid="upload-viewer-close"
              :aria-label="t('mv.modal.close')"
              @click="closePreview"
            >
              <PhX :size="20" aria-hidden="true" focusable="false" />
            </button>
          </div>
          <div class="up__viewer-stage">
            <video
              v-if="previewIsVideo"
              class="up__viewer-media"
              :src="previewUrl"
              controls
              playsinline
            />
            <img
              v-else-if="previewUrl"
              class="up__viewer-media"
              :src="previewUrl"
              :alt="file?.name ?? uploaded?.name ?? ''"
            />
          </div>
        </template>
      </dialog>
    </div>
  </dialog>
</template>

<style scoped src="./UploadModal.css"></style>
