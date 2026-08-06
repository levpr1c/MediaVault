import { onBeforeUnmount, shallowRef, type Ref } from 'vue'
import * as echarts from 'echarts'
import type { ECharts, EChartsOption } from 'echarts'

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
