/**
 * i18nGalleryParity — RU/EN parity as a STANDING GUARANTEE, not a one-off check.
 *
 * ── WHY THIS FILE EXISTS WHEN PARITY ALREADY HOLDS ──────────────────────────
 * Measured the day it was written: `en.json` and `ru.json` each flatten to
 * **857** leaf keys with **zero** asymmetry. Parity is therefore not a bug to
 * fix, it is a property to KEEP — and a property nothing was holding. Hand-synced
 * JSON drifts on the next key anyone adds, and the drift is invisible: vue-i18n
 * resolves a missing RU key to the EN fallback silently, so a Russian user sees
 * one English label and no error anywhere. `i18n-ru.test.ts` — the suite this is
 * modelled on — cannot catch that: it mounts ONE view and asserts rendered Russian
 * prose, so a dotted key dropped from `ru.json` only surfaces if that one view
 * happens to render it.
 *
 * ── THE METHOD ──────────────────────────────────────────────────────────────
 * The JSON is read OFF DISK with `node:fs`, not imported through the bundler: a
 * claim about a file has to be measured on that file. Both trees are flattened to
 * dotted leaf paths (`mv.gallery.tileTags`) and compared as SETS, in BOTH
 * directions, because a one-sided diff is the whole failure mode — the missing
 * side is always reported, never assumed.
 *
 * Flattening stops at any non-object leaf, INCLUDING an array: `MV_GALLERY_KEYS`
 * and friends are leaves too. Stopping only at plain objects would make a shape
 * change (scalar → array) hide behind a namespace that still "exists".
 *
 * ── WHAT IS BETTER THAN THE EXEMPLAR ────────────────────────────────────────
 * Three checks the exemplar does not have, each for a failure that renders green
 * today: no leaf may be an EMPTY string (a `""` placeholder passes set parity and
 * renders nothing); interpolation placeholders must MATCH per key (`{n}` dropped
 * from the RU of `mv.gallery.tileTags` still renders, just without a count); and
 * the NEW key group is pinned by NAME in this file rather than compared against
 * whichever side happens to be correct, so deleting the same key from BOTH files
 * fails instead of quietly shrinking the surface.
 *
 * ── THE `portal` NAMESPACE IS A KNOWN GAP, AND IS NOT A PARITY FAILURE ──────
 * `portal` is absent from BOTH locale files (documented in `static/vue/AGENTS.md`;
 * it is part of why `portal.test.ts` is one of the pre-existing failures). Absent
 * from both means it produces NO asymmetry, so the set comparison is correct
 * without an exception list — and an exception list would be the bug: it would
 * teach this suite to skip namespaces, and the next genuinely one-sided key would
 * hide behind it. Restoring `portal` is a separate task; do not "fix" it here.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

type Tree = Record<string, unknown>

const LOCALES = ['en', 'ru'] as const
type Locale = (typeof LOCALES)[number]

/** Read the on-disk bytes. A missing file throws here and fails the whole suite,
 *  which is the right outcome: an unreadable locale is not a parity result. */
function readTree(locale: Locale): Tree {
  const file = resolve(process.cwd(), 'src/i18n/locales', `${locale}.json`)
  return JSON.parse(readFileSync(file, 'utf8')) as Tree
}

/** `{mv:{gallery:{tileTags:'Tags ({n})'}}}` → `{'mv.gallery.tileTags': 'Tags ({n})'}`.
 *  Depth-first, insertion-ordered; a leaf is anything that is not a plain object. */
