/**
 * Module-level cache for `GET /api/tags/frequencies`.
 *
 * The search page mounts on every visit and every page transition may remount
 * it; the local library's tag frequencies change slowly, so the fetch happens
 * at most once per JS session. A failed request is cached as "unavailable" too
 * (no retry storm): cards then use the static category-priority fallback from
 * `accentTags.ts`.
 */
import type { TagFrequencies } from './accentTags'

let cached: TagFrequencies | null = null
let inflight: Promise<TagFrequencies | null> | null = null
let attempted = false

function parseFrequencies(data: unknown): TagFrequencies | null {
  if (!data || typeof data !== 'object') return null
  const obj = data as Record<string, unknown>
  const rawCounts = obj.counts
  const rawTotal = obj.total
  if (!rawCounts || typeof rawCounts !== 'object' || Array.isArray(rawCounts)) return null
  if (typeof rawTotal !== 'number' || !Number.isFinite(rawTotal)) return null

  const counts: Record<string, number> = {}
  for (const [tag, value] of Object.entries(rawCounts as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      counts[tag] = value
    }
  }
  return { counts, total: Math.max(0, rawTotal) }
}

export function getCachedTagFrequencies(): TagFrequencies | null {
  return cached
}

/** Load once per session; never throws, resolves `null` when unavailable. */
export function loadTagFrequencies(): Promise<TagFrequencies | null> {
  if (cached) return Promise.resolve(cached)
  if (inflight) return inflight
  if (attempted) return Promise.resolve(null)

  attempted = true
  inflight = (async () => {
    try {
      const res = await fetch('/api/tags/frequencies')
      if (!res.ok) return null
      const parsed = parseFrequencies(await res.json())
      if (parsed) cached = parsed
      return parsed
    } catch {
      return null
    } finally {
      inflight = null
    }
  })()
  return inflight
}

/** Test-only: drop the cache so a suite can exercise the first-load path. */
export function resetTagFrequenciesForTests(): void {
  cached = null
  inflight = null
  attempted = false
}
