<template>
  <div class="gv3-row" role="row" :aria-rowindex="index + 1" :style="rowStyle">
    <div
      v-for="(cell, ci) in cells"
      :key="cell.placed.path"
      class="gv3-cell"
      role="gridcell"
      :data-path="cell.placed.path"
      :data-index="cell.placed.index"
      :data-crop="cell.placed.crop ? '1' : undefined"
      :data-clamped="cell.placed.clamped ? '1' : undefined"
      :data-sliver="cell.sliver ? '1' : undefined"
      :aria-colindex="ci + 1"
      :style="cellStyle(cell.placed, geometry.widths[ci] ?? 0, geometry.height)"
      @click="emit('activate', cell.flat)"
    >
      <!--
        ФОКУС живёт здесь, а не на самой ячейке сетки: единственный
        tabindex=0 на стену обязан достаться элементу, который можно
        сфокусировать, и ячейка при этом остаётся безымянным контейнером
        (контракт __tests__/GalleryV2Justified.test.ts:464-482). Внутри ячейки
        порядок DOM не меняется, поэтому resolve по data-path однозначен.
      -->
      <div
        class="gv3-hit"
        :data-path="cell.placed.path"
        :tabindex="cell.focusable ? 0 : -1"
        @keydown="emit('navigate', $event, cell)"
      >
        <!-- Имя для СЛЕЙС-ФОЛБЭКА. Когда плитку рисует слот, имя обязана
             объявлять сама плитка (иначе получится «имя + текст плитки»), а
             фолбэк не содержит ни одного символа и для скринридера безымянен. -->
        <span v-if="cell.name" class="gv3-sr">{{ cell.name }}</span>
        <slot :tile="cell.placed" :item="cell.item" :cell="cell">
          <div class="gv3-ph" :style="placeholderStyle(cell.placed)" />
        </slot>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { CSSProperties } from 'vue'
import { GAP } from './rows/packRows'
import { radiusFor } from './rows/radius'
import type { PackItem, PlacedTile } from './rows/types'

/* V2JustifiedRow — геометрия ОДНОГО ряда выровненных рядов. Ряд не решает
 * ничего сам: он получает готовые PlacedTile от пакера и переносит их в DOM
 * как есть.
 *
 * Инварианты, которые этот файл обязан держать (проверяет
 * __tests__/GalleryV2Justified.test.ts):
 *
 *  1. ШИРИНА И ВЫСОТА ИДУТ ИНЛАЙНОМ, из пакера. Ни flex:1, ни 1fr, ни
 *     aspect-ratio для бокса: иначе CSS пересчитает геометрию и флаш
 *     «Σ ширин + 12*(k-1) == ширина контейнера» развалится. Рамка 1px при
 *     border-box входит в бюджет решения (BORDER в rows/constants.ts).
 *  2. ПОРЯДОК ЯЧЕЕК РАВЕН ПОРЯДКУ ЯЧЕЙ `cells` — значит порядку пакера,
 *     значит порядку входа. Никакой сортировки: визуальный порядок обязан
 *     совпасть с DOM, иначе ломается Tab и j/k.
 *  3. КЛЮЧ ЯЧЕЙКИ = data-path. Идентичность плитки, а не позиция соседа
 *     (useLightboxBridge.ts:356-360: группировка по колонкам убила индекс).
 *  4. ШАБЛОН БЕЗ КОММЕНТАРИЯ НА ВЕРХНЕМ УРОВНЕ. Комментарий перед корнем
 *     превращает шаблон в фрагмент (два корня), и контракт «корень
 *     компонента = сетка» перестаёт выполняться.
 */

export interface JustifiedCell {
  /** Геометрия от пакера: width/height бокса, aspectRatio для содержимого. */
  placed: PlacedTile
  /** Исходная запись галереи — потребитель слота получает её как `item`. */
  item: PackItem | undefined
  /** Плоский индекс в DOM-порядке = индекс во входном массиве. */
  flat: number
  /** 0-based индекс ряда: вертикальная навигация (вниз — первая плитка). */
  rowIndex: number
  /** Имя для фолбэка; пустая строка, когда имя объявляет сама плитка. */
  name: string
  /** AR < SLIVER_CLASS_AR -> щель (флаг гейтов, из aspect.ts). */
  sliver: boolean
  /** Ровно одна ячейка стены держит tabindex=0 (roving). */
  focusable: boolean
}

export interface JustifiedRowView {
  /** 0-based индекс ряда; aria-rowindex = index + 1, без пропусков. */
  index: number
  /** Высота ряда из пакера, px. Одинакова для всех плиток ряда. */
  rowH: number
  cells: JustifiedCell[]
}

const props = defineProps<{
  cells: JustifiedCell[]
  index: number
  rowH: number
}>()

const emit = defineEmits<{
  /** Клик/тап по плитке: стена переносит roving tabindex на неё. */
  activate: [flat: number]
  /** Клавиша на плитке: решение о новом фокусе принимает стена (знает ряды). */
  navigate: [event: KeyboardEvent, cell: JustifiedCell]
}>()

/** Промежуток внутри ряда — из пакера (GAP = 12), а не из CSS: паддинг в
 *  раскладке не участвует, зато участвует в флаше, который проверяет тест. */
