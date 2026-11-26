<script setup lang="ts">
/**
 * TagFetchIqdbMode — «По файлу»: the first UI for
 * `POST /api/samples/{id}/iqdb`.
 *
 * THE THREE OUTCOMES ARE THE SCREEN. «Нашлось», «сайт ответил — нет» and «сайт не
 * ответил» are three different empty-ish states with their own wording and
 * action, because collapsing them into one empty box is exactly the lie the
 * endpoint's own reason taxonomy exists to prevent. `no_matches` is success.
 *
 * THE PICKER IS SAMPLE-SCOPED, AND THE ONE LINE ABOVE IT SAYS SO. The endpoint
 * addresses a preview by a digest of its path and only knows files the sample
 * walk finds, so there is no drop zone here: a control that accepted an
 * arbitrary file would 404. Writing the tags it finds goes through
 * `POST /api/save_file` (`source: 'tag_editor'`) after an explicit confirmation
 * row — nothing lands on a file silently.
 */
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhArrowSquareOut,
  PhCheck,
  PhCircleNotch,
  PhImage,
  PhMagnifyingGlass,
  PhWarningCircle,
  PhX,
} from '@phosphor-icons/vue'
import SfwVeil from '../../../../shared/sfw/SfwVeil.vue'
import { isSfwMasked, revealFile, sfwCopy } from '../../../../shared/sfw'
import { useTagfetchIqdb } from '../../../composables/useTagfetchIqdb'
import type { IqdbMatch, SampleItem } from '../../../composables/useTagfetchIqdb'
import TagfetchStatePill from './TagfetchStatePill.vue'

const emit = defineEmits<{ 'open-auto': [] }>()

const { t } = useI18n()

const {
  samplesTotal,
  samplesLoading,
  samplesError,
  filter,
  visibleSamples,
  selectedId,
  selected,
  searching,
  outcome,
  matches,
  bestMatch,
  reason,
  error,
  pendingTags,
  saving,
  savedMessage,
  saveError,
  replaceMatch,
  replacing,
  replaceResult,
  replaceError,
  replaceNotice,
  replaceStepOrder,
  failedReplaceStep,
  replaceBlockedReason,
  canReplace,
  loadSamples,
  select,
  lookup,
  cancelLookup,
  togglePending,
  propose,
  saveTags,
  openReplace,
  closeReplace,
  confirmReplace,
} = useTagfetchIqdb()

const iqdbCopy = computed(() => ({
  title: t('cm.tagfetch.portal.iqdb.jobTitle', { name: selected.value?.name ?? '' }),
  waiting: t('cm.tagfetch.portal.iqdb.jobWaiting'),
  answered: (n: number) => (n > 0
    ? t('cm.tagfetch.portal.iqdb.jobFound', { n })
    : t('cm.tagfetch.portal.iqdb.jobNoMatch')),
  reasonText: (code: string) => t(`cm.tagfetch.portal.iqdb.reasons.${code}`, code),
}))

function onLookup(): void {
  void lookup(iqdbCopy.value)
}

function thumbUrl(item: SampleItem): string {
  return `/api/thumbnail?path=${encodeURIComponent(item.path)}`
}

function masked(item: SampleItem): boolean {
  return isSfwMasked(item.path, 'tile')
}

function reveal(item: SampleItem): void {
  if (masked(item)) revealFile(item.path, 'tile')
}

function sampleState(item: SampleItem): 'ready' | 'never' {
  return item.tags ? 'ready' : 'never'
}

function sampleStateLabel(item: SampleItem): string {
  return item.tags
    ? t('cm.tagfetch.portal.iqdb.hasTags')
    : t('cm.tagfetch.portal.iqdb.noOwnTags')
}

function reasonText(): string {
  return t(`cm.tagfetch.portal.iqdb.reasons.${reason.value}`, reason.value)
}

function similarity(match: IqdbMatch): string {
  return match.similarity === null
    ? t('cm.tagfetch.portal.iqdb.unscored')
    : `${match.similarity}%`
}

