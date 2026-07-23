import { ref, type Ref } from 'vue'
import type { CsPluginSource } from './useSearch'

// ── Static Source Maps ─────────────────────────────────────────

/** Short display labels for built-in sources */
const STATIC_SOURCE_LABELS: Record<string, string> = {
  r34: 'R34',
  dan: 'Dan',
  nhentai: 'NH',
  eh: 'EH',
  realbooru: 'Real',
  gelbooru: 'Gel',
  e621: 'E621',
  jr: 'JR',
}

/** Full site name labels for built-in sources */
const STATIC_SITE_LABELS: Record<string, string> = {
  r34: 'Rule34',
  dan: 'Danbooru',
  nhentai: 'NHentai',
  eh: 'E-Hentai',
  realbooru: 'Realbooru',
  gelbooru: 'Gelbooru',
  e621: 'E621',
  jr: 'JoyReactor',
}

// ── usePlugins ─────────────────────────────────────────────────

export function usePlugins() {
  /** Available plugin sources from API */
  const sources = ref<CsPluginSource[]>([])

  /** Source type map: id → 'gallery' | 'single' */
  const sourceTypes = ref<Record<string, string>>({})

  /** Short display labels: id → label (max 10 chars) */
  const sourceLabels = ref<Record<string, string>>({ ...STATIC_SOURCE_LABELS })

  /** Full site name labels: id → full name */
  const siteLabels = ref<Record<string, string>>({ ...STATIC_SITE_LABELS })

  /** Fetch plugin sources from API and populate maps */
  async function fetchSources(): Promise<void> {
    try {
      const res = await fetch('/api/content-mgmt/plugin-sources')
      if (!res.ok) return

      const data = await res.json()
      if (!data.sources || !data.sources.length) return

      sources.value = data.sources

      // Merge static + dynamic labels
      const newSourceLabels: Record<string, string> = { ...STATIC_SOURCE_LABELS }
      const newSiteLabels: Record<string, string> = { ...STATIC_SITE_LABELS }
      const newSourceTypes: Record<string, string> = {}

      for (const ps of data.sources) {
        newSourceLabels[ps.id] = (ps.label || ps.id).slice(0, 10)
        newSiteLabels[ps.id] = ps.label || ps.id
        newSourceTypes[ps.id] = ps.type || 'single'
      }

      sourceLabels.value = newSourceLabels
      siteLabels.value = newSiteLabels
      sourceTypes.value = newSourceTypes
    } catch (e) {
      console.warn('[usePlugins] plugin sources fetch failed:', e)
    }
  }

  return {
    sources,
    sourceTypes,
    sourceLabels,
    siteLabels,
    fetchSources,
  }
}
