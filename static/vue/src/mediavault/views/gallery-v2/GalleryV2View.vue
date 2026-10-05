<template>
  <main ref="viewRoot" data-testid="gv2-root" class="gv2">
    <!-- test API: #toolbar/#grid/#sidebar overrides (defaults keep the route slot-free). -->
    <div class="gv2-toolbar is-docked" data-testid="gv2-toolbar-slot">
      <slot name="toolbar">
        <V2Toolbar
          :density="density" :sidebar-hidden="sidebarHidden"
          :tags-visible="showTags" :sizing="wallSizing"
          @update:density="setDensity" @show-sidebar="showSidebar"
          @update:tags-visible="onTagsVisible" @update:sizing="setWallSizing"
        />
      </slot>
    </div>
    <div class="gv2-layout is-dock-sidebar" :class="{ 'is-no-sidebar': sidebarHidden }">
      <aside class="gv2-sidebar is-docked" :class="sidebarHidden ? 'is-hidden' : ''"
        data-testid="gv2-sidebar-slot">
        <slot name="sidebar"><V2Sidebar @hide-sidebar="hideSidebar" /></slot>
      </aside>
      <div class="gv2-main">
        <div data-testid="gv2-grid-slot">
          <slot name="grid">
            <V2GalleryStage
              :items="gallery.items" :density="density" :layout="gallery.layout"
              :loading="gallery.loading" :error="gallery.error" :sizing="wallSizing"
              :tags-on-hover="tagsOnHover" @open="onOpen" @retry="onRetry"
            />
          </slot>
          <div v-if="!gallery.loading && !gallery.error && gallery.items.length === 0"
            class="gv2-empty" role="status" data-testid="gv2-empty">
            <PhImageBroken :size="20" class="gv2-empty-icon" aria-hidden="true" />
            <span class="gv2-empty-body"><span class="gv2-empty-text">{{ t('mv.galleryV2.gridEmpty') }}</span>
              <span class="gv2-empty-sub">{{ t('mv.gallery.gridEmptySub') }}</span></span>
            <a class="gv2-empty-cta" data-testid="gv2-empty-cta" :href="V2_TAGFETCH_PATH">
              {{ t('mv.galleryV2.gridEmptyCta') }}
            </a>
          </div>
        </div>
        <!-- W4-2 (D-PAGER): the ONE pager — paged modes only, below the grid.
          All mode hides it (sentinel + pager together are forbidden) and
          shows the explicit Load-more button instead. -->
        <V2Pagination
          v-if="!isAllMode" :page="gallery.page" :per-page="gallery.perPage"
          :total="gallery.total" @update:page="onPagerPage"
        />
        <div v-if="isAllMode && gallery.total > 200" class="gv2-load-more-wrap">
          <button type="button" class="gv2-load-more" data-testid="gv2-load-more"
            :disabled="loadingMore" @click="onLoadMore">
            {{ loadingMore ? t('mv.gallery.gridLoading') : t('mv.galleryV2.loadMore') }}
          </button>
        </div>
        <div class="gv2-statusbar" data-testid="gv2-statusbar" role="status">{{ statusText }}</div>
      </div>
    </div>
    <V2CmdPalette :open="paletteOpen" @update:open="paletteOpen = $event" @density-change="setDensity" />
  </main>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhImageBroken } from '@phosphor-icons/vue'
import { hasPerm } from '@/shared/perms'
import { useGallery } from '../../stores/useGallery'
import type { GalleryItem } from '../../stores/useGallery'
import { useV2Gallery } from './useV2Gallery'
import { useV2Chrome } from './useV2Chrome'
import { useV2Paging } from './useV2Paging'
import { useV2Status } from './useV2Status'
import {
  setShowGalleryTags,
  useGalleryTags,
  useTagsOnHover,
} from '../../composables/useGalleryTags'
import { bootGalleryView } from './useV2Lifecycle'
import { createTileFocusSync, focusWallRoving, isTypingTarget, itemByPath, tileFrom, tilesIn,
  wallRovingPath } from './v2Focus'
import { openGalleryLightbox } from '../../components/gallery/useLightboxBridge'
import { readShellAuth } from '../../utils/shellAuth'
import V2GalleryStage from './V2GalleryStage.vue'
import V2Toolbar from './V2Toolbar.vue'
import V2Sidebar from './V2Sidebar.vue'
import V2CmdPalette from './V2CmdPalette.vue'
import V2Pagination from './V2Pagination.vue'

