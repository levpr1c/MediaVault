<template>
  <div
    ref="wallRef"
    class="gv3-wall"
    role="grid"
    data-wall="justified"
    :data-density="density"
    :data-sizing="sizing"
    :data-state="state"
    :aria-busy="loading || undefined"
    :aria-rowcount="rows.length"
    :data-rows="rows.length"
    :data-clamped="pack.clamped"
    :data-dropped="pack.dropped"
    :style="wallStyle"
  >
    <V2JustifiedRow
      v-for="row in rows"
      :key="row.index"
      :cells="row.cells"
      :index="row.index"
      :row-h="row.rowH"
      @activate="onActivate"
      @navigate="onNavigate"
    >
      <template #default="{ tile, item }">
        <slot :tile="tile" :item="item" />
      </template>
    </V2JustifiedRow>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useSlots } from 'vue'
import type { CSSProperties } from 'vue'
import V2JustifiedRow from './V2JustifiedRow.vue'
import type { JustifiedCell, JustifiedRowView } from './V2JustifiedRow.vue'
import { GAP, packRows } from './rows/packRows'
import { planGrid } from './rows/packGrid'
import { targetHeightFor } from './rows/constants'
import { isSliver } from './rows/aspect'
import type { PackItem } from './rows/types'
import type { Density } from '../../components/gallery/density'

/* V2JustifiedWall — стена РЯДОВ одинаковой высоты (не колонок).
 *
 * ГЛАВНОЕ ИНВАРИАНТЫ, ради которых файл существует:
 *
 *  1. DOM-ПОРЯДOOK == ПОРЯДОК ВХОДА. Никогда не сортируем, не раскладываем по
 *     колонкам и не пересобираем по позиции: пользователь объявил row-major
 *     священным (2026-09-19), иначе ломается и Tab, и j/k. Репак меняет ТОЛЬКО
 *     размеры; последовательность остаётся тем же массивом в том же порядке.
 *  2. ШИРИНЫ ПРИХОДЯТ ИЗ ПАКЕРА. Стиль клетки и ряда ставится инлайном в px из
 *     PlacedTile; CSS не пересчитывает геометрию (никаких flex:1 / 1fr /
 *     aspect-ratio для бокса), иначе флаш «Σ ширин + 12*(k-1) == W» развалится.
 *  3. ШИРИНА КОНТЕЙНЕРА — АРГУМЕНТ ПАКЕРА. Её даёт ResizeObserver на ЭЛЕМЕНТЕ
 *     СТЕНЫ. Чтение ширины окна запрещено проектом (5 сьютов проверяют
 *     отсутствие подстроки), поэтому в этом файле её нет вообще.
 *  4. РОВНО ОДИН tabindex=0 на стену (roving): фокус живёт индексом, DOM не
 *     переставляется. Носитель tabindex — фокусируемый слой внутри ячейки
 *     (.gv3-hit в V2JustifiedRow), потому что сами ячейки сетки обязаны
 *     оставаться безымянными контейнерами.
 *  5. КОРЕНЬ ШАБЛОНА ОДИН, БЕЗ КОММЕНТАРИЯ ПЕРЕД НИМ: комментарий превращает
 *     шаблон в фрагмент, и «корень компонента = сетка» перестаёт работать.
 */

const props = withDefaults(
  defineProps<{
    /** Вход в ПОРЯДКЕ ИДЕНТИЧНОСТИ (GalleryItem[] из useGallery). */
    items: readonly PackItem[]
    /** Шаг плотности -> высота ряда (density.ts / rows/constants.ts). */
    density?: Density
    /** Модель размера плитки. `fixed` — одинаковая ширина И высота у всех
     *  (решение пользователя 2026-10-04, «система фиксированной длины»);
     *  `rows` — выровненные ряды, где высота ряда выводится из суммы AR. */
    sizing?: 'fixed' | 'rows'
    /** Состояние объявляется, а не рисуется: дети role=grid — только ряды. */
    loading?: boolean
    error?: string | null
    /** Стартовая ширина контейнера (первый кадр/SSR). Дальше владеет ResizeObserver. */
    containerWidth?: number
  }>(),
  {
    density: 'M',
    sizing: 'fixed',
    loading: false,
    error: null,
  },
)

const slots = useSlots()

/** Ширина, под которую РЕШЕНА раскладка. Единственный источник — измерение. */
const width = ref(0)
const focusIndex = ref(0)
const wallRef = ref<HTMLElement | null>(null)

/** Промежуток между рядами — из пакера, тем же GAP, что и внутри ряда. */
const wallStyle = computed<CSSProperties>(() => ({ gap: `${GAP}px` }))

/** Раскладка целиком. Чистая функция: (вход, ширина, шаг плотности) -> ряды.
 *  Никакой мутации items: пакер возвращает новые объекты. */
const pack = computed(() =>
  props.sizing === 'fixed'
    ? planGrid(props.items, { containerWidth: width.value, density: props.density })
    : packRows(props.items, width.value, undefined, targetHeightFor(props.density)),
)

const totalTiles = computed(() =>
  pack.value.rows.reduce((sum, row) => sum + row.tiles.length, 0),
)

/** Плитку рисует слот родителя — тогда имя объявляет она сама; фолбэк без
 *  единого символа, и клетка была бы безымянной для скринридера. */
