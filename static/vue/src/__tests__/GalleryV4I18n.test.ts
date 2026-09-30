import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'

/* gallery-v4 is a NEW namespace: it never reuses an mv.gallery* label, so
 * v2's copy can be reworded without touching it. The namespace is additive
 * (702 → 729 leaf keys in each locale) and the two files stay line-identical
 * — the project hand-syncs en.json/ru.json plus the backend LOCALE dict. */

const EXPECTED_KEYS = [
  'title',
  'densityLabel',
  'densitySmall',
  'densityMedium',
  'densityLarge',
  'pageSizeLabel',
  'pageSizeAll',
  'sortLabel',
  'sortName',
  'sortNewest',
  'sortOldest',
  'folderLabel',
  'folderAll',
  'folderGallery',
  'folderComics',
  'folderDownloads',
  'sideSearchPlaceholder',
  'sideHide',
  'sideShow',
  'sideTagsLabel',
  'status',
  'statusQuery',
  'gridEmpty',
  'gridEmptyCta',
  'gridLoading',
  'gridRetry',
  'reload',
] as const

type ExpectedKey = (typeof EXPECTED_KEYS)[number]

const V4_DIR = join(process.cwd(), 'src/mediavault/views/gallery-v4')

function galleryV4(locale: unknown): Record<string, unknown> {
  return (locale as { mv: Record<string, unknown> }).mv.galleryV4 as Record<string, unknown>
}

describe('galleryV4 i18n parity', () => {
  it('has mv.galleryV4 in both locales with identical key sets', () => {
    const enV4 = galleryV4(en)
    const ruV4 = galleryV4(ru)
    expect(enV4, 'mv.galleryV4 missing in en.json').toBeDefined()
    expect(ruV4, 'mv.galleryV4 missing in ru.json').toBeDefined()
    expect(Object.keys(enV4).sort()).toEqual([...EXPECTED_KEYS].sort())
    expect(Object.keys(ruV4).sort()).toEqual(Object.keys(enV4).sort())
  })

  it('every galleryV4 key resolves to a non-empty string in both locales', () => {
    const enV4 = galleryV4(en)
    const ruV4 = galleryV4(ru)
    for (const key of EXPECTED_KEYS) {
      expect(typeof enV4[key], `en galleryV4.${key}`).toBe('string')
      expect((enV4[key] as string).length, `en galleryV4.${key} empty`).toBeGreaterThan(0)
      expect(typeof ruV4[key], `ru galleryV4.${key}`).toBe('string')
      expect((ruV4[key] as string).length, `ru galleryV4.${key} empty`).toBeGreaterThan(0)
    }
  })

  it('RU values are real translations (not English passthrough)', () => {
    const enV4 = galleryV4(en) as Record<string, string>
    const ruV4 = galleryV4(ru) as Record<string, string>
    const mustDiffer: ExpectedKey[] = [
      'title',
      'densityLabel',
      'pageSizeLabel',
      'sortLabel',
      'sortName',
      'folderLabel',
      'sideTagsLabel',
      'sideSearchPlaceholder',
      'gridEmpty',
      'gridRetry',
      'reload',
    ]
    for (const key of mustDiffer) {
      expect(ruV4[key], `ru galleryV4.${key} must not equal en`).not.toBe(enV4[key])
    }
  })

  it('status slot keeps all interpolation placeholders in both locales', () => {
    const slots = ['{shown}', '{total}', '{sort}', '{folder}', '{size}', '{query}']
    const enV4 = galleryV4(en) as Record<string, string>
    const ruV4 = galleryV4(ru) as Record<string, string>
    for (const slot of slots) {
      expect(enV4.status, `en status missing ${slot}`).toContain(slot)
      expect(ruV4.status, `ru status missing ${slot}`).toContain(slot)
    }
    expect(enV4.statusQuery, 'en statusQuery missing {query}').toContain('{query}')
    expect(ruV4.statusQuery, 'ru statusQuery missing {query}').toContain('{query}')
  })

  /* The bidirectional gate: every declared key is CONSUMED by a component and
   * every consumed key is DECLARED. Catches dead keys (declared, never read)
   * and typos (read, never declared) in one assertion, in either direction. */
  it('consumed t() keys EQUAL the declared key list (no dead, no missing)', () => {
    const files = readdirSync(V4_DIR).filter((n) => n.endsWith('.vue') || n.endsWith('.ts'))
    expect(files.length, 'gallery-v4 source dir is empty').toBeGreaterThan(0)
    const used = new Set<string>()
    for (const name of files) {
      const src = readFileSync(join(V4_DIR, name), 'utf8')
      for (const m of src.matchAll(/\bt\(\s*['"]mv\.galleryV4\.([A-Za-z0-9_]+)['"]/g)) {
        used.add(m[1]!)
      }
    }
    expect([...used].sort()).toEqual([...EXPECTED_KEYS].sort())
  })
})
