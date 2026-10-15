import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════
 * GUARD — the gallery READS `show_gallery_tags`, and every way of
 * failing to read it lands on `simple`.
 *
 * THE DEFECT THIS EXISTS FOR (owner report: «механизм тегов на
 * плитке при наведении не работает, свич ничё не меняет»). The key
 * was wired end to end and read by NOTHING:
 *
 *   - the owner is `settings/components/GalleryCardStyleToggle.vue`
 *     → `settings/stores/useSettingsStore.ts:123` →
 *     `POST /api/settings` → `settings_ops.py` `_SETTINGS_DIRECT_KEYS`;
 *   - the value is tri-state on disk and normalised by
 *     `settings_ops.py:52-64` (`bool` unchanged, or one of
 *     `{'card','simple','below'}` verbatim);
 *   - and the gallery's reader — `views/gallery/useGalleryCardStyle.ts`
 *     in the mockup — was lost in the wholesale port from
 *     `gallery-mockup`. `grep` over `static/vue/src/mediavault/`
 *     returned exactly one hit and it was this knowledge base's own
 *     prose.
 *
 * So the switch flipped and the gallery did not move. This suite pins
 * the reader's WHOLE resolution surface, because the failure mode of
 * a settings reader is not "throws" — it is "guesses", and a guess
 * toward `card` paints a scrim and chips over 30-90 tiles on a corpus
 * where 2728 of 2832 rows carry no real tag at all.
 * ═══════════════════════════════════════════════════════════════ */

import {
  CARD_STYLE_KEY,
  DEFAULT_CARD_STYLE,
  resolveCardStyleMode,
  resetGalleryCardStyle,
  useGalleryCardStyle,
} from '../mediavault/views/gallery/ui/use-gallery-card-style'
import type { GalleryStyleMode } from '../shared/galleryCardStyle'
import { stripSfcComments } from './galleryCss'

const READER = join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui', 'use-gallery-card-style.ts')

/** A `fetch` stub that answers one JSON body, one HTTP error, or one rejection. */
type Answer =
  | { kind: 'json'; body: unknown }
  | { kind: 'http'; status: number }
  | { kind: 'network' }
  | { kind: 'unparseable' }

function stubFetch(answer: Answer): ReturnType<typeof vi.fn> {
  const impl = vi.fn(async () => {
    if (answer.kind === 'network') throw new TypeError('Failed to fetch')
    if (answer.kind === 'http') {
      return {
        ok: false,
        status: answer.status,
        json: async () => ({ error: 'nope' }),
      } as unknown as Response
    }
    if (answer.kind === 'unparseable') {
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON')
        },
      } as unknown as Response
    }
    return { ok: true, status: 200, json: async () => answer.body } as unknown as Response
  })
  vi.stubGlobal('fetch', impl)
  return impl
}

beforeEach(() => {
  resetGalleryCardStyle()
  vi.unstubAllGlobals()
})

/* ── THE TRUTH TABLE ─────────────────────────────────────────────────── */