function onSave(): void {
  void saveTags(pendingTags.value)
}

/** Human text for a blocked replace, or '' when the button is usable. */
function replaceReason(match: IqdbMatch): string {
  const key = replaceBlockedReason(match)
  return key ? t(`cm.tagfetch.portal.iqdb.${key}`) : ''
}

function stepLabel(step: string): string {
  return t(`cm.tagfetch.portal.iqdb.replaceSteps.${step}`, step)
}

function stepState(step: string): string {
  if (replacing.value && !replaceResult.value) return t('cm.tagfetch.portal.iqdb.replaceStepRunning')
  const status = replaceResult.value?.steps?.[step as 'trashed' | 'downloaded' | 'classified']
  if (!status) return t('cm.tagfetch.portal.iqdb.replaceStepIdle')
  return status.ok
    ? t('cm.tagfetch.portal.iqdb.replaceStepOk')
    : t('cm.tagfetch.portal.iqdb.replaceStepFailed')
}

function stepError(step: string): string {
  const status = replaceResult.value?.steps?.[step as 'trashed' | 'downloaded' | 'classified']
  return status?.error ? String(status.error) : ''
}

function replaceErrorText(): string {
  if (!replaceError.value) return ''
  const code = replaceError.value
  return t(`cm.tagfetch.portal.iqdb.replaceReasons.${code}`, code)
}

onMounted(() => {
  void loadSamples()
})
</script>