function flatten(tree: Tree, prefix = '', out = new Map<string, string>()): Map<string, string> {
  for (const [name, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${name}` : name
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      flatten(value as Tree, path, out)
    } else {
      out.set(path, typeof value === 'string' ? value : JSON.stringify(value))
    }
  }
  return out
}

const EN = flatten(readTree('en'))
const RU = flatten(readTree('ru'))

/** Keys present in `from` and absent from `to` — the one number that matters. */
function missingFrom(from: Map<string, string>, to: Map<string, string>): string[] {
  return [...from.keys()].filter((key) => !to.has(key)).sort()
}

function leaf(tree: Tree, path: string): string | undefined {
  return flatten(tree, '', new Map()).get(path)
}

/** `''` for an absent leaf, on purpose: a missing key must fail as a failed
 *  assertion, never as a TypeError on `undefined`. */
function asText(value: string | undefined): string {
  return typeof value === 'string' ? value : ''
}

/** `{n}` / `{msg}` — vue-i18n's named-interpolation syntax. */
function placeholders(text: string): string[] {
  return (text.match(/\{[^}]*\}/g) ?? []).sort()
}

const tree = (locale: Locale): Tree => (locale === 'en' ? readTree('en') : readTree('ru'))

/**
 * The group Todo 25 added, and the keys this suite is really about. Pinned BY
 * NAME: the four paths are the contract, so deleting one from both locales at
 * once fails here rather than shrinking the surface unnoticed.
 *
 * The group lives under `settings`, not `mv.*`, because it is rendered by the
 * SETTINGS bundle (`settings/components/GalleryCardStyleToggle.vue`) next to every
 * other setting — the same place `settings.language` and `settings.backends` sit.
 * It is not gallery chrome, so it does not belong in `mv.gallery`.
 */
const CARD_STYLE_KEYS = [
  'settings.galleryCardStyle.label',
  'settings.galleryCardStyle.hint',
  'settings.galleryCardStyle.onTile',
  'settings.galleryCardStyle.onHover',
  'settings.galleryCardStyle.below',
] as const

/** The three segment labels, asserted EXACTLY. `card` = permanent meta strip
 *  (Todo 23), `simple` = hover overlay (Todo 24), `below` = the in-flow caption
 *  (the name + chips under the photo). */
const SEGMENTS = [
  { mode: 'card', key: 'onTile', en: 'On tile', ru: 'На плитке' },
  { mode: 'simple', key: 'onHover', en: 'On hover', ru: 'При наведении' },
  { mode: 'below', key: 'below', en: 'Below', ru: 'Под фото' },
] as const

/** The component that spells the key paths above. Read so the pinned paths are
 *  the LIVE ones: a key nothing renders is an orphan, and this suite would still
 *  be green about it. */
const TOGGLE_SOURCE = readFileSync(
  resolve(process.cwd(), 'src/settings/components/GalleryCardStyleToggle.vue'),
  'utf8',
)

describe('locale files — whole-tree parity, both directions', () => {
  it('both trees flatten to a real, non-trivial leaf set', () => {
    // The floor. Without it a truncated or emptied file would report "0 missing,
    // 0 extra" and pass — parity of nothing is not parity.
    expect(EN.size, 'en.json leaf count').toBeGreaterThan(500)
    expect(RU.size, 'ru.json leaf count').toBeGreaterThan(500)
    expect([...EN.keys()].some((key) => key.includes('.'))).toBe(true)
    expect([...RU.keys()].some((key) => key.includes('.'))).toBe(true)
  })

  it('every dotted key in en.json also exists in ru.json (0 missing)', () => {
    const missing = missingFrom(EN, RU)
    expect(missing, 'add these keys to src/i18n/locales/ru.json').toEqual([])
  })

  it('every dotted key in ru.json also exists in en.json (0 extra)', () => {
    const extra = missingFrom(RU, EN)
    expect(extra, 'add these keys to src/i18n/locales/en.json').toEqual([])
  })

  it('the leaf counts are equal', () => {
    expect(EN.size).toBe(RU.size)
  })

  it('no leaf is an empty string in either locale', () => {
    // `""` satisfies set parity and renders nothing: a silent hole.
    for (const [locale, leaves] of [['en', EN], ['ru', RU]] as const) {
      const blank = [...leaves].filter(([, value]) => value.trim().length === 0).map(([key]) => key)
      expect(blank, `${locale}.json has blank values`).toEqual([])
    }
  })

  it('every leaf keeps the same interpolation placeholders in both locales', () => {
    const drifted: string[] = []
    for (const [key, en] of EN) {
      const ru = RU.get(key)
      if (ru === undefined) continue // already reported as missing above
      if (placeholders(en).join('|') !== placeholders(ru).join('|')) {
        drifted.push(`${key}: en[${placeholders(en).join(',')}] ru[${placeholders(ru).join(',')}]`)
      }
    }
    expect(drifted, 'placeholder drift').toEqual([])
  })
})

describe('gallery keys — new card-style group (Todo 25)', () => {
  it('all five keys exist in BOTH locales', () => {
    for (const key of CARD_STYLE_KEYS) {
      const en = leaf(tree('en'), key)
      const ru = leaf(tree('ru'), key)
      expect(en, `en is missing ${key}`).toBeTypeOf('string')
      expect(ru, `ru is missing ${key}`).toBeTypeOf('string')
      expect(asText(en).trim().length, `en ${key} is empty`).toBeGreaterThan(0)
      expect(asText(ru).trim().length, `ru ${key} is empty`).toBeGreaterThan(0)
    }
  })

  it('names the three segments exactly in both locales', () => {
    for (const seg of SEGMENTS) {
      const path = `settings.galleryCardStyle.${seg.key}`
      expect(leaf(tree('en'), path), `en ${path} (the ${seg.mode} segment)`).toBe(seg.en)
      expect(leaf(tree('ru'), path), `ru ${path} (the ${seg.mode} segment)`).toBe(seg.ru)
    }
  })

  it('EN segment labels are non-empty and are NOT a copy of RU', () => {
    for (const seg of SEGMENTS) {
      const en = leaf(tree('en'), `settings.galleryCardStyle.${seg.key}`) ?? ''
      const ru = leaf(tree('ru'), `settings.galleryCardStyle.${seg.key}`) ?? ''
      expect(en.trim().length, `en ${seg.key} is empty`).toBeGreaterThan(0)
      expect(en, `en ${seg.key} must not be the Russian string`).not.toBe(ru)
    }
  })

  it('the pinned paths are the ones the settings toggle actually spells', () => {
    for (const key of CARD_STYLE_KEYS) {
      const [group, leafName] = key.split('.')
      expect(TOGGLE_SOURCE, `GalleryCardStyleToggle.vue does not spell ${key}`).toContain(
        `${group}.${leafName}`,
      )
    }
    expect(TOGGLE_SOURCE).toContain('galleryCardStyle')
  })

  it('the toggle spells every SEGMENT key name, not just the group prefix', () => {
    // The test above only proves the prefix survives, because it is computed as
    // `settings.galleryCardStyle.${option.label}`. A segment whose `label` was
    // typo'd would therefore be a live orphan key: present in both locales,
    // pinned by the table above, and rendered as the literal path at runtime.
    // The `OPTIONS` table in the component is the only place those names live,
    // so each one has to be checked there.
    for (const seg of SEGMENTS) {
      expect(TOGGLE_SOURCE, `the ${seg.mode} segment label is not in the toggle`).toContain(seg.key)
    }
  })

  it('gallery strings live under mv.gallery, never under the dead mv.galleryV2', () => {
    // `mv.galleryV2` has ZERO component consumers — only the allowlist suite that
    // is being deleted reads it — so a new gallery key there would be dead on
    // arrival. The card-style group is a SETTING and lives in `settings.*` (see
    // CARD_STYLE_KEYS); this asserts the two facts that keep that split honest.
    const enGallery = missingFrom(EN, RU).filter((key) => key.startsWith('mv.galleryV2.'))
    const ruGallery = missingFrom(RU, EN).filter((key) => key.startsWith('mv.galleryV2.'))
    expect(enGallery, 'mv.galleryV2 is one-sided').toEqual([])
    expect(ruGallery, 'mv.galleryV2 is one-sided').toEqual([])
    expect(TOGGLE_SOURCE).not.toContain('galleryV2')
    expect(TOGGLE_SOURCE).not.toContain('mv.gallery')
  })
})