<script setup lang="ts">
/**
 * TagFetchQueueMode — «Автотеги»: the files that still have no tags.
 *
 * The list is the set: `GET /api/tagfetch/untagged` without comics pages, with
 * the two honest states and per-row retry. Mounted rather than re-implemented —
 * `UntaggedSection` keeps its rows, counts and paging, with `show-job="false"`
 * because the dock is the one place a running job is drawn.
 *
 * LOCAL MODEL: NOT WIRED. `tasks/model_tagger` exists, but only as an admin
 * pipeline stage with no path scope, it writes `file_model_tags` and nothing
 * reads that table, so a tag it suggests can never reach a file or this screen.
 * Offering a «протегировать моделью» button here would be a button that lies;
 * the one line above the list names the gap instead. See the report on the API
 * this mode would need.
 */
import { useI18n } from 'vue-i18n'
import UntaggedSection from '../UntaggedSection.vue'

const { t } = useI18n()
</script>

<template>
  <div class="tqm">
    <p class="tqm-note">{{ t('cm.tagfetch.portal.auto.modelMissing') }}</p>
    <UntaggedSection :show-job="false" class="tqm-queue" />
  </div>
</template>

<style scoped>
.tqm {
  margin-top: 18px;
}

.tqm-note {
  margin: 0 0 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text2);
}

.tqm-queue {
  margin-top: 0;
}
</style>
