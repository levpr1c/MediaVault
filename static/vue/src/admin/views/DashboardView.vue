<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
</script>

<template>
  <section class="admin-view">
    <h1 class="admin-view-title">{{ t('admin.title.dashboard') }}</h1>
    <p class="admin-view-note">Placeholder — T8</p>
  </section>
</template>

<style scoped>
.admin-view {
  padding: 28px 32px;
  color: #e0e0e0;
  font-family: 'IBM Plex Sans', sans-serif;
}

.admin-view-title {
  margin: 0 0 8px;
  font-size: 22px;
  font-weight: 700;
}

.admin-view-note {
  margin: 0;
  font-size: 13px;
  color: #999;
  font-style: italic;
}
</style>
