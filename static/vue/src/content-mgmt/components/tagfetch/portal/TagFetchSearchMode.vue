<script setup lang="ts">
/**
 * TagFetchSearchMode — 01 «Найти по тегам на сайтах».
 *
 * The content search that already existed, in the new frame: source pills, a tag
 * field with chips, a result wall, and per-result actions. The logic lives in
 * `useTagfetchSearch`; this file is the screen.
 *
 * Two things it will NOT do, both on purpose:
 *  · it does not offer a page-size selector (30/60/90) — the endpoint has no such
 *    parameter, and a control that changes nothing is a lie;
 *  · it does not silently drop the sources it cannot finish. The comics and
 *    multi-file sources are named in the rail with a link to `/mediavault/search`,
 *    where their readers and post downloads live. A pill that answered with an
 *    empty wall would be worse than a sentence.
 *
 * SFW: remote posts are masked exactly like every other tile in this build —
 * `isSfwMasked(source:id, 'tile')` + `SfwVeil`, first activation lifts the plate.
 * Tags stay readable (the owner's call, 2026-11-06).
 */
import { onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowSquareOut,
  PhCheck,
  PhCircleNotch,
  PhDownloadSimple,
  PhMagnifyingGlass,
  PhWarningCircle,
  PhX,
} from '@phosphor-icons/vue'
import SfwVeil from '../../../../shared/sfw/SfwVeil.vue'
import { isSfwMasked, revealFile, sfwCopy } from '../../../../shared/sfw'
import { useTagfetchSearch } from '../../../composables/useTagfetchSearch'
import type { SearchHit } from '../../../composables/useTagfetchSearch'

const props = defineProps<{ initialQuery?: string }>()

const { t } = useI18n()

const {
  sources,
  enabled,
  tags,
  draft,
  aiFilter,
  page,
  loading,
  error,
  errorKey,
  hits,
  sourceState,
  shownTotal,
  sitesTotal,
  searched,
  downloadState,
  selectedSources,
  toggleSource,
  toggleAll,
  allSelected,
  addTag,
  removeTag,
  onDraftKeydown,
  search,
  download,
} = useTagfetchSearch()

function masked(hit: SearchHit): boolean {
  return isSfwMasked(`${hit.source.bucket}:${hit.id}`, 'tile')
}

function onCardActivate(hit: SearchHit): void {
  if (masked(hit)) revealFile(`${hit.source.bucket}:${hit.id}`, 'tile')
}

function downloadLabel(hit: SearchHit): string {
  switch (downloadState.value[hit.key]) {
    case 'pending':
      return t('cm.tagfetch.portal.search.downloading')
    case 'done':
      return t('cm.tagfetch.portal.search.downloaded')
    case 'failed':
      return t('cm.tagfetch.portal.search.downloadRetry')
    default:
      return t('cm.tagfetch.portal.search.download')
  }
}

function onDownload(hit: SearchHit): void {
  if (downloadState.value[hit.key] === 'pending') return
  void download(hit)
}

onMounted(() => {
  if (props.initialQuery) {
    for (const tag of props.initialQuery.split(/\s+/).filter(Boolean)) addTag(tag)
  }
})
</script>

