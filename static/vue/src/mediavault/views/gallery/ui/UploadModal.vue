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
 * ── STAGING FIRST, THE ADD IS EXPLICIT, THE TAG COPY IS TOO ─────────────────
 * Picking or dropping a file stages it LOCALLY with a preview and metadata only
 * — nothing is sent to the server yet. The owner saw seven un-tagged files land
 * in the library simply because a file was chosen; closing or resetting without
 * pressing «Добавить» must leave the library untouched. The Add button commits
 * `POST /api/admin/upload` once and is disabled while uploading and after the
 * file is added. Copying tags IS a separate decision, so it is its own button —
 * and it MERGES server-side, so pressing it twice is not destructive.
 *
 * ── THE ONE SEARCH ──────────────────────────────────────────────────────────
 * The right pane drives `hooks/useSearch.ts` — the SAME hook the content-search
 * SPA runs — and renders its `pageItems`. A second fetch-and-flatten would be a
 * second definition of what a search answer is (per-source failure buckets,
 * `_source` tokens, CDN proxying), and the first one is already written.
 *
 * ── THE PREVIEW IS THE REAL LIGHTBOX, INLINE ───────────────────────────────
 * The left pane shows the local preview: images are read through `FileReader`
 * as a `data:` URL (the CSP's `img-src` allows `data:`), videos keep an object
 * URL (allowed by `media-src`, revoked on replace/reset/unmount). A broken image
 * falls back to a bordered frame with an icon + filename instead of the browser's
 * black-box alt text. Pressing it — or clicking a search result tile — opens the
 * REAL `<Lightbox :inline="true">` mounted inside this dialog subtree: inline
 * mode renders in place (no Teleport, no history), so its fixed overlay paints
 * above the top-layer `<dialog>` instead of behind it. The local preview carries
 * the picked tags as `_tagsByCategory` so the lightbox tag panel previews exactly
 * what will be copied to the file.
 */

import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import {
  PhArrowRight,
  PhCaretLeft,
  PhCaretRight,
  PhImageBroken,
  PhMagnifyingGlass,
  PhUploadSimple,
  PhXCircle,
} from '@phosphor-icons/vue'

import i18n from '@/i18n'
import { postJson, postMultipart } from '@/shared/api'
import { proxiedCdnUrl } from '@/shared/cdnProxy'
import { useModalSurface } from '@/shared/modal/useModalSurface'
import { can, readShellPerms } from '@/shared/perms'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { FALLBACK_CAT_COLORS } from '@/shared/color'
import Lightbox, { type CatItem, type LightboxFile } from '@/components/Lightbox.vue'
import { SITE_LABELS, SOURCE_LABELS } from '../../../hooks/sourceLabels'
import { useGalleryStore } from '../../../stores/useGallery'
import { useSearch, type CsResultWithSource } from '../../../hooks/useSearch'
import { countTags, tagSuggestions, tagDisplayName } from './use-gallery-sidebar-groups'
import { t } from './gallery-i18n'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const store = useGalleryStore()
const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)', false)

/** `t()` fallback for keys the locale files do not carry yet. */
function tOr(key: string, fallback: string): string {
  return i18n.global.te(key) ? t(key) : fallback
}

/** The server's answer for one upload. Mirrors `LibraryUploadResult`. */
interface UploadedFile {
  path: string
  name: string
  type: string
  size: number
  width: number
  height: number
}

type Phase = 'idle' | 'staged' | 'uploading' | 'done' | 'error'

const rootEl = useTemplateRef<HTMLDialogElement>('root')
const panelEl = useTemplateRef<HTMLElement>('panel')

const file = ref<File | null>(null)
const previewUrl = ref<string>('')
const previewFailed = ref(false)
/** Natural dimensions of the staged image, read when the data URL loads. */
const previewWidth = ref<number>(0)
const previewHeight = ref<number>(0)
const uploaded = ref<UploadedFile | null>(null)
const phase = ref<Phase>('idle')
const failure = ref<string>('')
const copied = ref(false)
const picked = ref<CsResultWithSource | null>(null)
/** The upload modal's own query box — separate from the wall's `store.query`. */
const localQuery = ref('')
/** Server-side AI filter, passed to `useSearch(q, filterAi)`. */
const aiOnly = ref(false)

/** Which Lightbox session is open: the local staged file or a search result. */
const lightboxOpen = ref(false)
const lightboxKind = ref<'local' | 'result'>('local')
const LOCAL_UPLOAD_PATH = '__upload_local__'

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
  closeLightbox()
  releasePreview()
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

/** Short badge label (R34 / Dan / …) — the tile's visible source marker. */
function sourceShortOf(row: CsResultWithSource): string {
  return SOURCE_LABELS[row._source] ?? row._source.toUpperCase()
}

