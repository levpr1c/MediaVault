import { describe, it, expect } from 'vitest'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'

const EXPECTED_KEYS = [
  'title',
  'layoutLabel',
  'layoutMasonry',
  'layoutRows',
  'layoutBento',
  'tagsPillAll',
  'tagsPillOnly',
  'pageSizeLabel',
  'pageSizeAll',
  'pagerLabel',
  'pagerPrev',
  'pagerNext',
  'pagerPage',
  'pagerGoTo',
  'loadMore',
  'previewLabel',
  'sortLabel',
  'sortName',
  'sortNewest',
  'sortOldest',
  'folderLabel',
  'folderAll',
  'folderGallery',
  'folderComics',
  'folderDownloads',
  'folderDownloadsShort',
  'sideSearchPlaceholder',
  /* W4-5 footnote-cut + pill-cut: metaNote/folderRules (footnote demo text)
   * and tileHasTagsYes/tileHasTagsNone/tileTagsCount (pill-only) deleted
   * en+ru after grep proved zero remaining consumers. */
  'status',
  'statusQuery',
  'gridEmpty',
  'gridEmptyCta',
  /* W5-2 chrome: only the reopen + hide VISIBILITY controls remain — the
   * per-element float/pin toggles (chromeFloat/chromeDock) were cut. */
  'sidebarReopen',
  'sidebarHide',
  /* Sidebar chip expander collapse label (expand reuses mv.gallery.tagsMore). */
  'tagsLess',
  /* Tag display mode seg in the toolbar (replaced the settings switch): label
   * + the two options. W5-7 download labels were deleted en+ru after grep
   * proved zero remaining consumers — downloads live in the lightbox only. */
  'tagModeLabel',
  'tagModeTile',
  'tagModeHover',
] as const

function galleryV2(locale: unknown): unknown {
  return (locale as { mv: Record<string, unknown> }).mv.galleryV2
}

describe('galleryV2 i18n parity', () => {
  it('has mv.galleryV2 in both locales with identical key sets', () => {
    const enV2 = galleryV2(en) as Record<string, unknown>
    const ruV2 = galleryV2(ru) as Record<string, unknown>
    expect(enV2, 'mv.galleryV2 missing in en.json').toBeDefined()
    expect(ruV2, 'mv.galleryV2 missing in ru.json').toBeDefined()
    expect(Object.keys(enV2).sort()).toEqual([...EXPECTED_KEYS].sort())
    expect(Object.keys(ruV2).sort()).toEqual(Object.keys(enV2).sort())
  })

  it('every galleryV2 key resolves to a non-empty string in both locales', () => {
    const enV2 = galleryV2(en) as Record<string, unknown>
    const ruV2 = galleryV2(ru) as Record<string, unknown>
    for (const key of EXPECTED_KEYS) {
      expect(typeof enV2[key], `en galleryV2.${key}`).toBe('string')
      expect((enV2[key] as string).length, `en galleryV2.${key} empty`).toBeGreaterThan(0)
      expect(typeof ruV2[key], `ru galleryV2.${key}`).toBe('string')
      expect((ruV2[key] as string).length, `ru galleryV2.${key} empty`).toBeGreaterThan(0)
    }
  })

  it('RU values are real translations (not English passthrough)', () => {
    const enV2 = galleryV2(en) as Record<string, string>
    const ruV2 = galleryV2(ru) as Record<string, string>
    // Spot-check keys whose RU must differ from EN (proper-noun-free labels)
    const mustDiffer: Array<(typeof EXPECTED_KEYS)[number]> = [
      'title',
      'layoutLabel',
      'tagsPillAll',
      'tagsPillOnly',
      'sortLabel',
      'gridEmpty',
      'tagModeLabel',
      'tagModeTile',
    ]
    for (const key of mustDiffer) {
      expect(ruV2[key], `ru galleryV2.${key} must not equal en`).not.toBe(enV2[key])
    }
  })

  it('status slot keeps all interpolation placeholders in both locales', () => {
    const slots = ['{shown}', '{total}', '{layout}', '{size}', '{folder}', '{sort}', '{tag}', '{query}']
    const enV2 = galleryV2(en) as Record<string, string>
    const ruV2 = galleryV2(ru) as Record<string, string>
    for (const slot of slots) {
      expect(enV2.status, `en status missing ${slot}`).toContain(slot)
      expect(ruV2.status, `ru status missing ${slot}`).toContain(slot)
    }
  })
})
