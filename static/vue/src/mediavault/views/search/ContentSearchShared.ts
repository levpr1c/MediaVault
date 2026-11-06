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
  PhBooks,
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
//
// ORDER IS THE PILL ORDER, and the comics sources are kept together on purpose:
// NHentai and HentaiChan are the two sites whose results open as a manga
// collection rather than a single post (`COMICS_SOURCE_IDS` in
// `views/gallery/core/store/prefs.ts` names exactly this pair, so the gallery's
// «Комиксы» filter and these two neighbouring pills agree about what a comics
// source is). A reader looking for manga finds both in one glance instead of
// scanning the whole row.
//
// ICONS: NHentai keeps `PhBookOpen` (one open volume) and HentaiChan gets
// `PhBooks` (a row of volumes). At 14px the distinction has to survive as a
// SILHOUETTE, and "one book" vs "several books" is the only difference that
// still reads: a second open book, a bookmark or a page glyph all collapse into
// the same smudge as `PhBookOpen`. A shelf of volumes is also what the site is
// — a multi-chapter manga reader.

export const STATIC_SOURCES: CsSourceDef[] = [
  { id: 'r34', label: 'Rule34', checked: true, icon: PhGlobe },
  { id: 'dan', label: 'Danbooru', checked: true, icon: PhImage },
  { id: 'nhentai', label: 'NHentai', checked: false, icon: PhBookOpen },
  { id: 'hentaichan', label: 'HentaiChan', checked: false, icon: PhBooks },
  { id: 'eh', label: 'E-Hentai', checked: false, icon: PhLightning },
  { id: 'realbooru', label: 'Realbooru', checked: false, icon: PhCamera },
  { id: 'gelbooru', label: 'Gelbooru', checked: false, icon: PhPaintBrush },
  { id: 'e621', label: 'E621', checked: false, icon: PhPawPrint },
  { id: 'jr', label: 'JoyReactor', checked: false, icon: PhGlobe },
]

export { FALLBACK_CAT_COLORS } from '../../../shared/color'

export function getSourceIcon(id: string): typeof PhGlobe {
  const found = STATIC_SOURCES.find(s => s.id === id)
  return found?.icon ?? PhPuzzlePiece
}

export const PAGE_SIZES = [30, 60, 90]
