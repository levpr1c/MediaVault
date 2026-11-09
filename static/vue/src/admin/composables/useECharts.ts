import { onBeforeUnmount, shallowRef, type Ref } from 'vue'
/* Tree-shakeable entry: the namespace import (`import * as echarts from 'echarts'`)
   pulled the WHOLE library into the DashboardView chunk — 1 154 983 B for a landing
   page, because a namespace import cannot be pruned. `echarts/core` owns `init` and
   `use`; everything below is exactly what `DashboardView.vue`'s six options touch:
   `line` (requests/errors, `smooth` + `areaStyle`), `bar` (latency/sources),
   `pie` (devices/downloads), `grid` (every cartesian chart), `tooltip`
   (`trigger: 'axis' | 'item'`, `appendToBody`). No `legend`, no `dataset`, no
   `title` — the view never sets them, so they are not registered. */
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
/* Types only — erased at compile time, so this keeps the full-message typings
   without dragging the root entry back into the bundle. */
import type { ECharts, EChartsOption } from 'echarts'

echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, CanvasRenderer])

export function useECharts(elRef: Ref<HTMLElement | null>) {
  const chart = shallowRef<ECharts | null>(null)
  let resizeObserver: ResizeObserver | null = null

  function init(): void {
    if (!elRef.value || chart.value) return
    chart.value = echarts.init(elRef.value)
    resizeObserver = new ResizeObserver(() => {
      chart.value?.resize()
    })
    resizeObserver.observe(elRef.value)
  }

  function setOption(opt: EChartsOption): void {
    if (!chart.value) return
    chart.value.setOption(opt, true)
  }

  function dispose(): void {
    resizeObserver?.disconnect()
    resizeObserver = null
    chart.value?.dispose()
    chart.value = null
  }

  onBeforeUnmount(dispose)

  return { chart, init, setOption, dispose }
}
