/**
 * Shared constants/types for the ContentSearch component family.
 * Split out of the monolithic ContentSearch.vue so that subcomponents
 * (SourceBar / Card / Results / Pagination / JrDialog) reference one source
 * of truth instead of duplicating the definitions.
 */
import {
  PhGlobe,
  PhImage,
  PhBookOpen,
  PhLightning,
  PhCamera,
  PhPaintBrush,
  PhPawPrint,
  PhPuzzlePiece,
} from '@phosphor-icons/vue'

/** Card thumbnail size preset */
export type CardSize = 's' | 'm' | 'l'

/** JoyReactor download mode: 'files' — по одному без папки, 'set' — папка + metadata.json */
export type JrDownloadMode = 'files' | 'set'

export const CARD_WIDTHS: Record<CardSize, number> = { s: 140, m: 180, l: 280 }

export interface CsSourceDef {
  id: string
  label: string
  checked: boolean
  icon: typeof PhGlobe
}

// ── Static Source Definitions ───────────────────────────────────

export const STATIC_SOURCES: CsSourceDef[] = [
  { id: 'r34', label: 'Rule34', checked: true, icon: PhGlobe },
  { id: 'dan', label: 'Danbooru', checked: true, icon: PhImage },
  { id: 'nhentai', label: 'NHentai', checked: false, icon: PhBookOpen },
  { id: 'eh', label: 'E-Hentai', checked: false, icon: PhLightning },
  { id: 'realbooru', label: 'Realbooru', checked: false, icon: PhCamera },
  { id: 'gelbooru', label: 'Gelbooru', checked: false, icon: PhPaintBrush },
  { id: 'e621', label: 'E621', checked: false, icon: PhPawPrint },
  { id: 'jr', label: 'JoyReactor', checked: false, icon: PhGlobe },
]

export const FALLBACK_CAT_COLORS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  general: '#cccccc',
  meta: '#999999',
  language: '#aa66cc',
  category: '#ffaa00',
  uncategorized: '#666666',
}

export function getSourceIcon(id: string): typeof PhGlobe {
  const found = STATIC_SOURCES.find(s => s.id === id)
  return found?.icon ?? PhPuzzlePiece
}

export const PAGE_SIZES = [30, 60, 90]