<template>
  <div class="tsm">
    <aside class="tsm-panel">
      <div class="tsm-head">
        <h2 class="tsm-head-title">{{ t('cm.tagfetch.portal.search.where') }}</h2>
        <span class="tsm-count">{{ selectedSources.length }} / {{ sources.length }}</span>
        <span class="tsm-spacer" />
        <button type="button" class="tsm-link-btn" @click="toggleAll">
          {{ allSelected() ? t('cm.tagfetch.portal.search.none') : t('cm.tagfetch.portal.search.all') }}
        </button>
      </div>

      <div class="tsm-srcrow">
        <button
          v-for="source in sources"
          :key="source.bucket"
          type="button"
          class="tsm-src"
          :class="{ 'tsm-src--on': enabled[source.bucket] }"
          :aria-pressed="enabled[source.bucket] ? 'true' : 'false'"
          @click="toggleSource(source.bucket)"
        >
          <i v-if="enabled[source.bucket]" aria-hidden="true" />
          {{ source.label }}
        </button>
      </div>

      <p class="tsm-note">
        <PhWarningCircle :size="14" />
        <span>
          {{ t('cm.tagfetch.portal.search.elsewhere') }}
          <a href="/mediavault/search">{{ t('cm.tagfetch.portal.search.elsewhereLink') }}</a>
        </span>
      </p>

      <div class="tsm-head">
        <h2 class="tsm-head-title">{{ t('cm.tagfetch.portal.search.tags') }}</h2>
        <span class="tsm-count">{{ tags.length }}</span>
      </div>

      <div class="tsm-tagfield">
        <span v-for="tag in tags" :key="tag" class="tsm-chip">
          {{ tag }}
          <button type="button" :aria-label="t('cm.tagfetch.portal.search.removeTag', { tag })" @click="removeTag(tag)">
            <PhX :size="11" />
          </button>
        </span>
        <input
          v-model="draft"
          type="text"
          class="tsm-input"
          :placeholder="t('cm.tagfetch.portal.search.placeholder')"
          :aria-label="t('cm.tagfetch.portal.search.addTag')"
          @keydown="onDraftKeydown"
        >
      </div>
      <p class="tsm-hint">{{ t('cm.tagfetch.portal.search.tagsHint') }}</p>

      <label class="tsm-ai">
        <input v-model="aiFilter" type="checkbox">
        <span>{{ t('cm.tagfetch.portal.search.aiFilter') }}</span>
      </label>

      <button
        type="button"
        class="tsm-primary"
        :disabled="loading || tags.length === 0 || selectedSources.length === 0"
        @click="search(1)"
      >
        <PhCircleNotch v-if="loading" :size="15" class="tsm-spin" />
        <PhMagnifyingGlass v-else :size="15" />
        {{ t('cm.tagfetch.portal.search.run', { n: selectedSources.length }) }}
      </button>
      <p class="tsm-hint tsm-hint--center">{{ t('cm.tagfetch.portal.search.runHint') }}</p>
    </aside>

    <section class="tsm-panel tsm-panel--flush">
      <div class="tsm-reshead">
        <div class="tsm-reshead-main">
          <h2 class="tsm-head-title">{{ t('cm.tagfetch.portal.search.results') }}</h2>
          <p class="tsm-sub">
            <template v-if="searched">
              {{ t('cm.tagfetch.portal.search.shown', { shown: shownTotal, total: sitesTotal }) }}
            </template>
            <template v-else>{{ t('cm.tagfetch.portal.search.notYet') }}</template>
          </p>
        </div>
      </div>

      <ul v-if="sourceState.some((s) => s.error)" class="tsm-fails">
        <li v-for="s in sourceState.filter((x) => x.error)" :key="s.source.bucket">
          <PhWarningCircle :size="13" />
          <span>{{ s.source.label }}: {{ s.error }}</span>
        </li>
      </ul>

      <p v-if="error" class="tsm-state tsm-state--warn">
        <PhWarningCircle :size="16" />
        <span>{{ error }}</span>
      </p>
      <p v-else-if="errorKey === 'empty'" class="tsm-state tsm-state--warn">
        <PhWarningCircle :size="16" />
        <span>{{ t('cm.tagfetch.portal.search.errEmpty') }}</span>
      </p>
      <p v-else-if="errorKey === 'no-sources'" class="tsm-state tsm-state--warn">
        <PhWarningCircle :size="16" />
        <span>{{ t('cm.tagfetch.portal.search.errNoSources') }}</span>
      </p>

      <p v-if="loading && hits.length === 0" class="tsm-state">
        <PhCircleNotch :size="18" class="tsm-spin" />
        <span>{{ t('cm.tagfetch.portal.search.loading') }}</span>
      </p>

      <div v-else-if="searched && hits.length === 0 && !error" class="tsm-state tsm-state--col">
        <PhMagnifyingGlass :size="20" />
        <strong>{{ t('cm.tagfetch.portal.search.empty') }}</strong>
        <span>{{ t('cm.tagfetch.portal.search.emptyHint') }}</span>
      </div>

      <ul v-else-if="hits.length > 0" class="tsm-grid">
        <li v-for="hit in hits" :key="hit.key" class="tsm-card">
          <button
            type="button"
            class="tsm-thumb"
            :aria-label="masked(hit) ? sfwCopy().label : hit.id"
            @click="onCardActivate(hit)"
          >
            <img :src="hit.previewUrl" alt="" loading="lazy">
            <SfwVeil v-if="masked(hit)" />
            <span class="tsm-badge">{{ hit.source.label }}</span>
          </button>
          <div class="tsm-body">
            <div class="tsm-row">
              <span class="tsm-id">
                #{{ hit.id }}<template v-if="hit.width && hit.height"> · {{ hit.width }}×{{ hit.height }}</template>
              </span>
            </div>
            <div class="tsm-tags">
              <span v-for="tag in hit.tags.slice(0, 4)" :key="tag" class="tsm-mini-chip">{{ tag }}</span>
              <span v-if="hit.tags.length > 4" class="tsm-mini-chip tsm-mini-chip--more">+{{ hit.tags.length - 4 }}</span>
            </div>
            <div class="tsm-acts">
              <button
                type="button"
                class="tsm-act"
                :class="{ 'tsm-act--ok': downloadState[hit.key] === 'done' }"
                :disabled="downloadState[hit.key] === 'pending'"
                :title="downloadLabel(hit)"
                :aria-label="downloadLabel(hit)"
                @click="onDownload(hit)"
              >
                <PhCheck v-if="downloadState[hit.key] === 'done'" :size="14" />
                <PhCircleNotch v-else-if="downloadState[hit.key] === 'pending'" :size="14" class="tsm-spin" />
                <PhDownloadSimple v-else :size="14" />
              </button>
              <a
                v-if="hit.pageUrl"
                class="tsm-act"
                :href="hit.pageUrl"
                target="_blank"
                rel="noopener noreferrer"
                :title="t('cm.tagfetch.portal.search.open')"
                :aria-label="t('cm.tagfetch.portal.search.open')"
              >
                <PhArrowSquareOut :size="14" />
              </a>
            </div>
          </div>
        </li>
      </ul>

      <div v-if="searched && (hits.length > 0 || page > 1)" class="tsm-resfoot">
        <button type="button" class="tsm-ghost" :disabled="page <= 1 || loading" @click="search(page - 1)">
          {{ t('cm.tagfetch.portal.search.prev') }}
        </button>
        <span class="tsm-page">{{ t('cm.tagfetch.portal.search.pageN', { n: page }) }}</span>
        <button
          type="button"
          class="tsm-ghost"
          :disabled="loading || hits.length === 0"
          @click="search(page + 1)"
        >
          {{ t('cm.tagfetch.portal.search.next') }}
        </button>
        <span class="tsm-spacer" />
        <span class="tsm-hint">{{ t('cm.tagfetch.portal.search.footHint') }}</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.tsm {
  display: grid;
  grid-template-columns: minmax(0, 352px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  margin-top: 22px;
}

.tsm-panel {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
}

.tsm-panel:first-child {
  position: sticky;
  top: 12px;
}

.tsm-panel--flush {
  padding: 0;
  overflow: hidden;
}

/* ── rail ── */
.tsm-head {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 17px 0 9px;
}

.tsm-head:first-child {
  margin-top: 0;
}

.tsm-head-title {
  font-family: var(--font-heading);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text2);
}

