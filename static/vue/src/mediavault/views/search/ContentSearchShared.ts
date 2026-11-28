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
  PhFlower,
  PhHardDrives,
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
  /** i18n key for the pill's text, when the label is a WORD rather than a site
   *  name. A site name is a proper noun and is never translated; «Library» is
   *  not, so it resolves through `mv.search.library` in the reader's language. */
  labelKey?: string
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
// yande.re sits WITH THE BOORUS — after E621 and before JoyReactor — because it
// IS one: a moebooru image board whose every result is a single post that opens
// in the same lightbox as Rule34/Danbooru, downloaded as one file (no reader, no
// page list, no archive). Filing it next to NHentai/HentaiChan by adult-content
// level would promise a manga viewer this source cannot deliver. It also keeps
// the two comics pills adjacent, which is the property this row exists to hold.
//
// ICONS: NHentai keeps `PhBookOpen` (one open volume) and HentaiChan gets
// `PhBooks` (a row of volumes). At 14px the distinction has to survive as a
// SILHOUETTE, and "one book" vs "several books" is the only difference that
// still reads: a second open book, a bookmark or a page glyph all collapse into
// the same smudge as `PhBookOpen`. A shelf of volumes is also what the site is
// — a multi-chapter manga reader. yande.re gets `PhFlower` for the same reason:
// five petals stay a distinct outline at 14px, and no other pill in the row uses
// a radial shape (Globe/Image/Camera/PaintBrush/PawPrint/Book/Lightning).

export const STATIC_SOURCES: CsSourceDef[] = [
  // THE LIBRARY IS A SOURCE TOO, and it sits first because it is the only one
  // that holds the reader's OWN files. It answers `video` and `photo` — the two
  // META tags (`config.META_TAGS`) no site and no tag list can serve: the server
  // maps them to `type = 'video'` and to the untagged-image predicate
  // (`services/search_v2.LOCAL_META_QUERIES`). Checked by default: the owner's
  // complaint was that typing `video` on a phone found nothing, and a pill he
  // has to discover first would leave that complaint intact.
  {
    id: 'library',
    label: 'Library',
    checked: true,
    icon: PhHardDrives,
    labelKey: 'mv.search.library',
  },
  { id: 'r34', label: 'Rule34', checked: true, icon: PhGlobe },
  { id: 'dan', label: 'Danbooru', checked: true, icon: PhImage },
  { id: 'nhentai', label: 'NHentai', checked: false, icon: PhBookOpen },
  { id: 'hentaichan', label: 'HentaiChan', checked: false, icon: PhBooks },
  { id: 'eh', label: 'E-Hentai', checked: false, icon: PhLightning },
  { id: 'realbooru', label: 'Realbooru', checked: false, icon: PhCamera },
  { id: 'gelbooru', label: 'Gelbooru', checked: false, icon: PhPaintBrush },
  { id: 'e621', label: 'E621', checked: false, icon: PhPawPrint },
  { id: 'yandere', label: 'Yande.re', checked: false, icon: PhFlower },
  { id: 'jr', label: 'JoyReactor', checked: false, icon: PhGlobe },
]

export { FALLBACK_CAT_COLORS } from '../../../shared/color'

export function getSourceIcon(id: string): typeof PhGlobe {
  const found = STATIC_SOURCES.find(s => s.id === id)
  return found?.icon ?? PhPuzzlePiece
}

export const PAGE_SIZES = [30, 60, 90]