function titleOf(row: CsResultWithSource): string {
  return `${labelOf(row)} · ${sourceLabelOf(row)}`
}

/** Selection is by (source, id): `id` alone collides across sites. */
function isPicked(row: CsResultWithSource): boolean {
  return picked.value !== null && picked.value._source === row._source && picked.value.id === row.id
}

// ── The staged file, its preview, and the explicit add ─────────────────────

let previewIsObjectUrl = false
let previewToken = 0

function releasePreview(): void {
  previewToken += 1
  if (previewIsObjectUrl && previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewIsObjectUrl = false
  previewUrl.value = ''
  previewFailed.value = false
  previewWidth.value = 0
  previewHeight.value = 0
}

function probeImageSize(src: string, token: number): void {
  if (typeof Image === 'undefined') return
  const probe = new Image()
  probe.onload = () => {
    if (token !== previewToken) return
    const w = probe.naturalWidth || probe.width
    const h = probe.naturalHeight || probe.height
    if (w > 0 && h > 0) {
      previewWidth.value = w
      previewHeight.value = h
    }
  }
  probe.src = src
}

const previewKind = computed<'image' | 'video' | 'other'>(() => {
  const type = file.value?.type ?? ''
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type === '' && uploaded.value?.type === 'image') return 'image'
  if (type === '' && uploaded.value?.type === 'video') return 'video'
  if (uploaded.value?.type === 'video') return 'video'
  if (uploaded.value?.type === 'image') return 'image'
  return 'other'
})

function stageFile(chosen: File): void {
  closeLightbox()
  releasePreview()
  file.value = chosen
  uploaded.value = null
  copied.value = false
  failure.value = ''
  phase.value = 'staged'
  const token = previewToken
  if (chosen.type.startsWith('video/')) {
    previewIsObjectUrl = true
    previewUrl.value = URL.createObjectURL(chosen)
    return
  }
  if (!chosen.type.startsWith('image/')) return
  if (typeof FileReader === 'undefined') {
    // Very old engines: fall back to the blob URL CSP also allows in img-src.
    previewIsObjectUrl = true
    previewUrl.value = URL.createObjectURL(chosen)
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    if (token !== previewToken) return
    if (typeof reader.result === 'string') {
      previewUrl.value = reader.result
      probeImageSize(reader.result, token)
    } else {
      previewFailed.value = true
    }
  }
  reader.onerror = () => {
    if (token !== previewToken) return
    previewFailed.value = true
  }
  reader.readAsDataURL(chosen)
}

function onInputChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const chosen = input.files?.[0] ?? null
  input.value = ''
  if (chosen && phase.value !== 'uploading') stageFile(chosen)
}

function onDrop(event: DragEvent): void {
  const chosen = event.dataTransfer?.files?.[0] ?? null
  if (chosen && phase.value !== 'uploading') stageFile(chosen)
}

function onPreviewError(): void {
  closeLightbox()
  releasePreview()
  previewFailed.value = true
}

const canAdd = computed<boolean>(
  () => file.value !== null && uploaded.value === null && (phase.value === 'staged' || phase.value === 'error'),
)