<template>
  <div class="tiq">
    <aside class="tiq-panel tiq-rail">
      <div class="tiq-head">
        <h2 class="tiq-head-title">{{ t('cm.tagfetch.portal.iqdb.picker') }}</h2>
        <span class="tiq-count">{{ samplesTotal }}</span>
      </div>

      <input
        v-model="filter"
        type="search"
        class="tiq-filter"
        :placeholder="t('cm.tagfetch.portal.iqdb.filter')"
        :aria-label="t('cm.tagfetch.portal.iqdb.filter')"
      >

      <p v-if="samplesError" class="tiq-warn">
        <PhWarningCircle :size="14" />
        <span>{{ t('cm.tagfetch.untagged.loadFailed') }} {{ samplesError }}</span>
      </p>
      <p v-else-if="samplesLoading && visibleSamples.length === 0" class="tiq-state">
        <PhCircleNotch :size="15" class="tiq-spin" />
        <span>{{ t('cm.tagfetch.portal.iqdb.loading') }}</span>
      </p>
      <div v-else-if="visibleSamples.length === 0" class="tiq-state tiq-state--col">
        <PhImage :size="18" />
        <span>{{ t('cm.tagfetch.portal.iqdb.noSamples') }}</span>
      </div>

      <ul v-else class="tiq-list">
        <li v-for="item in visibleSamples" :key="item.id">
          <button
            type="button"
            class="tiq-row"
            :class="{ 'tiq-row--on': item.id === selectedId }"
            @click="select(item.id)"
          >
            <span class="tiq-thumb" @click.stop="reveal(item)">
              <img :src="thumbUrl(item)" alt="" loading="lazy">
              <SfwVeil v-if="masked(item)" />
            </span>
            <span class="tiq-row-main">
              <span class="tiq-row-name" :title="item.name">{{ item.name }}</span>
              <span class="tiq-row-sub">
                <TagfetchStatePill :state="sampleState(item)" :label="sampleStateLabel(item)" size="sm" />
              </span>
            </span>
          </button>
        </li>
      </ul>

      <p class="tiq-hint">{{ t('cm.tagfetch.portal.iqdb.scopeHint') }}</p>
    </aside>

    <section class="tiq-panel">
      <p v-if="replaceNotice" class="tiq-ok">
        <PhCheck :size="14" />
        <span>{{ t(`cm.tagfetch.portal.iqdb.${replaceNotice}`) }}</span>
      </p>

      <div v-if="!selected" class="tiq-state tiq-state--col">
        <PhImage :size="20" />
        <strong>{{ t('cm.tagfetch.portal.iqdb.pickOne') }}</strong>
        <span>{{ t('cm.tagfetch.portal.iqdb.pickOneHint') }}</span>
      </div>

      <template v-else>
        <div class="tiq-picked">
          <span class="tiq-picked-thumb">
            <img :src="thumbUrl(selected)" alt="">
            <SfwVeil v-if="masked(selected)" />
          </span>
          <div class="tiq-picked-main">
            <h3 class="tiq-picked-name">{{ selected.name }}</h3>
            <p class="tiq-picked-meta">
              {{ selected.path }}
              <template v-if="selected.width && selected.height"> · {{ selected.width }}×{{ selected.height }}</template>
            </p>
            <div class="tiq-picked-pills">
              <TagfetchStatePill :state="sampleState(selected)" :label="sampleStateLabel(selected)" />
            </div>
            <div class="tiq-picked-actions">
              <button type="button" class="tiq-primary" :disabled="searching" @click="onLookup">
                <PhCircleNotch v-if="searching" :size="15" class="tiq-spin" />
                <PhMagnifyingGlass v-else :size="15" />
                {{ searching ? t('cm.tagfetch.portal.iqdb.asking') : t('cm.tagfetch.portal.iqdb.ask') }}
              </button>
              <button v-if="searching" type="button" class="tiq-ghost" @click="cancelLookup">
                {{ t('cm.tagfetch.portal.iqdb.stopWaiting') }}
              </button>
              <span class="tiq-hint">{{ t('cm.tagfetch.portal.iqdb.waitHint') }}</span>
            </div>
          </div>
        </div>

        <p v-if="error" class="tiq-warn">
          <PhWarningCircle :size="14" />
          <span>{{ error }}</span>
        </p>

        <!-- A · matches -->
        <div v-if="outcome === 'matches'" class="tiq-outcome">
          <div class="tiq-outcome-head">
            <TagfetchStatePill state="ready" :label="t('cm.tagfetch.portal.iqdb.foundN', { n: matches.length })" />
          </div>

          <ul class="tiq-matches">
            <li
              v-for="(match, index) in matches"
              :key="`${match.service}-${match.post_id}-${index}`"
              class="tiq-match"
              :class="{ 'tiq-match--best': match === bestMatch }"
            >
              <img v-if="match.thumbnail" class="tiq-match-thumb" :src="match.thumbnail" alt="" loading="lazy">
              <span v-else class="tiq-match-thumb tiq-match-thumb--none" aria-hidden="true" />
              <div class="tiq-match-main">
                <div class="tiq-match-top">
                  <span class="tiq-svc">{{ match.service }}</span>
                  <span v-if="match.section" class="tiq-sect">{{ match.section }}</span>
                  <span class="tiq-sim">
                    <span class="tiq-sim-num">{{ similarity(match) }}</span>
                    <span v-if="match.similarity !== null" class="tiq-sim-bar">
                      <i :style="{ width: `${match.similarity}%` }" />
                    </span>
                  </span>
                </div>
                <div class="tiq-match-tags">
                  <span v-for="tag in match.tags.slice(0, 8)" :key="tag" class="tiq-mini-chip">{{ tag }}</span>
                  <span v-if="match.tags.length > 8" class="tiq-mini-chip tiq-mini-chip--more">
                    +{{ match.tags.length - 8 }}
                  </span>
                </div>
                <div class="tiq-match-foot">
                  <button
                    type="button"
                    class="tiq-ghost"
                    :disabled="match.tags.length === 0"
                    @click="propose(match)"
                  >
                    {{ t('cm.tagfetch.portal.iqdb.takeN', { n: match.tags.length }) }}
                  </button>
                  <a
                    v-if="match.post_url"
                    class="tiq-quiet"
                    :href="match.post_url"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <PhArrowSquareOut :size="12" />
                    {{ t('cm.tagfetch.portal.iqdb.openPost') }}
                  </a>
                </div>
                <div class="tiq-replace-row">
                  <button
                    type="button"
                    class="tiq-ghost tiq-replace"
                    :disabled="!canReplace(match) || replacing"
                    :title="replaceReason(match)"
                    @click="openReplace(match)"
                  >
                    {{ t('cm.tagfetch.portal.iqdb.replace') }}
                  </button>
                  <span class="tiq-hint">{{ t('cm.tagfetch.portal.iqdb.replaceHint') }}</span>
                </div>
              </div>
            </li>
          </ul>

          <!-- The confirmation row: nothing is written before this. -->
          <div v-if="pendingTags.length > 0" class="tiq-confirm">
            <div class="tiq-confirm-head">
              <TagfetchStatePill state="proposed" :label="t('cm.tagfetch.portal.iqdb.picked')" />
              <span class="tiq-hint">{{ t('cm.tagfetch.portal.iqdb.confirmHint') }}</span>
            </div>
            <div class="tiq-confirm-tags">
              <button
                v-for="tag in pendingTags"
                :key="tag"
                type="button"
                class="tiq-tchip"
                :title="t('cm.tagfetch.portal.iqdb.dropTag')"
                @click="togglePending(tag)"
              >
                <PhCheck :size="11" />
                {{ tag }}
              </button>
            </div>
            <div class="tiq-confirm-acts">
              <button type="button" class="tiq-primary" :disabled="saving || pendingTags.length === 0" @click="onSave">
                <PhCircleNotch v-if="saving" :size="14" class="tiq-spin" />
                {{ t('cm.tagfetch.portal.iqdb.saveN', { n: pendingTags.length }) }}
              </button>
              <button type="button" class="tiq-ghost" :disabled="saving" @click="pendingTags = []">
                <PhX :size="12" />
                {{ t('cm.tagfetch.portal.iqdb.cancel') }}
              </button>
              <span class="tiq-hint">{{ t('cm.tagfetch.portal.iqdb.saveHint') }}</span>
            </div>
          </div>

          <p v-if="savedMessage" class="tiq-ok">
            <PhCheck :size="14" />
            <span>{{ t('cm.tagfetch.portal.iqdb.saved') }}</span>
          </p>
          <p v-if="saveError" class="tiq-warn">
            <PhWarningCircle :size="14" />
            <span>{{ saveError }}</span>
          </p>
        </div>

        <!-- B · answered, no match -->
        <div v-else-if="outcome === 'no-match'" class="tiq-empty tiq-empty--no">
          <span class="tiq-empty-icon"><PhMagnifyingGlass :size="20" /></span>
          <h4>{{ t('cm.tagfetch.portal.iqdb.noMatchTitle') }}</h4>
          <p>{{ t('cm.tagfetch.portal.iqdb.noMatchBody') }}</p>
          <div class="tiq-empty-acts">
            <button type="button" class="tiq-ghost" :disabled="searching" @click="onLookup">
              {{ t('cm.tagfetch.portal.iqdb.askAgain') }}
            </button>
            <button type="button" class="tiq-primary" @click="emit('open-auto')">
              {{ t('cm.tagfetch.portal.iqdb.toQueue') }}
            </button>
          </div>
        </div>

        <!-- C · no verdict: the request never got a comparison -->
        <div v-else-if="outcome === 'no-verdict'" class="tiq-empty tiq-empty--void">
          <span class="tiq-empty-icon"><PhWarningCircle :size="20" /></span>
          <h4>{{ t('cm.tagfetch.portal.iqdb.noVerdictTitle') }}</h4>
          <p>{{ t('cm.tagfetch.portal.iqdb.noVerdictBody') }}</p>
          <span class="tiq-code">{{ reasonText() }}</span>
          <div class="tiq-empty-acts">
            <button type="button" class="tiq-primary" :disabled="searching" @click="onLookup">
              {{ t('cm.tagfetch.portal.iqdb.retryNow') }}
            </button>
          </div>
        </div>

        <!-- while the one request is in flight -->
        <p v-else-if="searching" class="tiq-state">
          <PhCircleNotch :size="16" class="tiq-spin" />
          <span>{{ t('cm.tagfetch.portal.iqdb.asking') }} {{ t('cm.tagfetch.portal.iqdb.waitHint') }}</span>
        </p>
      </template>
    </section>

    <div v-if="replaceMatch" class="tiq-modal-overlay" @click.self="closeReplace">
      <div class="tiq-modal" role="dialog" aria-modal="true" :aria-label="t('cm.tagfetch.portal.iqdb.replaceTitle')">
        <h4 class="tiq-modal-title">{{ t('cm.tagfetch.portal.iqdb.replaceTitle') }}</h4>
        <p class="tiq-modal-copy">{{ t('cm.tagfetch.portal.iqdb.replaceHint') }}</p>
        <p class="tiq-modal-target">
          {{ replaceMatch.service }} · {{ replaceMatch.post_id }}
        </p>

        <ul class="tiq-replace-steps">
          <li
            v-for="step in replaceStepOrder"
            :key="step"
            class="tiq-replace-step"
            :class="{
              'tiq-replace-step--ok': replaceResult?.steps?.[step]?.ok === true,
              'tiq-replace-step--bad': replaceResult?.steps?.[step]?.ok === false,
            }"
          >
            <span class="tiq-replace-step-name">{{ stepLabel(step) }}</span>
            <span class="tiq-replace-step-state">{{ stepState(step) }}</span>
            <span v-if="stepError(step)" class="tiq-replace-step-error">{{ stepError(step) }}</span>
          </li>
        </ul>

        <p v-if="replaceError" class="tiq-warn">
          <PhWarningCircle :size="14" />
          <span>
            {{ t('cm.tagfetch.portal.iqdb.replaceFailed', { step: failedReplaceStep ? stepLabel(failedReplaceStep) : '—' }) }}
            {{ replaceErrorText() }}
          </span>
        </p>

        <div class="tiq-modal-acts">
          <button
            type="button"
            class="tiq-primary tiq-replace-confirm"
            :disabled="replacing || (replaceResult?.trashed === true && replaceResult?.ok === false)"
            @click="confirmReplace"
          >
            <PhCircleNotch v-if="replacing" :size="14" class="tiq-spin" />
            {{ replacing ? t('cm.tagfetch.portal.iqdb.replaceRunning') : t('cm.tagfetch.portal.iqdb.replaceConfirm') }}
          </button>
          <button type="button" class="tiq-ghost" :disabled="replacing" @click="closeReplace">
            {{ t('cm.tagfetch.portal.iqdb.cancel') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tiq {
  display: grid;
  grid-template-columns: minmax(0, 330px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  margin-top: 22px;
}

.tiq-panel {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
}

.tiq-rail {
  position: sticky;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: calc(100vh - 120px);
  overflow-y: auto;
}

.tiq-head {
  display: flex;
  align-items: center;
  gap: 9px;
}

.tiq-head-title {
  font-family: var(--font-heading);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text2);
}

.tiq-count {
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.tiq-filter {
  width: 100%;
  padding: 6px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
}

.tiq-filter::placeholder {
  color: #7f7f7f;
}

.tiq-filter:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tiq-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.tiq-row {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 6px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.tiq-row:hover {
  background: var(--surface2);
}

.tiq-row--on {
  background: var(--surface2);
  border-color: var(--border-light);
}

.tiq-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tiq-thumb {
  position: relative;
  display: block;
  width: 44px;
  height: 44px;
  overflow: hidden;
  border-radius: 5px;
  background: var(--surface2);
}

/* Fit, never crop: the picker exists so the reader can recognise the file, and a
   covered 44px box hides exactly the part that identifies it. */
.tiq-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.tiq-row-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.tiq-row-name {
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tiq-row-sub {
  display: flex;
  align-items: center;
  gap: 6px;
}

.tiq-hint {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
  text-wrap: pretty;
}

/* ── main ── */
.tiq-picked {
  display: grid;
  grid-template-columns: minmax(0, 200px) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

.tiq-picked-thumb {
  position: relative;
  display: block;
  aspect-ratio: 3 / 2;
  overflow: hidden;
  border-radius: var(--radius);
  background: var(--surface2);
}

.tiq-picked-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.tiq-picked-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.tiq-picked-name {
  font-size: 16px;
  line-height: 1.25;
  letter-spacing: -0.015em;
  color: var(--text);
  overflow-wrap: anywhere;
}

.tiq-picked-meta {
  font-size: 11.5px;
  color: var(--text2);
  overflow-wrap: anywhere;
}

.tiq-picked-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tiq-picked-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
}

.tiq-primary {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 14px;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--accent-contrast);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  transition: background var(--transition), border-color var(--transition);
}

.tiq-primary:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.tiq-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.tiq-ghost {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color var(--transition), background var(--transition), border-color var(--transition);
}

.tiq-ghost:hover:not(:disabled) {
  color: var(--text);
  background: var(--surface2);
  border-color: var(--border-light);
}

.tiq-ghost:disabled {
  opacity: 0.4;
  cursor: default;
}

.tiq-quiet {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 4px;
  border: 0;
  background: none;
  color: var(--text2);
  font-size: 12px;
  text-decoration: none;
  cursor: pointer;
}

.tiq-quiet:hover {
  color: var(--text);
  text-decoration: underline;
}

.tiq-primary:focus-visible,
.tiq-ghost:focus-visible,
.tiq-quiet:focus-visible,
.tiq-tchip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* ── matches ── */
.tiq-outcome {
  margin-top: 18px;
  border-top: 1px solid var(--border);
  padding-top: 14px;
}

.tiq-outcome-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tiq-matches {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
}

.tiq-match {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr);
  gap: 12px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
}

.tiq-match:first-child {
  border-top: 0;
}

.tiq-match--best {
  margin: 0 -20px;
  padding-left: 20px;
  padding-right: 20px;
  background: linear-gradient(90deg, var(--accent-glow), transparent 55%);
}

.tiq-match-thumb {
  width: 56px;
  height: 56px;
  object-fit: contain;
  border-radius: var(--radius-chip);
  background: var(--surface2);
}

.tiq-match-thumb--none {
  display: block;
}

.tiq-match-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.tiq-match-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.tiq-svc {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.tiq-sect {
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text2);
}

.tiq-sim {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.tiq-sim-num {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text2);
}

.tiq-sim-bar {
  width: 64px;
  height: 3px;
  border-radius: 2px;
  background: var(--surface3);
  overflow: hidden;
}

.tiq-sim-bar i {
  display: block;
  height: 100%;
  background: var(--border-light);
}

.tiq-match--best .tiq-sim-bar i {
  background: var(--accent);
}

.tiq-match-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.tiq-mini-chip {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface2);
  color: var(--text2);
  font-size: 10.5px;
}

.tiq-mini-chip--more {
  border: 1px dashed var(--border-light);
  background: transparent;
}

.tiq-match-foot {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tiq-replace-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

/* ── replace dialog ── */
.tiq-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 1000);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: color-mix(in srgb, var(--bg) 72%, transparent);
}

.tiq-modal {
  width: min(520px, 100%);
  padding: 20px;
  border: 1px solid var(--border-light);
  border-radius: var(--radius-panel);
  background: var(--surface);
  box-shadow: var(--shadow, 0 18px 48px rgb(0 0 0 / 45%));
}

.tiq-modal-title {
  font-size: 16px;
  line-height: 1.25;
  color: var(--text);
}

.tiq-modal-copy {
  margin-top: 8px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text2);
  text-wrap: pretty;
}