/* GalleryV2View — оболочка: хром, сцена сетки, пагинация, статус, клавиатура.
 * Сетку рисует V2GalleryStage, и по умолчанию это стена ВЫРОВНЕННЫХ РЯДОВ
 * (V2JustifiedWall + V3Tile), а не колоночная раскладка: четыре поколения
 * подряд были column-dealing (`i % cols` по flex-колонкам: legacy
 * gallery.js:337-355, FlowGrid.vue:160-215, V2MasonryGrid.vue:95-109), а
 * пользователь объявил row-major священным (2026-09-19, «Не колонками») —
 * визуальный порядок обязан совпасть с DOM, иначе ломается и Tab, и j/k.
 * Всё, что не про оболочку, вынесено в композаблы рядом; здесь остаётся то,
 * чем владеет вид: корневой узел, окно-клавиатура, мост лайтбокса и запись
 * режима тегов (ключ show_gallery_tags — его выбирает тулбар, а не настройки).
 * Правила оболочки — в gv2Shell.css (<style scoped src> в конце файла). */

const { t } = useI18n()
const gallery = useGallery()
const { density, setDensity, wallSizing, setWallSizing } = useV2Gallery()
const { sidebarHidden, hideSidebar, showSidebar } = useV2Chrome()
const { isAllMode, loadingMore, resolvePerPage, onPagerPage, appendPage, loadMore, onLoadMore } =
  useV2Paging(gallery)
const { statusText } = useV2Status(gallery, density, isAllMode, wallSizing)
/* Режим тегов выбирается В ТУЛБАРЕ (группа TAGS), а хранится тем же ключом
 * show_gallery_tags, что и раньше: true = чипы на плитке видны всегда,
 * false = только по наведению. Переключателя в настройках больше нет —
 * пишет ключ сам вид, одним POST /api/settings. */
const showTags = useGalleryTags()
const tagsOnHover = useTagsOnHover()
/** Запись режима из тулбара: оптимистично, с откатом при отказе бэкенда. */
function onTagsVisible(next: boolean): void {
  void setShowGalleryTags(next)
}
/* Cross-app CTA target (content-mgmt is a separate SPA build, so a plain
 * anchor with a path constant — never an in-SPA router-link). */
const V2_TAGFETCH_PATH = '/content-mgmt/tagfetch'
/* W3-1 read-only palette: Ctrl+K toggles, search entry focused on open. The
 * toggle carries no typing guard (Ctrl+K must fire from inputs); grid keys
 * below stand down while the palette is open. */
const paletteOpen = ref(false)

function onPaletteKey(e: KeyboardEvent): void {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault()
    paletteOpen.value = !paletteOpen.value
  }
}

const viewRoot = ref<HTMLElement | null>(null)
/* TILE — контейнер с data-path, по которому резолвится предмет; `.gv2-card` и
 * `.gv2-bento-card` остаются не из ностальгии (#grid-слот можно переопределить).
 * Стеной владеет СВОЙ roving-фокус (tabindex=0 несёт .gv3-hit), поэтому вид
 * пишет tabindex только в плитки, чей фокус ведёт сам. */
const TILE_SELECTOR = '.gv3-cell, .gv2-card, .gv2-bento-card'
const focusables = (): HTMLElement[] =>
  tilesIn(viewRoot.value, TILE_SELECTOR).filter((el) => !el.closest('[data-wall="justified"]'))

/** Lb-open guard: grid keys must not double-handle LightboxShell hotkeys. */
function isLbOpen(): boolean {
  return !!(window as unknown as { __lbState?: { isOpen?: boolean } }).__lbState?.isOpen
}

const focusIdx = ref<number>(-1)

/** Apply roving tabindex + move DOM focus to focusIdx tile. */
function applyFocus(scroll = true): void {
  const list = focusables()
  if (list.length === 0) return
  focusIdx.value = Math.max(0, Math.min(focusIdx.value, list.length - 1))
  list.forEach((el, i) => el.setAttribute('tabindex', i === focusIdx.value ? '0' : '-1'))
  const target = list[focusIdx.value]
  target.focus({ preventScroll: true })
  if (!scroll) return
  try {
    target.scrollIntoView({ block: 'nearest', behavior: 'auto' })
  } catch {
    // scrollIntoView must never break keyboard nav.
  }
}

