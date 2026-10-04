import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, config, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import V2Card from '../mediavault/views/gallery-v2/V2Card.vue'
import V2BentoCard from '../mediavault/views/gallery-v2/V2BentoCard.vue'
import V2CardSource from '../mediavault/views/gallery-v2/V2Card.vue?raw'
import V2BentoCardSource from '../mediavault/views/gallery-v2/V2BentoCard.vue?raw'
import i18n from '../i18n'
import type { GalleryItem } from '../mediavault/stores/useGallery'
/* Правила оболочки вынесены в gv2Shell.css (нативный <style scoped src>),
 * а Vitest обнуляет css-импорты до ?raw — читаем файл через fs, как уже
 * делает GalleryV2Sidebar.test.ts для V2Sidebar.vue. */
const ShellCss = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/gv2Shell.css'),
  'utf8',
)

/* W5-hover-instant: legacy gallery.js:540-544 image-branch parity with NO
 * blank frame and ZERO animation — hovering a PHOTO card mounts the full
 * /api/media layer HIDDEN over the thumb (the thumb never unmounts); the
 * full image flips to visible INSTANTLY on its own load event (no rAF fade,
 * no CSS transition), so slow networks keep showing the thumb. Leave tears
 * the layer down; a full-load error keeps the thumb and flags the card so
 * later hovers never retry a dead fetch. Video keeps the W4-1 <video>
 * overlay path (bridge, untouched): the card creates no photo layer for
 * video. */

config.global.plugins = [i18n]

const PHOTO: GalleryItem = {
  path: 'gallery/pic.jpg',
  name: 'pic.jpg',
  tags: 'cat, photo',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000001,
}

const GIF: GalleryItem = {
  path: 'gallery/anim.gif',
  name: 'anim.gif',
  tags: 'cat, photo',
  type: 'image',
  width: 100,
  height: 200,
  mtime: 1700000002,
}

const VIDEO: GalleryItem = {
  path: 'gallery/clip.mp4',
  name: 'clip.mp4',
  tags: 'cat, photo',
  type: 'video',
  width: 640,
  height: 360,
  mtime: 1700000003,
}

function fullSrc(path: string): string {
  return '/api/media?path=' + encodeURIComponent(path)
}

function fullOpacity(layer: DOMWrapper<Element>): string {
  return (layer.find('img').element as HTMLElement).style.opacity
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('GalleryV2 hover photo — masonry card (W5-hover-instant)', () => {
  function mountCard(item: GalleryItem): VueWrapper {
    return mount(V2Card, { props: { item, index: 0 }, attachTo: document.body })
  }

  it('hover mounts the full layer HIDDEN — thumb stays mounted until the full load event', async () => {
    const w = mountCard(PHOTO)
    try {
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      expect(layer.exists()).toBe(true)
      const img = layer.find('img')
      expect(img.exists()).toBe(true)
      expect(img.attributes('src')).toBe(fullSrc('gallery/pic.jpg'))
      /* Hidden pre-load: no blank frame on slow networks. */
      expect(fullOpacity(layer)).not.toBe('1')
      /* Thumb underneath is untouched (still the thumbnail builder). */
      const thumb = w.find('.gv2-ph > img')
      expect(thumb.exists()).toBe(true)
      expect(thumb.attributes('src')).toBe(
        '/api/thumbnail?path=' + encodeURIComponent('gallery/pic.jpg'),
      )
    } finally {
      w.unmount()
    }
  })

  it('swap happens on the LOAD event, not on the hover timer — instant, zero animation', async () => {
    const w = mountCard(PHOTO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      /* Hover alone never reveals: still hidden pre-load. */
      expect(fullOpacity(layer)).not.toBe('1')
      /* Load flips it to 1 in the SAME tick — no rAF/timer to wait for. */
      await layer.find('img').trigger('load')
      await nextTick()
      expect(fullOpacity(layer)).toBe('1')
      /* Thumb still mounted underneath (reserve box intact). */
      expect(w.find('.gv2-ph > img').exists()).toBe(true)
    } finally {
      w.unmount()
    }
  })

  it('mouseleave drops the photo layer (thumb shows again)', async () => {
    const w = mountCard(PHOTO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      await layer.find('img').trigger('load')
      await nextTick()
      expect(fullOpacity(layer)).toBe('1')
      await w.find('[data-testid="gv2-card"]').trigger('mouseleave')
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
      expect(w.find('.gv2-ph > img').exists()).toBe(true)
    } finally {
      w.unmount()
    }
  })

  it('hover over a video card creates no photo layer (W4-1 bridge owns video)', async () => {
    const w = mountCard(VIDEO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
      expect(w.find('video').exists()).toBe(false)
    } finally {
      w.unmount()
    }
  })

  it('hover over a GIF card layers the full image hidden, shown instantly on load (legacy image-branch parity)', async () => {
    const w = mountCard(GIF)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      expect(layer.exists()).toBe(true)
      expect(layer.find('img').attributes('src')).toBe(fullSrc('gallery/anim.gif'))
      expect(fullOpacity(layer)).not.toBe('1')
      await layer.find('img').trigger('load')
      await nextTick()
      expect(fullOpacity(layer)).toBe('1')
    } finally {
      w.unmount()
    }
  })

  it('full-load error keeps the thumb (never blank) and later hovers do not retry', async () => {
    const w = mountCard(PHOTO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      expect(layer.exists()).toBe(true)
      await layer.find('img').trigger('error')
      await nextTick()
      /* Thumb kept, layer gone — never a blank frame. */
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
      expect(w.find('.gv2-ph > img').exists()).toBe(true)
      /* Flagged: re-hover mounts nothing (no dead-fetch retry loop). */
      await w.find('[data-testid="gv2-card"]').trigger('mouseleave')
      await nextTick()
      await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
      expect(w.find('.gv2-ph > img').exists()).toBe(true)
    } finally {
      w.unmount()
    }
  })

  it('unmount with an active preview leaves no photo node behind', async () => {
    const w = mountCard(PHOTO)
    await nextTick()
    await w.find('[data-testid="gv2-card"]').trigger('mouseenter')
    await nextTick()
    expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(true)
    w.unmount()
    expect(document.body.querySelector('[data-testid="gv2-photo-preview"]')).toBeNull()
  })
})