describe('resolveCardStyleMode — the whole input surface', () => {
  it('the shipped modes map to themselves, verbatim', () => {
    const modes: readonly GalleryStyleMode[] = ['card', 'simple', 'below']
    for (const mode of modes) expect(resolveCardStyleMode(mode)).toBe(mode)
  })

  it('the legacy boolean maps onto the triad, and only onto it', () => {
    // `config.py:186` ships `False` and `settings_ops.py` stores a `bool`
    // UNCHANGED, so both booleans are live on-disk states and both must resolve.
    expect(resolveCardStyleMode(true)).toBe('card')
    expect(resolveCardStyleMode(false)).toBe('simple')
  })

  it('ABSENCE resolves to simple, because false IS the shipped default', () => {
    // `config.py:186` is `'show_gallery_tags': False`. If absence resolved to
    // anything else, a fresh install would show a mode its owner never chose.
    expect(resolveCardStyleMode(undefined)).toBe('simple')
    expect(DEFAULT_CARD_STYLE).toBe('simple')
  })

  it('null resolves to simple', () => {
    expect(resolveCardStyleMode(null)).toBe('simple')
  })

  it('a hand-edited settings.json cannot smuggle a mode in', () => {
    // Each of these is reachable by opening `~/.config/MediaVault/settings.json`
    // in an editor. All of them are `simple` — none of them is `card`.
    const junk: readonly unknown[] = [
      'true',
      'True',
      '1',
      'Card',
      'CARD',
      'card ',
      ' below',
      'below ',
      'none',
      'tiles',
      1,
      0,
      {},
      [],
      { style: 'card' },
      Number.NaN,
    ]
    for (const raw of junk) {
      expect(resolveCardStyleMode(raw), `${JSON.stringify(raw)} must not resolve to a mode`).toBe('simple')
    }
  })

  it('is TOTAL: no input returns a fourth value', () => {
    const probes: readonly unknown[] = [undefined, null, true, false, 0, 1, '', 'x', {}, [], Symbol.iterator]
    const seen = new Set(probes.map((p) => resolveCardStyleMode(p)))
    expect([...seen].sort()).toEqual(['card', 'simple'])
  })

  it('never casts truthiness — `below` and `1` and `{}` are all `simple`', () => {
    // `bool('below') is True`. A `Boolean(raw)` anywhere above this line would
    // turn the THIRD MODE into `card`, which is the defect `settings_ops.py:56`
    // spells out in its own docstring and the reason the key is tri-state at all.
    expect(resolveCardStyleMode('below')).toBe('below')
    expect(resolveCardStyleMode(1)).toBe('simple')
    expect(resolveCardStyleMode({})).toBe('simple')
  })
})

/* ── THE LOAD, AND HOW IT FAILS ─────────────────────────────────────── */

