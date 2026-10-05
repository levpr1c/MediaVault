<template>
  <div class="gv3-stage" data-testid="gv3-stage">
    <div v-if="error" class="gv2-error" role="alert" data-testid="gv2-error">
      <span class="gv2-error-dot" aria-hidden="true" />
      <span class="gv2-error-text">{{ error }}</span>
      <button class="gv2-retry" type="button" data-testid="gv2-retry" @click="emit('retry')">
        {{ t('mv.gallery.gridRetry') }}
      </button>
    </div>
    <div
      v-else-if="loading && items.length === 0"
      class="gv3-skeletons"
      role="status"
      :aria-label="t('mv.gallery.gridLoading')"
    >
      <div
        v-for="n in SKELETONS"
        :key="n"
        class="gv3-skeleton"
        :style="{ height: `${rowH}px` }"
        data-testid="gv2-skeleton"
      />
    </div>
    <V2BentoGrid
      v-else-if="layout === 'bento'"
      :items="items"
      :density="density"
      :loading="loading"
      :error="error"
      @open="emit('open', $event)"
      @retry="emit('retry')"
    />
    <V2JustifiedWall
      v-else
      :items="items"
      :density="density"
      :sizing="sizing"
      :loading="loading"
      :error="error"
    >
      <template #default="{ tile }">
        <V3Tile
          v-if="byPath(tile.path)"
          :item="byPath(tile.path)!"
          :tags-on-hover="tagsOnHover"
          @open="emit('open', $event)"
        />
      </template>
    </V2JustifiedWall>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { GalleryItem, GalleryLayout } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { WallSizing } from './v2WallSizing'
import { targetHeightFor } from '../../components/gallery/density'
import V2JustifiedWall from './V2JustifiedWall.vue'
import V2BentoGrid from './V2BentoGrid.vue'
import V3Tile from './V3Tile.vue'

/* Сцена галереи: баннер ошибки → скелетоны → сетка.
 *
 * ВЫРОВНЕННЫЕ РЯДЫ — основной вариант (row-major). Колонки в этом файле нет:
 * пользователь объявил row-major священным (2026-09-19, «Не колонками»), и
 * четыре поколения подряд были column-dealing (legacy gallery.js:337-355,
 * FlowGrid.vue:160-215, V2MasonryGrid.vue:95-109). Bento остаётся вторым
 * вариантом `?layout=bento` — он и дальше колоночный по своей природе, но
 * выбирается явно и не является видом по умолчанию.
 *
 * Скелетоны повторяют высоту РЯДА, а не колонки: плотность S/M/L — это
 * высота ряда (rows/constants.ts DENSITY_TARGET_H), и заглушка должна
 * предсказывать будущую геометрию, иначе первый кадр после загрузки
 * дёргает всю стену. Ширины скелетонов не моделируются вовсе — их рисует
 * браузер, а измеряет стену её ResizeObserver. */

const props = withDefaults(
  defineProps<{
    items: GalleryItem[]
    density: Density
    loading?: boolean
    error?: string | null
    layout?: GalleryLayout
    /** Модель размера стены: 'fixed' = одинаковая клетка, 'rows' = ряды. */
    sizing?: WallSizing
    /** true = чипы и имя только по наведению (ключ show_gallery_tags). */
    tagsOnHover?: boolean
  }>(),
  {
    loading: false,
    error: null,
    layout: 'masonry',
    sizing: 'fixed',
    tagsOnHover: false,
  },
)

const emit = defineEmits<{
  open: [item: GalleryItem]
  /** Retry перезапрашивает ту же страницу — вид зовёт fetchPage без setPage. */
  retry: []
}>()

const { t } = useI18n()

const SKELETONS = 6
const rowH = computed<number>(() => targetHeightFor(props.density))

/* Плитку стены рисуем по ПУТИ, а не по индексу соседа: единственный
 * устойчивый ключ в DOM — data-path, и по нему же резолвится всё остальное в
 * галерее. Карта строится один раз на набор записей, поэтому цена O(1). */
const byPathMap = computed<Map<string, GalleryItem>>(
  () => new Map(props.items.map((it) => [it.path, it])),
)

function byPath(path: string): GalleryItem | undefined {
  return byPathMap.value.get(path)
}
</script>

<style scoped>
.gv3-stage {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.gv3-skeletons {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.gv3-skeleton {
  flex: 1 1 0;
  min-width: 0;
  border-radius: var(--gv2-card-radius, 10px);
  background: var(--v2c-surface-container-high);
  animation: gv3-skeleton-pulse 1.4s ease-in-out infinite;
}
@keyframes gv3-skeleton-pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}
/* Ошибка: амбровый баннер (идиома v1 FlowGrid) — точка + текст + Retry,
 * статичная, без пульса: движение принадлежит скелетонам. Рецепт скопирован
 * из V2MasonryGrid/V2BentoGrid, которые остаются замороженными (на них
 * запинены 4 сьюта); здесь он нужен, потому что сетку теперь рисует сцена. */
.gv2-error {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 16px;
  border-radius: 16px;
  font-size: 13px;
  font-weight: 500;
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: var(--v2c-on-surface-variant, #9395a6);
}
.gv2-error-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #fbbf24;
  box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.22);
}
.gv2-error-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gv2-retry {
  flex: none;
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.gv2-retry:hover {
  background: rgba(245, 158, 11, 0.2);
}
.gv2-retry:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .gv3-skeleton {
    animation: none;
    opacity: 1;
  }
}
</style>