describe('GalleryV2 hover photo — bento card (W5-hover-instant)', () => {
  function mountCard(item: GalleryItem): VueWrapper {
    return mount(V2BentoCard, { props: { item }, attachTo: document.body })
  }

  it('hover layers the full image hidden in the zone; load shows it instantly; leave drops it', async () => {
    const w = mountCard(PHOTO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-bento-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      expect(layer.exists()).toBe(true)
      expect(layer.find('img').attributes('src')).toBe(fullSrc('gallery/pic.jpg'))
      expect(layer.element.closest('[data-testid="gv2-bento-ph"]')).not.toBeNull()
      expect(fullOpacity(layer)).not.toBe('1')
      await layer.find('img').trigger('load')
      await nextTick()
      expect(fullOpacity(layer)).toBe('1')
      await w.find('[data-testid="gv2-bento-card"]').trigger('mouseleave')
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
    } finally {
      w.unmount()
    }
  })

  it('hover over a bento video card creates no photo layer', async () => {
    const w = mountCard(VIDEO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-bento-card"]').trigger('mouseenter')
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
    } finally {
      w.unmount()
    }
  })

  it('bento full-load error keeps the thumbs (never blank)', async () => {
    const w = mountCard(PHOTO)
    try {
      await nextTick()
      await w.find('[data-testid="gv2-bento-card"]').trigger('mouseenter')
      await nextTick()
      const layer = w.find('[data-testid="gv2-photo-preview"]')
      await layer.find('img').trigger('error')
      await nextTick()
      expect(w.find('[data-testid="gv2-photo-preview"]').exists()).toBe(false)
      expect(w.find('[data-testid="gv2-bento-main"]').exists()).toBe(true)
    } finally {
      w.unmount()
    }
  })
})

describe('GalleryV2 hover photo — source contract (W5-hover-instant)', () => {
  it('no JS media query in either card (Motion contract)', () => {
    for (const [name, src] of [
      ['V2Card.vue', V2CardSource],
      ['V2BentoCard.vue', V2BentoCardSource],
    ] as const) {
      expect(src, name).not.toContain('matchMedia')
    }
  })

  it('no requestAnimationFrame in either card (the flashfix rAF fade is gone)', () => {
    for (const [name, src] of [
      ['V2Card.vue', V2CardSource],
      ['V2BentoCard.vue', V2BentoCardSource],
    ] as const) {
      expect(src, name).not.toContain('requestAnimationFrame')
      expect(src, name).not.toContain('cancelAnimationFrame')
    }
  })

  it('the full image starts invisible with zero CSS motion declarations (sweep-safe)', () => {
    for (const [name, src] of [
      ['V2Card.vue', V2CardSource],
      ['V2BentoCard.vue', V2BentoCardSource],
    ] as const) {
      /* The reveal is a plain opacity flip on the load event: a live
       * declaration here would trip the Motion exhaustive sweep, so assert
       * its absence. */
      const imgBlock = src.match(/\.gv-photo-preview img\s*\{([^}]*)\}/)?.[1] ?? ''
      expect(imgBlock, name).toContain('opacity: 0')
      expect(imgBlock, name).not.toMatch(/transition\s*:/)
      expect(imgBlock, name).not.toMatch(/animation\s*:/)
    }
  })

  it('the view ONE gate names the shared photo-preview layer', () => {
    expect(ShellCss).toContain('.gv-photo-preview')
  })

  it('the photo layer carries pointer-events none (clicks reach the card)', () => {
    for (const src of [V2CardSource, V2BentoCardSource]) {
      expect(src).toContain('pointer-events: none')
    }
  })
})