describe('useGalleryCardStyle — one GET per SPA load', () => {
  it('starts at simple, before anything has loaded', async () => {
    stubFetch({ kind: 'json', body: { [CARD_STYLE_KEY]: 'card' } })
    const reader = useGalleryCardStyle()
    expect(reader.cardStyle.value).toBe('simple')
    await reader.ensureCardStyle()
  })

  it('resolves a stored mode and pays for exactly ONE request', async () => {
    const fetchMock = stubFetch({ kind: 'json', body: { [CARD_STYLE_KEY]: 'below' } })
    const reader = useGalleryCardStyle()
    await reader.ensureCardStyle()
    expect(reader.cardStyle.value).toBe('below')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/settings')
  })

  it('concurrent callers share one in-flight request', async () => {
    const fetchMock = stubFetch({ kind: 'json', body: { [CARD_STYLE_KEY]: 'card' } })
    await Promise.all([
      useGalleryCardStyle().ensureCardStyle(),
      useGalleryCardStyle().ensureCardStyle(),
      useGalleryCardStyle().ensureCardStyle(),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a remount does not re-request — the holder is module-scoped', async () => {
    // A page change re-renders `GalleryGrid`; thirty tiles mount and unmount
    // underneath it. Per-tile or per-render loading is 30 requests for one
    // preference, and this is the assertion that says so.
    const fetchMock = stubFetch({ kind: 'json', body: { [CARD_STYLE_KEY]: 'below' } })
    await useGalleryCardStyle().ensureCardStyle()
    await useGalleryCardStyle().ensureCardStyle()
    await useGalleryCardStyle().ensureCardStyle()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // …and every caller reads the SAME ref, so a late component still sees the
    // answer rather than its own private copy of the default.
    expect(useGalleryCardStyle().cardStyle).toBe(useGalleryCardStyle().cardStyle)
    expect(useGalleryCardStyle().cardStyle.value).toBe('below')
  })

  it('OFFLINE settles on simple', async () => {
    stubFetch({ kind: 'network' })
    const reader = useGalleryCardStyle()
    await expect(reader.ensureCardStyle()).resolves.toBeUndefined()
    expect(reader.cardStyle.value).toBe('simple')
  })

  it('401 settles on simple — the gallery is not an auth surface', async () => {
    stubFetch({ kind: 'http', status: 401 })
    const reader = useGalleryCardStyle()
    await expect(reader.ensureCardStyle()).resolves.toBeUndefined()
    expect(reader.cardStyle.value).toBe('simple')
  })

  it('a MALFORMED body settles on simple', async () => {
    stubFetch({ kind: 'unparseable' })
    const reader = useGalleryCardStyle()
    await expect(reader.ensureCardStyle()).resolves.toBeUndefined()
    expect(reader.cardStyle.value).toBe('simple')
  })

  it('a body that is not an object settles on simple', async () => {
    for (const body of [null, 'card', 7, [{ [CARD_STYLE_KEY]: 'card' }]]) {
      resetGalleryCardStyle()
      stubFetch({ kind: 'json', body })
      const reader = useGalleryCardStyle()
      await reader.ensureCardStyle()
      expect(reader.cardStyle.value, `body ${JSON.stringify(body)}`).toBe('simple')
    }
  })

  it('a body without the key settles on simple — absence, not `card`', async () => {
    stubFetch({ kind: 'json', body: { theme: 'dark', media_dir: '/data' } })
    const reader = useGalleryCardStyle()
    await reader.ensureCardStyle()
    expect(reader.cardStyle.value).toBe('simple')
  })

  it('a failure is NOT retried on the next call', async () => {
    const fetchMock = stubFetch({ kind: 'http', status: 500 })
    const reader = useGalleryCardStyle()
    await reader.ensureCardStyle()
    await reader.ensureCardStyle()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('resetGalleryCardStyle drops the cache so a reload can answer differently', async () => {
    stubFetch({ kind: 'json', body: { [CARD_STYLE_KEY]: 'card' } })
    await useGalleryCardStyle().ensureCardStyle()
    expect(useGalleryCardStyle().cardStyle.value).toBe('card')
    resetGalleryCardStyle()
    expect(useGalleryCardStyle().cardStyle.value).toBe('simple')
    stubFetch({ kind: 'json', body: { [CARD_STYLE_KEY]: 'below' } })
    await useGalleryCardStyle().ensureCardStyle()
    expect(useGalleryCardStyle().cardStyle.value).toBe('below')
  })
})

/* ── THE SOURCE-LEVEL CONTRACT ───────────────────────────────────────── */

describe('use-gallery-card-style.ts — the source-level contract', () => {
  const source = readFileSync(READER, 'utf8')

  it('resolves with the SHARED vocabulary, not a second copy of the three modes', () => {
    // `shared/galleryCardStyle.ts` is the cross-build home of the triad because
    // two SPA bundles needed it. A local re-declaration would be the third copy,
    // and the settings build's type would stop being this gallery's type.
    expect(source).toMatch(/from '@\/shared\/galleryCardStyle'/)
    expect(source).toMatch(/isGalleryStyleMode/)
    expect(source).not.toMatch(/const\s+GALLERY_STYLE_MODES/)
  })

  it('spells the key exactly once, as the backend does', () => {
    // Comment-stripped first: the file's WHY paragraphs quote the key out of
    // `config.py:186`, and an absence/count assertion over raw source would read
    // the sentence that explains the constant as a second constant.
    expect(source).toMatch(/CARD_STYLE_KEY = 'show_gallery_tags'/)
    const literals = stripSfcComments(source).match(/'show_gallery_tags'/g) ?? []
    expect(literals).toHaveLength(1)
  })

  it('reads the endpoint through the shared fetch surface', () => {
    expect(source).toMatch(/from '@\/shared\/api'/)
    expect(source).toContain("'/api/settings'")
    expect(source).not.toMatch(/\bfetch\(/)
  })

  it('keeps the caption height a constant the packer and the tile share', () => {
    // A measured caption would make the packer depend on a paint, and a VARIABLE
    // one would overlap the next row — the whole reason this number is exported
    // rather than computed in the component.
    //
    // 2026-10-14: the RHS is now `GALLERY_CHIP_ROW_HEIGHT + GALLERY_CAPTION_GUTTER`
    // rather than a bare `28`, because `below` no longer reserves one row for
    // every tile. Still a sum of two module-level NUMBERs and still no paint — so
    // the regex accepts a numeric expression and the invariant is unchanged.
    // `GalleryTilePriorityTags.test.ts` pins the sum back to 28.
    expect(source).toMatch(/export const GALLERY_BELOW_CAPTION_HEIGHT = [\w\d+ ]+/)
    expect(source).not.toMatch(/GALLERY_BELOW_CAPTION_HEIGHT = .*(getBoundingClientRect|offsetHeight|ref\.value)/)
  })

  it('does not read the banned viewport width', () => {
    expect(source).not.toMatch(/innerWidth/)
  })
})
