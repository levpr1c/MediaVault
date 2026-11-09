<script setup lang="ts">
/**
 * TagFetchQueueMode — 03 «Проставить теги автоматически».
 *
 * THE QUEUE IS THE REAL HALF OF THIS MODE, and it already existed: the same
 * `GET /api/tagfetch/untagged` list with its two honest states, the shared comics
 * scope, the folder filter, the paged rows and the retry dispatch. It is mounted
 * here rather than re-implemented — `UntaggedSection` keeps its retry bodies,
 * counts and pagination exactly as they were, with one change: `show-job="false"`,
 * because the dock is now the single place a running job is drawn.
 *
 * THE PROPOSAL HALF DOES NOT EXIST, so it is not faked. See
 * `TagFetchProposalNote` for the evidence. What the mode presents is therefore:
 * «these N files have nothing, here is why, ask the sites again» — and a plainly
 * disabled «предложить теги» next to the reason it is disabled.
 */
import { useI18n } from 'vue-i18n'
import UntaggedSection from '../UntaggedSection.vue'
import TagFetchProposalNote from './TagFetchProposalNote.vue'

const { t } = useI18n()
</script>

<template>
  <div class="tqm">
    <TagFetchProposalNote />
    <p class="tqm-order">{{ t('cm.tagfetch.portal.queue.orderNote') }}</p>
    <UntaggedSection :show-job="false" class="tqm-queue" />
  </div>
</template>

<style scoped>
.tqm {
  margin-top: 20px;
}

.tqm-order {
  margin-top: 14px;
  max-width: 92ch;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text2);
}

.tqm-queue {
  margin-top: 10px;
}
</style>
