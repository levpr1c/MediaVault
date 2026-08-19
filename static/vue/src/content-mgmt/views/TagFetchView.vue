<script setup lang="ts">
// Порт легаси tagfetch-страниц (F5). Полноценный порт auto/manual в Vue —
// отдельный блок плана; здесь — секция-заглушка со ссылками на легаси
// страницы /content-mgmt/tags-auto и /content-mgmt/tags-manual
// (backend-рендер, pages.py:327/338, см. AGENTS.md «WHERE TO LOOK»).
import { useI18n } from 'vue-i18n'
import { motion } from 'motion-v'
import { PhLightning, PhHand } from '@phosphor-icons/vue'

const { t } = useI18n()
</script>

<template>
  <motion.div
    class="cm-main cm-tagfetch"
    :initial="{ opacity: 0, y: 8 }"
    :animate="{ opacity: 1, y: 0 }"
    :transition="{ duration: 0.25 }"
    :reduced-motion="'user'"
  >
    <div class="cm-page-header">
      <h1 class="cm-page-title">{{ t('cm.tagfetch.title', 'Tag Fetch') }}</h1>
    </div>

    <p class="cm-tagfetch-hint">
      {{ t('cm.tagfetch.hint', 'Поиск тегов по MD5-хешу на Rule34 и Danbooru. Выберите режим:') }}
    </p>

    <div class="cm-tagfetch-cards">
      <!-- Ручной режим: один файл → поиск тегов по MD5 -->
      <router-link to="/tagfetch/manual" class="cm-tagfetch-card">
        <div class="cm-tagfetch-icon"><PhHand :size="36" weight="duotone" /></div>
        <div class="cm-tagfetch-title">{{ t('cm.tagfetch.manual', 'Ручной') }}</div>
        <div class="cm-tagfetch-desc">
          {{ t('cm.tagfetch.manualDesc', 'Выберите один файл — получите теги с источников') }}
        </div>
      </router-link>

      <!-- Авторежим: пакетная обработка с SSE-прогрессом -->
      <router-link to="/tagfetch/auto" class="cm-tagfetch-card">
        <div class="cm-tagfetch-icon"><PhLightning :size="36" weight="duotone" /></div>
        <div class="cm-tagfetch-title">{{ t('cm.tagfetch.auto', 'Авто') }}</div>
        <div class="cm-tagfetch-desc">
          {{ t('cm.tagfetch.autoDesc', 'Пакетный поиск тегов с прогрессом') }}
        </div>
      </router-link>
    </div>
  </motion.div>
</template>

<style scoped>
.cm-tagfetch {
  gap: 12px;
}

.cm-tagfetch-hint {
  font-size: 13px;
  color: var(--text2);
  margin-bottom: 12px;
}

.cm-tagfetch-cards {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.cm-tagfetch-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  width: 240px;
  padding: 20px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--surface);
  text-decoration: none;
  color: var(--text);
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}

.cm-tagfetch-card:hover {
  border-color: var(--accent);
  box-shadow: 0 4px 16px var(--shadow);
  transform: translateY(-2px);
}

.cm-tagfetch-icon {
  color: var(--accent);
  display: flex;
  transition: transform 0.45s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.cm-tagfetch-card:hover .cm-tagfetch-icon {
  transform: scale(1.1);
}

.cm-tagfetch-title {
  font-size: 16px;
  font-weight: 700;
}

.cm-tagfetch-desc {
  font-size: 12px;
  color: var(--text2);
  line-height: 1.5;
}
</style>