const syncFocusIdx = createTileFocusSync(focusIdx, viewRoot, focusables)
const onViewFocusIn = (e: FocusEvent): void => syncFocusIdx(tileFrom(e.target, TILE_SELECTOR))
const onViewClick = (e: MouseEvent): void => syncFocusIdx(tileFrom(e.target, TILE_SELECTOR))
/* Обе опоры всегда по СОБСТВЕННОМУ data-path предмета (индекс соседа запрещён):
 * первая — живой DOM-фокус (у стены он её), вторая — roving-индекс вида. */
const itemAt = (target: EventTarget | null): GalleryItem | null =>
  itemByPath(gallery.items, tileFrom(target, TILE_SELECTOR)?.getAttribute('data-path') ?? null)
const domFocusedItem = (): GalleryItem | null => itemAt(document.activeElement)
const focusedItem = (): GalleryItem | null => itemAt(focusables()[focusIdx.value] ?? null)

function onGridKeydown(e: KeyboardEvent): void {
  /* Palette open: Esc/Enter/arrows belong to it; grid stands down so a palette
   * Enter can never double-fire a lightbox open. */
  if (paletteOpen.value) return
  if (isTypingTarget(e) || isLbOpen()) return
  /* Фокус внутри стены: вертикальный шаг уже обработал её keydown, а событие
   * всплывает — ранний выход защищает от двойного сдвига. */
  if (tileFrom(e.target, '[data-wall="justified"]') !== null && e.key !== 'Enter') return
  switch (e.key) {
    case 'j':
    case 'k': {
      // Lowercase j/k only; ignore with modifiers.
      if (e.ctrlKey || e.metaKey || e.altKey) return
      e.preventDefault()
      const n = focusables().length
      /* Сцена отдала roving стене — вводим фокус в неё, иначе глобальный j/k
       * вне грида был бы мёртв (внутри грида навигацией занимается стена). */
      if (n === 0) {
        focusWallRoving(viewRoot.value)
        return
      }
      /* D-NOWRAP: ends are sticky, no cycling (v1 wraps end to end; the
       * divergence is intentional). A sticky end moves no focus, scrolls
       * nothing. */
      const step = e.key === 'j' ? 1 : -1
      const next = focusIdx.value < 0 ? (step > 0 ? 0 : n - 1)
        : Math.min(n - 1, Math.max(0, focusIdx.value + step))
      if (next === focusIdx.value) break
      focusIdx.value = next
      applyFocus()
      break
    }
    case 'Enter': {
      /* W1-5 (B-07): DOM-фокус важнее roving-индекса (у стены он её). */
      const item = domFocusedItem() ?? focusedItem()
        ?? itemByPath(gallery.items, wallRovingPath(viewRoot.value))
      if (!item) return
      e.preventDefault()
      onOpen(item)
      break
    }
  }
}

/* Keep focusIdx valid when the rendered list changes (new page / filter).
 * W3-2 audit: a shrink past the index orphans the roving 0 on a removed card
 * and leaves every survivor at -1 (tab cannot enter the grid), so the tabindex
 * is re-applied to the patched DOM — post-flush, no focus move, no scroll. */
watch(() => gallery.items.length, (n) => {
  if (n === 0) {
    focusIdx.value = -1
    return
  }
  if (focusIdx.value < n) return
  focusIdx.value = n - 1
  const list = focusables()
  list.forEach((el, i) => el.setAttribute('tabindex', i === focusIdx.value ? '0' : '-1'))
}, { flush: 'post' })

function onOpen(item: GalleryItem): void {
  const shell = readShellAuth()
  openGalleryLightbox(gallery.items, item, {
    // D1 front-gate: onSaveTags only with the tag perm (backend still gates).
    canTag: hasPerm(shell.role, shell.permissions, 'tag'),
    onSearchByTag: (tag: string) => {
      gallery.setQuery(tag)
      void gallery.fetchPage()
    },
  })
}

/* W2-4 Retry (v1 FlowGrid.vue:101-104 idiom): re-requests the SAME page —
 * fetchPage reads the live page/per_page, здесь нет setPage, поэтому бампа
 * не бывает by construction. */
function onRetry(): void {
  void gallery.fetchPage()
}

bootGalleryView({
  gallery, root: viewRoot, isAllMode, resolvePerPage,
  onGridKeydown, onPaletteKey, onFocusIn: onViewFocusIn, onClick: onViewClick,
})

defineExpose({ onOpen, focusIdx, appendPage, loadMore })
</script>

<style scoped src="./gv2Shell.css"></style>
