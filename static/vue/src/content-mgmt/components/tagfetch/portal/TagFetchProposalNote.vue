<script setup lang="ts">
/**
 * TagFetchProposalNote — the honest half of mode 03, kept COMPACT on purpose.
 *
 * The approved mockup's mode 03 is a pipeline: a model decides drawing vs photo,
 * a second model proposes tags, a human confirms each one. **None of that exists
 * in this build.** The whole backend vocabulary for auto-tagging is "ask Rule34
 * and Danbooru by MD5" (`services/tagfetch_scan.py`); there is no inference
 * endpoint, no proposal table and no classifier run to read, so nothing in the
 * UI can be wired to it. `services/content_classifier.py` classifies CONTENT for
 * the gallery feed from site + tags, and `services/sfw_classify.py` is a
 * tag-heuristic pass — neither proposes tags for a file.
 *
 * So this block states it plainly and leaves the action visibly disabled instead
 * of shipping a button that flashes a spinner and invents a result. The detail
 * behind the sentence lives in a `<details>`: the first version printed all of it
 * and pushed the actual queue below the fold, which made the explanation louder
 * than the work it explains.
 */
import { useI18n } from 'vue-i18n'
import { PhCircleNotch, PhMagicWand } from '@phosphor-icons/vue'
import TagfetchStatePill from './TagfetchStatePill.vue'

const { t } = useI18n()
</script>

<template>
  <section class="tpn">
    <span class="tpn-icon"><PhMagicWand :size="15" /></span>
    <div class="tpn-main">
      <div class="tpn-head">
        <h2 class="tpn-title">{{ t('cm.tagfetch.portal.proposal.title') }}</h2>
        <TagfetchStatePill state="proposed" :label="t('cm.tagfetch.portal.proposal.state')" />
        <button type="button" class="tpn-btn" disabled :title="t('cm.tagfetch.portal.proposal.disabledHint')">
          <PhCircleNotch :size="13" />
          {{ t('cm.tagfetch.portal.proposal.action') }}
        </button>
      </div>

      <p class="tpn-body">{{ t('cm.tagfetch.portal.proposal.body') }}</p>

      <details class="tpn-more">
        <summary>{{ t('cm.tagfetch.portal.proposal.more') }}</summary>
        <ul class="tpn-points">
          <li>{{ t('cm.tagfetch.portal.proposal.pointSites') }}</li>
          <li>{{ t('cm.tagfetch.portal.proposal.pointModel') }}</li>
          <li>{{ t('cm.tagfetch.portal.proposal.pointStorage') }}</li>
        </ul>
        <p class="tpn-hint">{{ t('cm.tagfetch.portal.proposal.disabledHint') }}</p>
      </details>
    </div>
  </section>
</template>

<style scoped>
.tpn {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-top: 18px;
  padding: 12px 16px;
  border: 1px dashed color-mix(in srgb, #bda7ff 32%, transparent);
  border-radius: var(--radius-panel);
  background: color-mix(in srgb, #bda7ff 4%, transparent);
}

.tpn-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: var(--radius-chip);
  background: color-mix(in srgb, #bda7ff 12%, transparent);
  color: #bda7ff;
}

[data-theme='light'] .tpn-icon {
  color: #5b3fa8;
}

.tpn-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.tpn-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tpn-title {
  font-family: var(--font-heading);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text2);
}

.tpn-body {
  max-width: 108ch;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text);
  text-wrap: pretty;
}

.tpn-more summary {
  width: fit-content;
  font-size: 11.5px;
  color: var(--text2);
  cursor: pointer;
}

.tpn-more summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.tpn-points {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}

.tpn-points li {
  position: relative;
  padding-left: 16px;
  max-width: 108ch;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text2);
}

.tpn-points li::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 6px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--border-light);
}

.tpn-hint {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text2);
}

.tpn-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 5px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-chip);
  background: var(--surface2);
  color: var(--text2);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: not-allowed;
  opacity: 0.55;
}
</style>