.tsm-count {
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.tsm-spacer {
  flex: 1;
}

.tsm-link-btn {
  border: 0;
  background: none;
  color: var(--accent);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  padding: 0;
}

.tsm-link-btn:hover {
  text-decoration: underline;
}

.tsm-srcrow {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tsm-src {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition), background var(--transition);
}

.tsm-src:hover {
  border-color: var(--border-light);
  color: var(--text);
}

.tsm-src--on {
  color: var(--text);
  border-color: color-mix(in srgb, var(--accent) 32%, transparent);
  background: var(--accent-glow);
}

.tsm-src--on i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent);
}

.tsm-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 9px 11px;
  border: 1px dashed color-mix(in srgb, var(--accent) 32%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  font-size: 11.5px;
  line-height: 1.45;
  color: #f7b955;
}

[data-theme='light'] .tsm-note {
  color: #9a5b00;
}

.tsm-note svg {
  flex: none;
  margin-top: 1px;
}

.tsm-note a {
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.tsm-tagfield {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 64px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
}

.tsm-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px 3px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface2);
  color: var(--text);
  font-size: 12px;
}

.tsm-chip button {
  display: inline-flex;
  border: 0;
  background: none;
  padding: 0;
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition);
}

.tsm-chip button:hover {
  color: var(--danger);
}