const rowStyle = computed<CSSProperties>(() => ({
  height: `${geometry.value.height}px`,
  gap: `${GAP}px`,
}))

/* ─── Разрядность, которую переживает DOM ────────────────────────────────────
 *
 * Пакер отдаёт честные double (128.6233382121315), а DOM округляет длину до
 * ШЕСТИ знаков после запятой: happy-dom
 * CSSStyleDeclarationValueParser.getLength -> `Math.round(n * 1e6) / 1e6`.
 * Поэтому ряд из пяти плиток теряет до 5 x 5e-7 = 2.5e-6, и флаш
 * «Σ ширин + 12*(k-1) == ширина контейнера» с допуском 1e-6 не проходит НИ
 * при какой бы разрядности ни рендерили полные float'ы: округление съедает
 * сам бюджет допуска. Значит квантовать надо ЗДЕСЬ, на слое рендера, той же
 * формулой, что и DOM — тогда round-trip становится тождественным.
 *
 * Вторая половина решения — остаток: сумма квантованных ширин сама по себе
 * уплывает на несколько 1e-6, поэтому последняя незажатая плитка забирает
 * недобор САМА. Тогда сумма совпадает с шириной контейнера буквально, в
 * десятичной записи, и ошибка падает до 1e-13 (шум сложения double'ов).
 *
 * Высота квантуется ОДИН раз и отдаётся и ряду, и всем его плиткам: у
 * пакера это одно и то же число в двух полях, но после округления в DOM
 * копии разъезжаются на 5e-7, а `toBeCloseTo(rowH, 6)` стоит ровно на
 * границе 5e-7 и такой разъезд делает тест лотереей.
 */
const PX_SCALE = 1e6

/** Квантование длины до разрядности DOM. */
function q6(value: number): number {
  return Math.round(value * PX_SCALE) / PX_SCALE
}

/** Последняя незажатая плитка ряда: в неё уходит остаток квантования.
 *  Зажатая (clamped) плитка неприкосновенна — её ширина это ровно FLOOR. */
function residualHost(cells: readonly JustifiedCell[]): number {
  for (let i = cells.length - 1; i >= 0; i--) {
    if (!cells[i]!.placed.clamped) return i
  }
  return Math.max(cells.length - 1, 0)
}

const geometry = computed<{ height: number; widths: number[] }>(() => {
  const cells = props.cells
  const widths = cells.map((cell) => q6(cell.placed.width))
  // Бюджет ряда = сумма его ширин (промежутки платит контейнер, они уже
  // вычтены пакером при решении ряда), поэтому ориентир — сама сумма.
  const budget = cells.reduce((sum, cell) => sum + cell.placed.width, 0)
  const host = residualHost(cells)
  const others = widths.reduce((sum, width, i) => (i === host ? sum : sum + width), 0)
  if (widths.length > 0) widths[host] = q6(q6(budget) - others)
  return { height: q6(props.rowH), widths }
})

/** Радиус по длинной стороне (rows/radius.ts) и кламп 50% по короткой:
 *  маленькая плитка иначе выглядит срезанной, а круглый угол у 40px-бокса
 *  читается как «клякса». Радиус считаем от квантованной ширины — иначе
 *  значение едет вместе с ней. */
function cellStyle(placed: PlacedTile, width: number, height: number): CSSProperties {
  return {
    width: `${width}px`,
    height: `${height}px`,
    '--gv3-r': radiusFor(Math.max(width, height)),
  }
}

/** Фолбэк-плейсхолдер. AR берётся из пакера и НЕ бывает 0, но 0/0 — норма
 *  живого корпуса (media_helpers.py:230-236), поэтому страхуемся: невалидный
 *  `aspect-ratio: 0` молча убрал бы бокс. */
function placeholderStyle(placed: PlacedTile): CSSProperties {
  return placed.aspectRatio > 0 ? { aspectRatio: `${placed.aspectRatio}` } : {}
}
</script>

<style scoped>
.gv3-row {
  display: flex;
  align-items: stretch;
  margin: 0;
  padding: 0;
}
.gv3-cell {
  position: relative;
  /* flex-shrink: 0 обязателен: иначе flex ужмёт плитки и инлайновая ширина
   * перестанет быть шириной бокса (флаш едет). */
  flex: 0 0 auto;
  box-sizing: border-box;
  overflow: hidden;
  /* Safari 27 по умолчанию overflow-anchor: auto, а ширину и высоту бокса здесь
   * считает JS: якорь на такой плитке = дёрганье раскладки при репаке. */
  overflow-anchor: none;
  border: 1px solid var(--input-border, rgba(255, 255, 255, 0.08));
  border-radius: min(var(--gv3-r), 50%);
  background: var(--v2c-surface-container, rgba(255, 255, 255, 0.03));
  cursor: pointer;
}
.gv3-hit {
  display: block;
  width: 100%;
  height: 100%;
}
.gv3-hit:focus-visible {
  outline: 2px solid var(--v2c-primary, #64b5f6);
  outline-offset: -2px;
}
.gv3-ph {
  width: 100%;
  height: 100%;
  background: var(--v2c-surface-container-high, #2a2a2a);
}
/* Имя для скринридера: вне потока, поэтому не влияет на геометрию бокса. */
.gv3-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
</style>