const hasTileSlot = computed(() => Boolean(slots.default))

/** Раскладка -> представление для рендера. Порядок массива НЕ трогаем: он и
 *  есть порядок DOM. `flat` растёт по рядам сверху вниз и совпадает с индексом
 *  во входном массиве, потому что пакер выбросы переносит ВПЕРЁД, а не теряет. */
const rows = computed<JustifiedRowView[]>(() => {
  const last = Math.max(totalTiles.value - 1, 0)
  const active = Math.min(Math.max(focusIndex.value, 0), last)
  let flat = 0

  return pack.value.rows.map((row, rowIndex) => {
    const cells: JustifiedCell[] = row.tiles.map((placed) => {
      const item = props.items[placed.index]
      const index = flat++
      return {
        placed,
        item,
        flat: index,
        rowIndex,
        name: hasTileSlot.value ? '' : item?.name || placed.path,
        sliver: item ? isSliver(item) : false,
        focusable: index === active,
      }
    })
    return { index: rowIndex, rowH: row.rowH, cells }
  })
})

const state = computed(() => (props.error ? 'error' : props.loading ? 'loading' : 'ready'))

/** Плоский индекс первой/последней плитки ряда; -1, если ряда нет. */
function edgeOfRow(rowIndex: number, edge: 'first' | 'last'): number {
  const cells = rows.value[rowIndex]?.cells
  if (!cells || cells.length === 0) return -1
  return edge === 'first' ? cells[0]!.flat : cells[cells.length - 1]!.flat
}

function setFocus(flat: number): void {
  if (flat < 0 || flat >= totalTiles.value) return
  focusIndex.value = flat
  // Фокусировать надо НОСИТЕЛЯ tabindex (хит внутри ячейки), а не саму ячейку
  // сетки: tabindex живёт на .gv3-hit (V2JustifiedRow), у [role=gridcell] его
  // нет, а div.focus() в реальном браузере — no-op, то есть roving-индекс бы
  // двигался, а настоящий фокус остался бы на первом хите. Селектор привязан к
  // СЛОЮ-НОСИТЕЛЮ, а не к «любому tabindex=0»: содержимое ячейки (плитка) не
  // имеет права завести собственный фокус, иначе он первым попадёт в выборку.
  void nextTick(() => {
    wallRef.value?.querySelector<HTMLElement>('.gv3-hit[tabindex="0"]')?.focus()
  })
}

function onActivate(flat: number): void {
  setFocus(flat)
}

/** Рoving-фокус. Вниз — к началу следующего ряда, вверх — к концу предыдущего:
 *  так вертикальный шаг не зависит от разной длины рядов (и не «проваливается»
 *  в пустоту, когда в ряду меньше колонок, чем в текущем). */
function onNavigate(event: KeyboardEvent, cell: JustifiedCell): void {
  let next = -1
  switch (event.key) {
    case 'ArrowRight':
    case 'l':
      next = cell.flat + 1
      break
    case 'ArrowLeft':
    case 'h':
      next = cell.flat - 1
      break
    case 'ArrowDown':
    case 'j':
      next = edgeOfRow(cell.rowIndex + 1, 'first')
      break
    case 'ArrowUp':
    case 'k':
      next = edgeOfRow(cell.rowIndex - 1, 'last')
      break
    case 'Home':
      next = edgeOfRow(cell.rowIndex, 'first')
      break
    case 'End':
      next = edgeOfRow(cell.rowIndex, 'last')
      break
    default:
      return
  }
  if (next < 0 || next >= totalTiles.value) return
  event.preventDefault()
  setFocus(next)
}

/* Репак: ширину меряет ResizeObserver на элементе стены, решает пакера.
 * Дебаунс 200 мс — идиома соседней колоночной стены в shared/ (реализация
 * debounce, строки 17-22): за серию кадров ресайза пересчитывать раскладку
 * незачем, а синхронная запись состояния из колбэка RO — верный путь
 * к «ResizeObserver loop completed with undelivered notifications». */

const REPACK_DEBOUNCE_MS = 200
let observer: ResizeObserver | null = null
let repackTimer: ReturnType<typeof setTimeout> | null = null

function setWidth(next: number): void {
  if (!(next > 0) || next === width.value) return
  width.value = next
}

function onResize(entries: ResizeObserverEntry[]): void {
  const entry = entries[entries.length - 1]
  const reported = entry?.contentRect?.width ?? 0
  const next = reported > 0 ? reported : (wallRef.value?.clientWidth ?? 0)
  if (repackTimer !== null) clearTimeout(repackTimer)
  repackTimer = setTimeout(() => {
    repackTimer = null
    setWidth(next)
  }, REPACK_DEBOUNCE_MS)
}

onMounted(() => {
  setWidth(props.containerWidth ?? wallRef.value?.clientWidth ?? 0)
  if (typeof ResizeObserver !== 'undefined' && wallRef.value) {
    observer = new ResizeObserver(onResize)
    observer.observe(wallRef.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  if (repackTimer !== null) {
    clearTimeout(repackTimer)
    repackTimer = null
  }
})
</script>

<style scoped>
.gv3-wall {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  /* Гейт G5: Safari 27 по умолчанию overflow-anchor: auto, и при репаке якорь
   * удержал бы старый ряд и дёрнул бы всю стену. */
  overflow-anchor: none;
}
</style>