.tiq-modal-target {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.tiq-replace-steps {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 16px 0 0;
  padding: 0;
  list-style: none;
}

.tiq-replace-step {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  font-size: 12px;
}

.tiq-replace-step--ok {
  border-color: color-mix(in srgb, #7fd08a 35%, transparent);
  background: color-mix(in srgb, #7fd08a 8%, transparent);
}

.tiq-replace-step--bad {
  border-color: color-mix(in srgb, var(--warning) 40%, transparent);
  background: color-mix(in srgb, var(--warning) 8%, transparent);
}

.tiq-replace-step-name {
  font-weight: 600;
  color: var(--text);
}

.tiq-replace-step-state {
  margin-left: auto;
  color: var(--text2);
}

.tiq-replace-step-error {
  flex-basis: 100%;
  color: var(--warning);
  font-variant-numeric: tabular-nums;
}

.tiq-modal-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
}

/* ── confirmation row ── */
.tiq-confirm {
  margin-top: 14px;
  padding: 14px;
  border: 1px solid color-mix(in srgb, #bda7ff 32%, transparent);
  border-radius: var(--radius-card);
  background: color-mix(in srgb, #bda7ff 5%, transparent);
}

.tiq-confirm-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tiq-confirm-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}

.tiq-tchip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 3px 8px;
  border: 1px solid color-mix(in srgb, #bda7ff 32%, transparent);
  border-radius: var(--radius-chip);
  background: color-mix(in srgb, #bda7ff 10%, transparent);
  color: #ddd3ff;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: opacity var(--transition), border-color var(--transition), background var(--transition);
}

[data-theme='light'] .tiq-tchip {
  color: #4a2f96;
}

.tiq-confirm-acts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 12px;
}

/* ── outcomes / states ── */
.tiq-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 40px 26px;
  margin-top: 18px;
  border-top: 1px solid var(--border);
}

.tiq-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-bottom: 18px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text2);
}

