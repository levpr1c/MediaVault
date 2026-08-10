<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { PhGauge, PhImages, PhMagnifyingGlass, PhSlidersHorizontal } from '@phosphor-icons/vue'
import AppHeader from '../shared/AppHeader.vue'

const { t } = useI18n()

/* Переключатель приложений: ссылки на два других подаппа (полные страницы,
   разные SPA-корни — обычные <a>, не RouterLink). */
interface AppLink {
  href: string
  labelKey: string
  icon: typeof PhGauge
}

const appLinks: AppLink[] = [
  { href: '/admin', labelKey: 'mv.nav.admin', icon: PhGauge },
  { href: '/content-mgmt/', labelKey: 'mv.nav.contentMgmt', icon: PhSlidersHorizontal },
]
</script>

<template>
  <div class="mv-shell">
    <!-- Общий хедер (C2): бренд+пасхалка, навигация и «Галерея» — через слоты,
       справа стандартные 3 кнопки (язык/тема/home). -->
    <AppHeader app="mv">
      <template #nav>
        <a
          v-for="link in appLinks"
          :key="link.href"
          :href="link.href"
          class="mv-switcher-link"
          :title="t(link.labelKey)"
        >
          <component :is="link.icon" class="mv-switcher-icon" />
          <span class="mv-switcher-label">{{ t(link.labelKey) }}</span>
        </a>
      </template>
      <template #actions>
        <RouterLink
          class="mv-gallery-link"
          to="/search"
          :title="t('mv.nav.search')"
          :aria-label="t('mv.nav.search')"
        >
          <PhMagnifyingGlass class="mv-gallery-icon" />
          <span class="mv-gallery-label">{{ t('mv.nav.search') }}</span>
        </RouterLink>
        <a
          class="mv-gallery-link"
          href="/mediavault/gallery"
          :title="t('mv.nav.gallery')"
          :aria-label="t('mv.nav.gallery')"
        >
          <PhImages class="mv-gallery-icon" />
          <span class="mv-gallery-label">{{ t('mv.nav.gallery') }}</span>
        </a>
      </template>
    </AppHeader>

    <main class="mv-main">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
/* Read-only приложение: только хедер-бар, без сайдбара. Токены — из style.css. */
.mv-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: 'IBM Plex Sans', sans-serif;
}

.mv-main {
  flex: 1;
  overflow-y: auto;
  position: relative;
  min-width: 0;
}

/* ── Слот #nav: переключатель подаппов (стили слот-контента живут здесь) ── */
.mv-switcher {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 16px;
}

.mv-switcher-link {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-radius: var(--radius);
  color: var(--text2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: all 0.15s ease;
}

.mv-switcher-link:hover {
  background: var(--surface2);
  color: var(--text);
}

.mv-switcher-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* ── Слот #actions: «Поиск» (SPA, RouterLink) + «Галерея» (легаси /mediavault/gallery) ── */
.mv-gallery-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface2);
  color: var(--text2);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  transition: background var(--transition), color var(--transition), border-color var(--transition);
}

.mv-gallery-link:hover {
  background: var(--surface3);
  color: var(--text);
  text-decoration: none;
}

.mv-gallery-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

/* Узкие экраны: только иконки */
@media (max-width: 640px) {
  .mv-switcher-label,
  .mv-gallery-label {
    display: none;
  }
}
</style>