.tsm-input {
  flex: 1;
  min-width: 110px;
  padding: 4px 2px;
  border: 0;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
}

.tsm-input::placeholder {
  color: #7f7f7f;
}

.tsm-input:focus {
  outline: none;
}

.tsm-hint {
  margin-top: 8px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
}

.tsm-hint--center {
  text-align: center;
}

.tsm-ai {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  font-size: 12px;
  color: var(--text2);
  cursor: pointer;
}

.tsm-ai input {
  accent-color: var(--accent);
}

.tsm-primary {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  margin-top: 14px;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--accent-contrast);
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.tsm-primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.tsm-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.tsm-primary:focus-visible,
.tsm-src:focus-visible,
.tsm-ghost:focus-visible,
.tsm-act:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* ── results ── */
.tsm-reshead {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 16px;
  padding: 16px 18px 14px;
  border-bottom: 1px solid var(--border);
}

.tsm-sub {
  margin-top: 5px;
  font-size: 12.5px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tsm-fails {
  margin: 0;
  padding: 10px 18px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-bottom: 1px solid var(--border);
  font-size: 11.5px;
  color: #f7b955;
}

[data-theme='light'] .tsm-fails {
  color: #9a5b00;
}

.tsm-fails li {
  display: flex;
  align-items: center;
  gap: 6px;
}

.tsm-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 40px 24px;
  font-size: 13px;
  color: var(--text2);
  text-align: center;
}

.tsm-state--warn {
  color: var(--warning);
  padding: 16px 18px;
}

.tsm-state--col {
  flex-direction: column;
  gap: 8px;
  padding: 52px 24px;
}

.tsm-state--col strong {
  font-size: 15px;
  color: var(--text);
}

.tsm-state--col span {
  max-width: 52ch;
  line-height: 1.6;
}

/* 3 columns of 3:2 frames, hairline gutters — the mockup's wall. */
.tsm-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  background: var(--border);
  list-style: none;
  margin: 0;
}

.tsm-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--surface);
}

.tsm-thumb {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 2;
  padding: 0;
  border: 0;
  overflow: hidden;
  background: var(--surface2);
  cursor: pointer;
}

.tsm-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.tsm-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 7px;
  border-radius: var(--radius-chip);
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  color: var(--text);
  font-size: 10.5px;
  font-weight: 600;
}

.tsm-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 11px;
}

.tsm-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.tsm-id {
  font-size: 11.5px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tsm-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-height: 19px;
}

.tsm-mini-chip {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.tsm-mini-chip--more {
  border: 1px dashed var(--border-light);
  background: transparent;
}

.tsm-acts {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.tsm-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface2);
  color: var(--text2);
  cursor: pointer;
  transition: color var(--transition), border-color var(--transition);
}

.tsm-act:hover {
  color: var(--text);
  border-color: var(--border-light);
}

.tsm-act--ok {
  color: #7fd08a;
  border-color: color-mix(in srgb, #7fd08a 30%, transparent);
  background: color-mix(in srgb, #7fd08a 12%, transparent);
}

[data-theme='light'] .tsm-act--ok {
  color: #2f7d43;
}

.tsm-act:disabled {
  cursor: default;
}

.tsm-resfoot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 14px 18px;
  border-top: 1px solid var(--border);
}

.tsm-ghost {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: color var(--transition), background var(--transition), border-color var(--transition);
}

.tsm-ghost:hover:not(:disabled) {
  color: var(--text);
  background: var(--surface2);
  border-color: var(--border-light);
}

.tsm-ghost:disabled {
  opacity: 0.4;
  cursor: default;
}

.tsm-page {
  font-size: 12px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tsm-spin {
  animation: tsm-spin 1s linear infinite;
}

@keyframes tsm-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1200px) {
  .tsm {
    grid-template-columns: minmax(0, 1fr);
  }

  .tsm-panel:first-child {
    position: static;
  }
}

@media (max-width: 860px) {
  .tsm-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .tsm-src,
  .tsm-primary,
  .tsm-act,
  .tsm-ghost,
  .tsm-chip button {
    transition: none !important;
  }

  .tsm-spin {
    animation-duration: 3s;
  }
}
</style>