.tiq-empty--no .tiq-empty-icon {
  color: #f7b955;
  border-color: color-mix(in srgb, #f7b955 32%, transparent);
  background: color-mix(in srgb, #f7b955 12%, transparent);
}

.tiq-empty--void .tiq-empty-icon {
  color: #83b6ff;
  border-color: color-mix(in srgb, #83b6ff 32%, transparent);
  background: color-mix(in srgb, #83b6ff 14%, transparent);
}

[data-theme='light'] .tiq-empty--no .tiq-empty-icon {
  color: #9a5b00;
}

[data-theme='light'] .tiq-empty--void .tiq-empty-icon {
  color: #2b5cb8;
}

.tiq-empty h4 {
  max-width: 34ch;
  font-size: 16px;
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--text);
}

.tiq-empty p {
  max-width: 52ch;
  margin-top: 10px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text2);
  text-wrap: pretty;
}

.tiq-empty-acts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 20px;
}

.tiq-code {
  margin-top: 14px;
  padding: 4px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--bg);
  color: var(--text2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.tiq-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 34px 24px;
  font-size: 13px;
  color: var(--text2);
  text-align: center;
}

.tiq-state--col {
  flex-direction: column;
  gap: 8px;
  padding: 40px 20px;
}

.tiq-warn,
.tiq-ok {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  font-size: 12px;
}

.tiq-warn {
  color: var(--warning);
}

.tiq-ok {
  color: #7fd08a;
}

[data-theme='light'] .tiq-ok {
  color: #2f7d43;
}

.tiq-spin {
  animation: tiq-spin 1s linear infinite;
}

@keyframes tiq-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1100px) {
  .tiq {
    grid-template-columns: minmax(0, 1fr);
  }

  .tiq-rail {
    position: static;
    max-height: none;
  }
}

@media (max-width: 720px) {
  .tiq-picked {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tiq-row,
  .tiq-primary,
  .tiq-ghost,
  .tiq-tchip {
    transition: none !important;
  }

  .tiq-spin {
    animation-duration: 3s;
  }
}
</style>
