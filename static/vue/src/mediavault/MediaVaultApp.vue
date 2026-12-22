<script setup lang="ts">
import { computed, onBeforeUnmount, watchEffect } from 'vue'
import { RouterView } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { PhBookOpen, PhCompass, PhImages, PhMagnifyingGlass } from '@phosphor-icons/vue'
import AppHeader from '../shared/AppHeader.vue'
import { sfwEnabled } from '../shared/sfw'

const { t } = useI18n()

/* ── SFW mode, as an ATTRIBUTE ON <html> ──────────────────────────────────────
   The toggle itself lives in the shared header (`AppHeader app="mv" sfw`), but
   the ATTRIBUTE the stylesheet keys on has to be written from somewhere, and the
   shell is that one place — the same contract `content-mgmt/ContentMgmtApp.vue`
   already implements, so the two SPAs spell the mode the same way.

   `<html>` rather than `.mv-shell`: the surfaces this build masks live on three
   different routes (новое / поиск / каталог комиксов) and none of them shares a
   wrapper with the shell that a rule could hang off, while `data-theme` already
   lives on `<html>` — the mode joins that vocabulary instead of inventing a
   second one.

   Written from one place, removed on unmount, read only by the stylesheet. No
   request, no settings key: `sfwEnabled` is `shared/sfw`'s ref, persisted as one
   `localStorage` byte by that module.

   The gallery's own mask does NOT depend on this attribute — it rides
   `data-sfw-mask` on each tile, and nothing under `views/gallery/` changes
   meaning here. (The panel had a `data-sfw` mirror of its own until 2026-11-06;
   it went with the chip mask the owner removed — «хештеги можно показывать в
   gallery» — so there is no longer a second reader of this flag in that folder.) */
const sfwOn = computed<boolean>(() => sfwEnabled.value)

watchEffect(() => {
  document.documentElement.dataset.sfw = sfwOn.value ? 'true' : 'false'
})

onBeforeUnmount(() => {
  // The shell owns the mode's stylesheet hook; leave no attribute behind.
  delete document.documentElement.dataset.sfw
})

/* Навигация MV (C1): четыре кнопки Галерея | Комиксы | Поиск | Новое. Все — обычные <a>,
   не RouterLink: галерея живёт под своей серверной оболочкой `/mediavault/gallery`
   (Vue-галерея — единственная в навигации с 2026-11-08; легаси-страница осталась на
   `/mediavault/gallery-legacy` и ниоткуда не связана), каталог и поиск живут в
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
          class="mv-nav-link hdr-plate"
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

/*
 * ── THE PHONE SCROLLS THE DOCUMENT, NOT A BOX (2026-12-08) ──────────────────
 * Owner: «я скроллю просто страницу галерею, и у меня как бы не убирается нижняя
 * панель [браузера]… надо, чтобы когда страница закончилась, убиралась панель».
 *
 * A retractable browser toolbar (Chrome Android, Safari iOS) collapses on the
 * DOCUMENT's own scroll and on nothing else. This shell is `height: 100vh` with
 * `.mv-main { overflow-y: auto }` — the page itself never scrolls, so the toolbar
 * stayed pinned for the whole session no matter how far the wall went. Below the
 * phone breakpoint the shell therefore stops being a viewport-sized box and lets
 * the document grow: `.mv-main` stops clipping, `.mv-shell` takes its content's
 * height and never less than the visual viewport (`dvh`, `svh` fallback), and the
 * browser gets the scroll it watches.
 *
 * The consumers of "which box scrolls" already follow this — `scroll-container.ts`
 * returns the element scroller OR the document, and the chrome autohide, the
 * pager's scroll-to-top, the wall's warm gate and the comics catalog all read it
 * through `scrollSourceOf`. Desktop is untouched: above 599.98px `.mv-main` is
 * still the one scroller.
 */
@media (max-width: 599.98px) {
  .mv-shell {
    height: auto;
    min-height: 100svh;
    min-height: 100dvh;
  }

  .mv-main {
    flex: 0 0 auto;
    overflow-y: visible;
  }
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
