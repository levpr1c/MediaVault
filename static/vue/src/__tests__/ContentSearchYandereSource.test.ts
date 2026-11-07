/**
 * yande.re is a WIRED source, not just a backend: the pill, its labels and its
 * position in the row are the whole front-end contract, and nothing else guards
 * them.
 *
 * Position is the assertion worth having. yande.re is a booru — one post, one
 * file, the shared lightbox — so it belongs with r34/dan/realbooru/gelbooru/e621
 * and NOT next to the two comics sources (NHentai/HentaiChan), whose results
 * open a manga reader. Filing it by adult-content level instead would promise a
 * viewer this source cannot deliver, so the row is pinned as
 * "after E621, before JoyReactor, plenty of distance from the comics pair".
 */

import { describe, expect, it } from 'vitest'
import { STATIC_SOURCES } from '../mediavault/views/search/ContentSearchShared'
import { SITE_LABELS, SOURCE_LABELS } from '../mediavault/hooks/sourceLabels'

const ids = STATIC_SOURCES.map((source) => source.id)

describe('yande.re source pill', () => {
  it('exists exactly once and is labelled with the site name', () => {
    const pill = STATIC_SOURCES.find((source) => source.id === 'yandere')

    expect(pill).toBeDefined()
    expect(pill!.label).toBe('Yande.re')
    expect(ids.filter((id) => id === 'yandere')).toHaveLength(1)
    // Off by default like every other extra source; r34/dan are the only
    // pre-checked pills.
    expect(pill!.checked).toBe(false)
  })

  it('sits with the boorus, not with the comics sources', () => {
    const yandere = ids.indexOf('yandere')
    const e621 = ids.indexOf('e621')
    const jr = ids.indexOf('jr')
    const nh = ids.indexOf('nhentai')
    const hc = ids.indexOf('hentaichan')

    expect(yandere).toBeGreaterThan(e621)
    expect(yandere).toBeLessThan(jr)
    // The comics pair stays adjacent to each other, and yande.re is not inside it.
    expect(hc - nh).toBe(1)
    expect(yandere).not.toBe(nh)
    expect(yandere).not.toBe(hc)
  })

  it('has both label maps wired, so a card prints Yande.re and not the token', () => {
    expect(SITE_LABELS['yandere']).toBe('Yande.re')
    expect(SOURCE_LABELS['yandere']).toBe('Yan')
  })
})
