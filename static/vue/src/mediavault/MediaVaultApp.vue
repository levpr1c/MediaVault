<script setup lang="ts">
import { RouterView } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { PhBookOpen, PhCompass, PhImages, PhMagnifyingGlass } from '@phosphor-icons/vue'
import AppHeader from '../shared/AppHeader.vue'

const { t } = useI18n()

/* Навигация MV (C1): четыре кнопки Галерея | Комиксы | Поиск | Новое. Все — обычные <a>,
   не RouterLink: галерея — легаси-страница вне SPA, каталог и поиск живут в
   SPA на /mediavault/, но единый паттерн проще (полная перезагрузка
   на поиск/каталог допустима, скорость не критична).
   Набор пунктов — это СЛОТ #nav, который заполняет ТОЛЬКО этот файл:
   AppHeader общий с content-mgmt и settings, но они свой слот не передают,
   так что четвёртый пункт ни в одну другую сборку не попадает.
   `/mediavault/new` отдаётся серверной оболочкой (routes/pages.py), поэтому
   обычный <a> здесь работает так же, как у трёх соседей. */
interface NavLink {
  href: string
  labelKey: string
  icon: typeof PhImages
}

const navLinks: NavLink[] = [
  { href: '/mediavault/gallery', labelKey: 'mv.nav.gallery', icon: PhImages },
  { href: '/mediavault/comics', labelKey: 'mv.nav.comics', icon: PhBookOpen },
  { href: '/mediavault/search', labelKey: 'mv.nav.search', icon: PhMagnifyingGlass },
  { href: '/mediavault/new', labelKey: 'mv.nav.new', icon: PhCompass },
]
</script>

<template>
  <div class="mv-shell">
    <!-- Общий хедер (C2): бренд+пасхалка и навигация Галерея | Комиксы | Поиск
       через слот #nav; справа стандартные 3 кнопки (язык/тема/home) плюс
       ЧЕТВЁРТАЯ — тумблер SFW. Он в шапке, а не в сайдбаре галереи: шапка есть
       на каждом маршруте (комиксы, поиск — там маска тоже работает), она не
       складывается, и свернуть панель с единственным выключателем режима было
       бы способом запереть себя в маске. -->
    <AppHeader app="mv" sfw>
      <template #nav>
        <a
          v-for="link in navLinks"
          :key="link.href"
          :href="link.href"
          class="mv-nav-link"
          :title="t(link.labelKey)"
          :aria-label="t(link.labelKey)"
        >
          <component :is="link.icon" class="mv-nav-icon" />
          <span class="mv-nav-label">{{ t(link.labelKey) }}</span>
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
  font-family: 'Medeo Sans', sans-serif;
}

.mv-main {
  flex: 1;
  overflow-y: auto;
  position: relative;
  min-width: 0;
}

/* ── Слот #nav: навигация Галерея | Комиксы | Поиск (стили слот-контента
   живут здесь; отступ/группировку даёт .app-nav в AppHeader) ── */
.mv-nav-link {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-radius: var(--radius);
  color: var(--text2);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  transition: background var(--transition), color var(--transition);
}

.mv-nav-link:hover {
  background: var(--surface2);
  color: var(--text);
}

.mv-nav-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* Узкие экраны: только иконки */
@media (max-width: 640px) {
  .mv-nav-label {
    display: none;
  }
}
</style>