async function commitUpload(): Promise<void> {
  const chosen = file.value
  if (chosen === null || !canAdd.value) return
  phase.value = 'uploading'
  failure.value = ''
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

const previewIsVideo = computed<boolean>(() => previewKind.value === 'video')
const previewIsImage = computed<boolean>(() => previewKind.value === 'image')

const displayName = computed<string>(() => uploaded.value?.name ?? file.value?.name ?? '')
const displaySize = computed<number>(() => uploaded.value?.size ?? file.value?.size ?? 0)
const displaySizeLabel = computed<string>(() => {
  const kb = Math.max(1, Math.round(displaySize.value / 1024))
  return `${kb} KB`
})

const statusText = computed<string>(() => {
  if (phase.value === 'staged') return tOr('mv.gallery.uploadStaged', 'Файл готов к добавлению')
  if (phase.value === 'uploading') return t('mv.gallery.uploadUploading')
  if (phase.value === 'done') return t('mv.gallery.uploadAdded')
  return ''
})

const addLabel = computed<string>(() => {
  if (phase.value === 'done') return t('mv.gallery.uploadAdded')
  return tOr('mv.gallery.uploadAdd', 'Добавить')
})

const failureText = computed<string>(() => {
  if (!failure.value) return t('mv.gallery.uploadFailed')
  return `${t('mv.gallery.uploadFailed')} · ${failure.value}`
})

// ── The inline Lightbox preview ────────────────────────────────────────────

interface LightboxUploadFile extends LightboxFile {
  _tagsByCategory?: Record<string, string[]>
}

/** Map one search result to the LightboxFile the viewer consumes. */
function resultToLightboxItem(row: CsResultWithSource): LightboxUploadFile {
  const path = proxiedCdnUrl(
    row.file_url || row.sample_url || row.preview_url || row.thumbnail || '',
  )
  return {
    path,
    name: labelOf(row),
    _displayName: labelOf(row),
    _source: row._source,
    _sourceSite: sourceLabelOf(row),
    tags: tagsOf(row).join(','),
    _tagsByCategory: row.tags_by_category ?? {},
    width: typeof row.width === 'number' ? row.width : undefined,
    height: typeof row.height === 'number' ? row.height : undefined,
  }
}

/** Category → tags currently previewed in the Lightbox. */
const lightboxTagsByCategory = computed<Record<string, string[]>>(() => {
  if (lightboxKind.value === 'local') return pickedTagsByCategory() ?? {}
  return picked.value?.tags_by_category ?? {}
})

/** Index of the picked row inside the current page's Lightbox data. */
const lightboxIndex = computed<number>(() => {
  if (lightboxKind.value !== 'result') return 0
  const row = picked.value
  if (row === null) return 0
  const idx = pageItems.value.findIndex(
    (item) => item._source === row._source && item.id === row.id,
  )
  return idx >= 0 ? idx : 0
})

const lightboxData = computed<LightboxUploadFile[]>(() => {
  if (lightboxKind.value === 'local') {
    if (!file.value && !uploaded.value) return []
    const tbc = pickedTagsByCategory() ?? {}
    const width = previewWidth.value || uploaded.value?.width || undefined
    const height = previewHeight.value || uploaded.value?.height || undefined
    return [
      {
        path: `${LOCAL_UPLOAD_PATH}/${displayName.value || 'file'}`,
        name: displayName.value,
        _displayName: displayName.value,
        tags: pickedTags.value.join(','),
        _tagsByCategory: tbc,
        width,
        height,
        // A file the owner staged themselves opens uncovered (only explicit
        // library rows get the SFW plate).
        rating: 'general',
      },
    ]
  }
  // Results: the WHOLE current page is the Lightbox dataset so arrows move
  // between result cards; at least one item exists once a row is picked.
  const items = pageItems.value.map(resultToLightboxItem)
  if (items.length > 0) return items
  return picked.value !== null ? [resultToLightboxItem(picked.value)] : []
})

function lightboxMediaUrl(path: string): string {
  if (path.startsWith(LOCAL_UPLOAD_PATH)) return previewUrl.value
  return path
}

function lightboxName(item: LightboxFile): string {
  const name = item.name || item._displayName
  return typeof name === 'string' && name !== '' ? name : displayName.value
}

function lightboxCatList(): CatItem[] {
  return Object.keys(lightboxTagsByCategory.value).map((name) => ({
    name,
    color: FALLBACK_CAT_COLORS[name] ?? '#888888',
  }))
}

function lightboxTagCategory(tag: string): string {
  for (const [cat, list] of Object.entries(lightboxTagsByCategory.value)) {
    if (list.includes(tag)) return cat
  }
  return ''
}

function openPreview(): void {
  if (!previewUrl.value || previewFailed.value) return
  lightboxKind.value = 'local'
  lightboxOpen.value = true
}

function onResultClick(row: CsResultWithSource): void {
  if (isPicked(row) && lightboxOpen.value) return
  if (!isPicked(row)) copied.value = false
  picked.value = row
  lightboxKind.value = 'result'
  lightboxOpen.value = true
}

/** Arrow navigation inside the result Lightbox updates the selection. */
function onLightboxIndexUpdate(index: number): void {
  if (lightboxKind.value !== 'result') return
  const row = pageItems.value[index]
  if (!row) return
  if (!isPicked(row)) copied.value = false
  picked.value = row
}

function closeLightbox(): void {
  lightboxOpen.value = false
}

function onLightboxOpenUpdate(open: boolean): void {
  lightboxOpen.value = open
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

/** Native `<dialog>` Esc cancel: never let it close past the Lightbox. */
function onDialogCancel(): void {
  if (lightboxOpen.value) {
    closeLightbox()
    return
  }
  closeModal()
}

function onBackdrop(event: MouseEvent): void {
  if (event.target === rootEl.value) closeModal()
}

useModalSurface({
  open: () => props.open,
  close: closeModal,
  root: rootEl,
  panel: panelEl,
  // The inline Lightbox is a nested modal: while it is open it owns Escape and
  // Tab, so one Esc closes only the Lightbox and a second closes this dialog.
  keysSuspended: () => lightboxOpen.value,
})

watch(
  () => props.open,
  (open) => {
    if (open) reset()
    else {
      closeLightbox()
      releasePreview()
    }
  },
)

onBeforeUnmount(() => {
  closeLightbox()
  releasePreview()
})
</script>

<template>
  <dialog
    ref="root"
    class="up"
    aria-labelledby="up-title"
    :data-motion="reduceMotion ? 'reduce' : undefined"
    @cancel.prevent="onDialogCancel"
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
          <PhXCircle :size="24" aria-hidden="true" focusable="false" />
        </button>
      </div>

      <div class="up__body">
        <!-- ── LEFT: the staged file, its tags, and the hand-off ─────────── -->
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
            v-if="!file || phase === 'idle'"
            class="up__drop"
            data-testid="upload-drop"
            @dragover.prevent
            @drop.prevent="onDrop"
          >
            <PhUploadSimple :size="28" aria-hidden="true" focusable="false" />
            <label class="up__pick" for="up-file">{{ t('mv.gallery.uploadPick') }}</label>
            <span class="up__hint">{{ t('mv.gallery.uploadHint') }}</span>
          </div>

          <template v-else>
            <button
              class="up__preview"
              type="button"
              data-testid="upload-preview"
              :disabled="!previewUrl || previewFailed"
              :aria-label="t('mv.gallery.uploadPreview')"
              @click="openPreview"
            >
              <video v-if="previewIsVideo && previewUrl" :src="previewUrl" muted playsinline />
              <img
                v-else-if="previewIsImage && previewUrl && !previewFailed"
                :src="previewUrl"
                alt=""
                @error="onPreviewError"
              />
              <span v-else class="up__preview-fallback">
                <PhImageBroken :size="28" aria-hidden="true" focusable="false" />
                <span class="up__preview-filename">{{ displayName }}</span>
              </span>
            </button>

            <p class="up__status" :data-phase="phase" role="status">{{ statusText }}</p>

            <dl class="up__meta">
              <dt>{{ t('mv.gallery.uploadName') }}</dt>
              <dd>{{ displayName }}</dd>
              <dt>{{ t('mv.gallery.uploadSize') }}</dt>
              <dd>{{ displaySizeLabel }}</dd>
              <template v-if="uploaded?.width && uploaded?.height">
                <dt>{{ t('mv.gallery.uploadDims') }}</dt>
                <dd>{{ uploaded.width }}×{{ uploaded.height }}</dd>
              </template>
            </dl>

            <div class="up__actions">
              <button
                class="up__add"
                type="button"
                data-testid="upload-add"
                :disabled="!canAdd"
                @click="commitUpload"
              >
                <PhUploadSimple :size="18" aria-hidden="true" focusable="false" />
                <span>{{ addLabel }}</span>
              </button>
              <label class="up__replace" for="up-file">{{ t('mv.gallery.uploadReplace') }}</label>
            </div>
            <p v-if="failure" class="up__error" role="alert">{{ failureText }}</p>
          </template>

          <div v-if="picked" class="up__handoff" data-testid="upload-handoff">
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

        <!-- ── RIGHT: the source search and results ───────────────────────── -->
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
              class="up__ai-input"
              type="checkbox"
              data-testid="upload-ai-filter"
              @change="onAiChange"
            />
            <span class="up__ai-track" aria-hidden="true">
              <span class="up__ai-thumb"></span>
            </span>
            <span class="up__ai-label">{{ t('cm.tagfetch.portal.search.aiFilter') }}</span>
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
                @click="onResultClick(row)"
              >
                <img :src="thumbOf(row)" :alt="titleOf(row)" loading="lazy" />
                <span class="up__result-badge" data-testid="upload-result-badge" aria-hidden="true">
                  {{ sourceShortOf(row) }}
                </span>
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

        </section>
      </div>

      <!-- THE REAL LIGHTBOX, INLINE: it lives inside this <dialog>'s subtree
           and its `inline` mode renders fixed in place (no Teleport, no
           history), so the overlay paints above the top-layer dialog. -->
      <Lightbox
        v-if="open"
        :inline="true"
        :is-open="lightboxOpen"
        :current-index="lightboxIndex"
        :data="lightboxData"
        prefix="up"
        :tag-panel="true"
        :readonly="true"
        :arrow-nav="lightboxKind === 'result'"
        :media-url-fn="lightboxMediaUrl"
        :name-fn="lightboxName"
        :get-cat-list-fn="lightboxCatList"
        :get-tag-category-name-fn="lightboxTagCategory"
        :on-close="closeLightbox"
        @update:is-open="onLightboxOpenUpdate"
        @update:current-index="onLightboxIndexUpdate"
        @close="closeLightbox"
      />
    </div>
  </dialog>
</template>

<style scoped src="./UploadModal.css"></style>
