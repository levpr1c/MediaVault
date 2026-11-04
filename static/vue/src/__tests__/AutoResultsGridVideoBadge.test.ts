import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import AutoResultsGrid from '../content-mgmt/components/tagfetch/AutoResultsGrid.vue'
import type { AutoResultItem } from '../content-mgmt/components/tagfetch/auto-types'

/* ═══════════════════════════════════════════════════════════════
 * AutoResultsGrid photo-first cards + shared VideoBadge (task 23).
 *
 * Live proof of the results grid is impossible in this environment:
 * useAutoScan never populates `results` client-side and the sandbox
 * blocks the upstream sites (_check_internet 503s every scan), so the
 * badge-on-video-result acceptance is proven here at component level
 * with mocked results (sanctioned fallback per plan MUST DO #3).
 *
 * happy-dom does NOT inject scoped styles → layout/CSS contract is
 * asserted against the SFC source; behavior via real mount.
 * Real masonry-wall throws unhandled rejections in happy-dom →
 * slot-rendering stub (TagManagerPageSize.test.ts recipe).
 * ═══════════════════════════════════════════════════════════════ */

const SFC_SOURCE = readFileSync(
  join(process.cwd(), 'src/content-mgmt/components/tagfetch/AutoResultsGrid.vue'),
  'utf8',
)

/** The one chip recipe: `.cm-chip` in the build's global stylesheet. */
const SHARED_CHIP_CSS = (() => {
  const css = readFileSync(join(process.cwd(), 'src/content-mgmt/style.css'), 'utf8')
  const m = css.match(/\.cm-chip\s*\{([^}]*)\}/)
  return m ? m[1]!.replace(/\s+/g, ' ') : ''
})()

/** Extract a CSS rule block body by selector from the SFC source. */
function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1].replace(/\s+/g, ' ') : ''
}

const MasonryWallStub = {
  name: 'MasonryWall',
  props: { items: { type: Array, required: true } },
  template: '<div class="masonry-stub"><template v-for="(it, i) in items" :key="i"><slot :item="it" /></template></div>',
}

function makeItem(partial: Partial<AutoResultItem>): AutoResultItem {
  return {
    filename: 'file.jpg',
    rel_path: 'file.jpg',
    file_path: '/media/file.jpg',
    status: 'ok',
    ...partial,
  }
}

function mountGrid(results: AutoResultItem[]): VueWrapper {
  return mount(AutoResultsGrid, {
    props: { results },
    global: { plugins: [i18n], stubs: { MasonryWall: MasonryWallStub } },
    attachTo: document.body,
  })
}

describe('AutoResultsGrid — photo-first cards + VideoBadge', () => {
  it('video result with thumbnail shows img + play-triangle badge top-right', () => {
    const w = mountGrid([
      makeItem({
        filename: 'clip.mp4',
        rel_path: 'clip.mp4',
        is_video: true,
        thumbUrl: '/api/thumbnail?path=clip.mp4',
      }),
    ])

    const thumb = w.find('.arg-thumb')
    expect(thumb.exists()).toBe(true)
    expect(thumb.find('img.arg-thumb-img').exists()).toBe(true)

    const badge = thumb.find('.cs-vid-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.find('polygon').attributes('points')).toBe('5,3 19,12 5,21')
    w.unmount()
  })

  it('video result without thumbnail keeps placeholder + still shows the badge', () => {
    const w = mountGrid([makeItem({ filename: 'clip.webm', rel_path: 'c.webm', is_video: true })])
    expect(w.find('.arg-thumb-placeholder').exists()).toBe(true)
    expect(w.find('.arg-thumb-placeholder .arg-thumb-icon').exists()).toBe(true)
    expect(w.find('.cs-vid-badge').exists()).toBe(true)
    w.unmount()
  })

  it('non-video result renders no video badge', () => {
    const w = mountGrid([makeItem({ thumbUrl: '/api/thumbnail?path=file.jpg' })])
    expect(w.find('.arg-thumb-img').exists()).toBe(true)
    expect(w.find('.cs-vid-badge').exists()).toBe(false)
    w.unmount()
  })

  it('skeleton pulses until img @load, then hides (v-show)', async () => {
    const w = mountGrid([makeItem({ thumbUrl: '/api/thumbnail?path=file.jpg' })])
    const skeleton = w.find('.arg-thumb-skeleton')
    expect(skeleton.exists()).toBe(true)
    expect(skeleton.isVisible()).toBe(true)

    await w.find('img.arg-thumb-img').trigger('load')
    expect(w.find('.arg-thumb-skeleton').isVisible()).toBe(false)
    w.unmount()
  })

  it('img @error also settles the skeleton (no infinite pulse on broken thumbs)', async () => {
    const w = mountGrid([makeItem({ thumbUrl: '/api/thumbnail?path=broken.jpg' })])
    await w.find('img.arg-thumb-img').trigger('error')
    expect(w.find('.arg-thumb-skeleton').isVisible()).toBe(false)
    w.unmount()
  })

  it('CSS contract: natural-aspect photo-first thumb + radii scale', () => {
    // Photo-first: no forced aspect ratio, natural height, fade-in on load.
    const thumb = cssBlock('.arg-thumb')
    expect(thumb).not.toContain('aspect-ratio')
    expect(thumb).toContain('min-height: 120px')

    const img = cssBlock('.arg-thumb-img')
    expect(img).toContain('width: 100%')
    expect(img).toContain('height: auto')
    expect(img).not.toContain('object-fit')

    // Skeleton pulse recipe (task-8 pattern).
    const skel = cssBlock('.arg-thumb-skeleton')
    expect(skel).toContain('position: absolute')
    expect(skel).toContain('inset: 0')
    expect(skel).toContain('animation: arg-thumb-pulse 1.6s ease-in-out infinite')

    // Radii scale: the chip recipe is the build-wide `.cm-chip` primitive in
    // `content-mgmt/style.css` (this grid's own `.arg-chip` copy is gone), and
    // its radius is the named chip tier. Status badge sits top-LEFT (video
    // badge owns top-right).
    expect(SHARED_CHIP_CSS).toMatch(/border-radius:\s*(6px|var\(--radius-chip\))/)
    const badgeCss = cssBlock('.arg-badge')
    expect(badgeCss).toContain('top: 6px')
    expect(badgeCss).toContain('left: 6px')
    expect(badgeCss).not.toContain('right:')
  })
})
