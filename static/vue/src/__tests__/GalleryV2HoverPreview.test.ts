import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GalleryV2View from '../mediavault/views/gallery-v2/GalleryV2View.vue'
import i18n from '../i18n'
import { useGallery, type GalleryItem } from '../mediavault/stores/useGallery'
import { mediaUrlFor } from '../mediavault/components/gallery/useLightboxBridge'

/* W4-1 hover video preview (D-G1-YES): hovering a v2 video card mounts a
 * muted/loop/playsInline <video> (src /api/media) in place of the thumb;
 * leave/unmount tears it down; reduced-motion skips autoplay via the
 * bridge (CSS gate owns the view side — no new JS matchMedia here). */

config.global.plugins = [i18n]

const mockReadShellAuth = vi.hoisted(() => vi.fn())
vi.mock('../mediavault/utils/shellAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mediavault/utils/shellAuth')>()
  return {
    ...actual,
    readShellAuth: mockReadShellAuth,
    canDownloadContentSearch: () => true,
  }
})

const mockFetch = vi.hoisted(() => vi.fn())

/* Стена выровненных рядов меряет себя через clientWidth, а happy-dom раскладку
 * не считает — подменяем (идиома GalleryV2Justified.test.ts). */
const realClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
function stubLayoutWidth(width: number): void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => width,
    configurable: true,
  })
}
function restoreLayoutWidth(): void {
  if (realClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realClientWidth)
}

const VIDEO: GalleryItem = {
  path: 'gallery/w4-clip.mp4',
  name: 'w4-clip.mp4',
  tags: 'cat, photo',
  type: 'video',
  width: 640,
  height: 360,
  mtime: 1700000001,
}
const IMAGE: GalleryItem = {
  path: 'gallery/w4-pic.jpg',
  name: 'w4-pic.jpg',
  tags: 'dog, photo',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000002,
}

async function mountWithItems(rows: GalleryItem[], layout = 'masonry'): Promise<VueWrapper> {
  const w = mount(GalleryV2View, { attachTo: document.body })
  await flushPromises()
  const store = useGallery()
  store.layout = layout as typeof store.layout
  store.items = [...rows]
  store.total = rows.length
  store.pages = 1
  await nextTick()
  await new Promise((r) => setTimeout(r, 260))
  await nextTick()
  return w
}

/* Плитка стены монтирует ОРИГИНАЛ сама, на mouseenter/mouseleave
 * (.gv3-hover в V3Tile), а делегированный мост attachVideoPreview обслуживает
 * только оставшиеся легаси-плитки (.gv2-card/.gv2-bento-card): два превью на
 * одну плитку мешали бы друг другу. Отсюда две разные пары событий. */
function hover(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }))
}

function leave(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, cancelable: true }))
}

function enterTile(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }))
}

function leaveTile(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true, cancelable: true }))
}

beforeEach(() => {
  setActivePinia(createPinia())
  stubLayoutWidth(1200)
  window.history.replaceState({}, '', '/')
  localStorage.clear()
  document.body.innerHTML = ''
  mockReadShellAuth.mockReturnValue({ role: 'admin', permissions: null })
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string) => {
    if (String(url).includes('/api/gallery')) {
      return { ok: true, json: async () => ({ files: [], total: 0, pages: 1 }) }
    }
    return { ok: true, json: async () => ({ ok: true }) }
  })
  vi.stubGlobal('fetch', mockFetch)
  ;(window as unknown as { Lb?: unknown }).Lb = { open: vi.fn() }
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
})

afterEach(() => {
  restoreLayoutWidth()
  delete (window as unknown as { Lb?: unknown }).Lb
  delete (window as unknown as { __lbState?: unknown }).__lbState
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('GalleryV2 hover video preview (W4-1)', () => {
  it('hover over a wall video tile plays muted loop video, leave tears down', async () => {
    const w = await mountWithItems([IMAGE, VIDEO])
    try {
      const tiles = document.body.querySelectorAll('.gv3-tile')
      expect(tiles.length).toBe(2)

      enterTile(tiles[0]!)
      await nextTick()
      /* Покоя нет полного файла: оригинал монтируется ТОЛЬКО на наведении, иначе
       * каждая из 2832 плиток грузила бы свой оригинал. */
      expect(document.body.querySelectorAll('.gv3-tile video')).toHaveLength(0)

      enterTile(tiles[1]!)
      await nextTick()
      const videos = document.body.querySelectorAll('.gv3-tile video')
      expect(videos).toHaveLength(1)
      const video = videos[0] as HTMLVideoElement
      /* Плитка задаёт превью ДЕКЛАРАТИВНО (разметка V3Tile), поэтому контракт
       * проверяем по атрибутам: IDL-свойства muted/loop в happy-dom отражаются
       * не из разметки, а мост (ниже) выставляет их как свойства. */
      expect(video.hasAttribute('muted')).toBe(true)
      expect(video.hasAttribute('loop')).toBe(true)
      expect(video.hasAttribute('playsinline')).toBe(true)
      expect(video.getAttribute('src')).toBe(mediaUrlFor('gallery/w4-clip.mp4'))
      // Mounted in the photo zone, over the thumb (never the meta row).
      expect(video.closest('.gv3-ph')).not.toBeNull()
      expect(video.closest('.gv3-meta')).toBeNull()

      leaveTile(tiles[1]!)
      await nextTick()
      expect(document.body.querySelectorAll('.gv3-tile video')).toHaveLength(0)
    } finally {
      w.unmount()
    }
  })

  it('the wall ships no delegated preview of its own (no double preview)', async () => {
    const w = await mountWithItems([VIDEO])
    try {
      const tile = document.body.querySelector('.gv3-tile')!
      hover(tile)
      enterTile(tile)
      await nextTick()
      /* Ровно ОДИН видеослой: слой плитки (.gv3-full) плюс мост = два, и они
       * дрались бы за один и тот же кадр. */
      expect(document.body.querySelectorAll('.gv3-tile video')).toHaveLength(1)
      expect(document.body.querySelectorAll('.gv-video-preview')).toHaveLength(0)
      expect(document.body.querySelectorAll('video')).toHaveLength(1)
    } finally {
      w.unmount()
    }
  })

  it('hover over a bento video card previews too', async () => {
    const w = await mountWithItems([VIDEO], 'bento')
    try {
      const card = document.body.querySelector('.gv2-bento-card')
      expect(card).not.toBeNull()
      hover(card!)
      await nextTick()
      const videos = document.body.querySelectorAll('.gv2-bento-card video')
      expect(videos).toHaveLength(1)
      expect((videos[0] as HTMLVideoElement).getAttribute('src')).toBe(
        mediaUrlFor('gallery/w4-clip.mp4'),
      )
      expect(videos[0]!.closest('.gv2-bento-ph')).not.toBeNull()
    } finally {
      w.unmount()
    }
  })

  it('unmount tears down an active preview (no orphan player)', async () => {
    const w = await mountWithItems([VIDEO])
    const tile = document.body.querySelector('.gv3-tile')!
    enterTile(tile)
    await nextTick()
    expect(document.body.querySelectorAll('.gv3-tile video')).toHaveLength(1)
    w.unmount()
    expect(document.body.querySelectorAll('video')).toHaveLength(0)
  })
})
