import { computed, ref } from 'vue'
import type { usePingTest } from './usePingTest'

type PingState = Pick<
  ReturnType<typeof usePingTest>,
  | 'sources'
  | 'results'
  | 'totalSources'
  | 'completedSources'
  | 'selectedSources'
  | 'sourceTestResults'
  | 'runningSources'
>

/**
 * Progress derivations + expandable rows for PingTest.
 * Extracted from admin/views/PingTest.vue verbatim.
 */
export function useSourceTestProgress(ping: PingState) {
  const {
    sources,
    results,
    totalSources,
    completedSources,
    selectedSources,
    sourceTestResults,
    runningSources,
  } = ping

  const progressPercent = computed(() => {
    if (totalSources.value === 0) return 0
    return Math.round((completedSources.value / totalSources.value) * 100)
  })

  const segmentData = computed(() => {
    return sources.value.map((src) => {
      const result = sourceTestResults[src.id]
      let status: 'pending' | 'testing' | 'success' | 'fail' = 'pending'
      if (runningSources.value.has(src.id)) {
        status = 'testing'
      } else if (result?.status === 'ok') {
        status = 'success'
      } else if (result?.status === 'error' || result?.status === 'skipped') {
        status = 'fail'
      }
      return { id: src.id, name: src.name, status }
    })
  })

  const barSegments = computed(() => {
    return segmentData.value.filter(seg => selectedSources.value.has(seg.id))
  })

  const sourceList = computed(() => {
    // Show loaded sources; merge with results for ordered display
    const ids = sources.value.map((s) => s.id)
    // Also include any result keys not in source list (shouldn't happen but safe)
    for (const key of Object.keys(results)) {
      if (!ids.includes(key)) ids.push(key)
    }
    return ids
  })

  // ── Expandable rows ──
  const expandedSources = ref<Set<string>>(new Set())

  function toggleExpand(id: string) {
    const newSet = new Set(expandedSources.value)
    if (newSet.has(id)) newSet.delete(id)
    else newSet.add(id)
    expandedSources.value = newSet
  }

  return {
    progressPercent, segmentData, barSegments, sourceList,
    expandedSources, toggleExpand,
  }
}
