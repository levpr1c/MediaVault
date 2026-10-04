import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import V2Card from '../mediavault/views/gallery-v2/V2Card.vue'
import V2BentoCard from '../mediavault/views/gallery-v2/V2BentoCard.vue'
import {
  getGalleryCatList,
  openGalleryLightbox,
  resetLightboxCategoryCache,
} from '../mediavault/components/gallery/useLightboxBridge'
import { resetDownloadGatesState } from '../mediavault/utils/shellAuth'
import i18n from '../i18n'
import type { GalleryItem } from '../mediavault/stores/useGallery'

/* GAP-1: gallery cards group/color chips from the bridge's cached cat_map.
 * Server colors are deliberately off-palette (#010203/#040506) so a match
 * proves server-verbatim, never the local fallback. Cold cache (no fetch)
 * must render today's flat list: raw CSV order, no inline color style. */

config.global.plugins = [i18n]

const CATS = {
  categories: [
    { name: 'artist', color: '#010203' },
    { name: 'general', color: '#040506' },
  ],
  cat_colors: { artist: '#010203', general: '#040506' },
  cat_map: { picasso: 'artist', sky: 'general' },
}

function item(): GalleryItem {
  return {
    path: 'gallery/cat.jpg',
    name: 'cat.jpg',
    tags: 'sky, picasso, photo',
    type: 'image',
    width: 800,
    height: 600,
    mtime: 1700000001,
  }
}

function stubLbOpen(): ReturnType<typeof vi.fn> {
  const open = vi.fn()
  Object.defineProperty(window, 'Lb', { value: { open }, configurable: true, writable: true })
  return open
}

async function warmCategoryCache(): Promise<void> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => CATS })),
  )
  stubLbOpen()
  const rows = [item()]
  openGalleryLightbox(rows, rows[0]!, { canTag: false, onSearchByTag: () => {} })
  await vi.waitFor(() => {
    expect(getGalleryCatList()).toHaveLength(2)
  })
  await flushPromises()
}

function chipTexts(w: VueWrapper, testid: string, cls: string): string[] {
  return w.findAll(`[data-testid="${testid}"] ${cls}`).map((c) => c.text())
}

beforeEach(() => {
  resetLightboxCategoryCache()
  resetDownloadGatesState()
  document.body.innerHTML = ''
})

afterEach(() => {
  resetLightboxCategoryCache()
  resetDownloadGatesState()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GAP-1 V2Card grouped/colored chips', () => {
  it('warm cache: chips follow server group order with server-verbatim colors', async () => {
    await warmCategoryCache()
    const w = mount(V2Card, { props: { item: item(), index: 0 }, attachTo: document.body })
    await flushPromises()
    // artist picasso first (server order), then general sky, then uncategorized photo.
    expect(chipTexts(w, 'gv2-btags', '.gv2-btag')).toEqual(['picasso', 'sky', 'photo'])
    const chips = w.findAll('[data-testid="gv2-btags"] .gv2-btag')
    expect(chips[0]!.attributes('data-cat')).toBe('artist')
    expect(chips[1]!.attributes('data-cat')).toBe('general')
    expect(chips[2]!.attributes('data-cat')).toBe('uncategorized')
    // Server-verbatim artist color on the chip (never the local fallback).
    expect(chips[0]!.attributes('style') ?? '').toMatch(/1,\s*2,\s*3/)
    expect(chips[1]!.attributes('style') ?? '').toMatch(/4,\s*5,\s*6/)
    w.unmount()
  })

  it('cold cache: flat raw CSV order, no inline color style (silent degrade)', async () => {
    const w = mount(V2Card, { props: { item: item(), index: 0 }, attachTo: document.body })
    await flushPromises()
    expect(chipTexts(w, 'gv2-btags', '.gv2-btag')).toEqual(['sky', 'picasso', 'photo'])
    for (const c of w.findAll('[data-testid="gv2-btags"] .gv2-btag')) {
      expect(c.attributes('style') ?? '').toBe('')
    }
    w.unmount()
  })
})

describe('GAP-1 V2BentoCard grouped/colored chips', () => {
  it('warm cache: chips follow server group order with server-verbatim colors', async () => {
    await warmCategoryCache()
    const w = mount(V2BentoCard, { props: { item: item() }, attachTo: document.body })
    await flushPromises()
    expect(chipTexts(w, 'gv2-bento-btags', '.gv2-bento-chip')).toEqual(['picasso', 'sky'])
    const chips = w.findAll('[data-testid="gv2-bento-btags"] .gv2-bento-chip')
    expect(chips[0]!.attributes('data-cat')).toBe('artist')
    expect(chips[0]!.attributes('style') ?? '').toMatch(/1,\s*2,\s*3/)
    w.unmount()
  })

  it('cold cache: flat raw CSV order, no inline color style (silent degrade)', async () => {
    const w = mount(V2BentoCard, { props: { item: item() }, attachTo: document.body })
    await flushPromises()
    expect(chipTexts(w, 'gv2-bento-btags', '.gv2-bento-chip')).toEqual(['sky', 'picasso'])
    for (const c of w.findAll('[data-testid="gv2-bento-btags"] .gv2-bento-chip')) {
      expect(c.attributes('style') ?? '').toBe('')
    }
    w.unmount()
  })
})
