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
 * ── THE PREVIEW IS A LIGHTBOX, NOT A SECOND VIEWER ──────────────────────────
 * The left pane shows the local object URL while the file is in flight, then the
 * library path. Pressing it opens the app's ONE lightbox through the gallery's
 * own bridge (`core/lightbox/bridge.ts`), so zoom/fullscreen/tag editing are the
 * app's, not a modal-local re-implementation.
 */

import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { PhArrowRight, PhMagnifyingGlass, PhUploadSimple, PhX } from '@phosphor-icons/vue'

import { postJson, postMultipart } from '@/shared/api'
import { proxiedCdnUrl } from '@/shared/cdnProxy'
import { useModalSurface } from '@/shared/modal/useModalSurface'
import { can, readShellPerms } from '@/shared/perms'
import { useGalleryStore } from '../../../stores/useGallery'
import { useSearch, type CsResultWithSource } from '../../../hooks/useSearch'
import { useLightboxBridge } from '../core/lightbox/bridge'
import type { GalleryFile } from '../core/types'
import { t } from './gallery-i18n'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const store = useGalleryStore()
const lightbox = useLightboxBridge()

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

const file = ref<File | null>(null)
const previewUrl = ref<string>('')
const uploaded = ref<UploadedFile | null>(null)
const phase = ref<Phase>('idle')
const failure = ref<string>('')
const copied = ref(false)
const picked = ref<CsResultWithSource | null>(null)
/** The upload modal's own query box — separate from the wall's `store.query`. */
const localQuery = ref('')

const canUpload = computed<boolean>(() => can(readShellPerms(), 'download'))

/** Media-only, because the server's whitelist is `_MEDIA_EXTS` — same list. */
const ACCEPT = 'image/*,video/*,audio/*'

/* `useSearch` is created once per modal, not per search: its block cache is what
 * makes a second search cheap, and recreating it would throw that away. Sites
 * are the two boorus that describe art (the defaults `STATIC_SOURCES` ships
 * checked). The destructured refs unwrap in the template like top-level refs. */
const {
  query: csQuery,
  pageItems,
  loading: csLoading,
  error: csError,
  search: runCsSearch,
  setSelectedSites,
  setPageSize,
} = useSearch()
setSelectedSites(['r34', 'dan'])
setPageSize(24)

function reset(): void {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  file.value = null
  uploaded.value = null
  phase.value = 'idle'
  failure.value = ''
  copied.value = false
  picked.value = null
  localQuery.value = ''
}

function runSearch(): void {
  const q = localQuery.value.trim()
  if (q === '') return
  void runCsSearch(q)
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

/** The library path is what the lightbox serves; the object URL is only preview. */
function openPreview(): void {
  const up = uploaded.value
  if (up === null) return
  const item: GalleryFile = {
    path: up.path,
    name: up.name,
    tags: '',
    type: up.type === 'video' ? 'video' : 'image',
    width: up.width,
    height: up.height,
    mtime: 0,
    source_site: null,
    fetched: false,
    rating: null,
  }
  lightbox.open([item], 0)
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
  },
)

onBeforeUnmount(() => {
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
        <!-- ── LEFT: the file, its bytes, and a way into the lightbox ─────── -->
        <section class="up__left" :aria-label="t('mv.gallery.uploadPreview')">
          <input
            id="up-file"
            ref="fileInput"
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
              :disabled="uploaded === null"
              :aria-label="t('mv.gallery.uploadPreview')"
              @click="openPreview"
            >
              <video v-if="file && file.type.startsWith('video/')" :src="previewUrl" muted playsinline />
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
            <input
              v-model="localQuery"
              class="up__input"
              type="search"
              data-testid="upload-search-input"
              :placeholder="t('mv.gallery.uploadSearchPlaceholder')"
              :aria-label="t('mv.gallery.uploadSearchTitle')"
            />
            <button class="up__go" type="submit" data-testid="upload-search-go">
              <PhMagnifyingGlass :size="18" aria-hidden="true" focusable="false" />
              <span>{{ t('mv.gallery.uploadSearch') }}</span>
            </button>
          </form>

          <p v-if="csError" class="up__error" role="alert">{{ csError }}</p>
          <p v-else-if="csLoading" class="up__hint" role="status">
            {{ t('mv.gallery.uploadSearching') }}
          </p>
          <p
            v-else-if="pageItems.length === 0 && csQuery"
            class="up__hint"
          >{{ t('mv.gallery.uploadSearchEmpty') }}</p>

          <ul v-if="pageItems.length > 0" class="up__grid">
            <li v-for="row in pageItems" :key="row._source + ':' + row.id">
              <button
                class="up__result"
                type="button"
                :aria-pressed="isPicked(row)"
                :title="labelOf(row)"
                @click="picked = row"
              >
                <img :src="thumbOf(row)" :alt="labelOf(row)" loading="lazy" />
                <span class="up__result-src">{{ row._source }}</span>
              </button>
            </li>
          </ul>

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
    </div>
  </dialog>
</template>

<style scoped src="./UploadModal.css"></style>
