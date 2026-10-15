import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Mock } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import AutoResultsGrid from '../content-mgmt/components/tagfetch/AutoResultsGrid.vue'
import type { AutoResultItem } from '../content-mgmt/components/tagfetch/auto-types'

/* ═══════════════════════════════════════════════════════════════
 * AutoResultsGrid → window.Lb payload contract.
 *
 * Regression: the grid used to hand `thumbUrl` to the lightbox as
 * `path`. Lb resolves that field through /api/media?path=, so it
 * requested `/api/media?path=%2Fapi%2Fthumbnail%3F...` — garbage.
 * Result: no full-quality image and an empty tag panel.
 * The grid must pass the media path and opt into the tag panel
 * (mount.ts defaults tagPanel to false).
 * ═══════════════════════════════════════════════════════════════ */

type LbItem = {
  path: string
  name?: string
  width?: number
  height?: number
  tags?: string
  _tagsByCategory?: Record<string, string[]>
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
    file_path: 'file.jpg',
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

type LbOpen = (i: number, d?: LbItem[], o?: unknown) => void
type LbWin = { Lb?: { open: LbOpen } }
const win = window as unknown as LbWin

let open: Mock<LbOpen>

beforeEach(() => {
  open = vi.fn<LbOpen>()
  win.Lb = { open }
})

afterEach(() => {
  delete win.Lb
})

function firstCallItems(): LbItem[] {
  expect(open).toHaveBeenCalledTimes(1)
  return open.mock.calls[0][1] as LbItem[]
}

describe('AutoResultsGrid — lightbox payload', () => {
  it('sends the media path, never the thumbnail URL', async () => {
    const w = mountGrid([
      makeItem({
        file_path: 'Gallery/photo.jpg',
        thumbUrl: '/api/thumbnail?path=Gallery%2Fphoto.jpg',
      }),
    ])

    await w.find('.arg-card').trigger('click')

    const items = firstCallItems()
    expect(items[0].path).toBe('Gallery/photo.jpg')
    expect(items[0].path).not.toContain('/api/thumbnail')
    w.unmount()
  })

  it('opts into the tag panel, which mount.ts defaults to false', async () => {
    const w = mountGrid([makeItem({ file_path: 'a.jpg' })])

    await w.find('.arg-card').trigger('click')

    const opts = open.mock.calls[0][2] as { tagPanel?: boolean } | undefined
    expect(opts?.tagPanel).toBe(true)
    w.unmount()
  })

  it('forwards dimensions and grouped categories so the panel can render', async () => {
    const w = mountGrid([
      makeItem({
        file_path: 'a.jpg',
        width: 1270,
        height: 1366,
        tags_by_category: { general: ['blighthouse'], artist: ['yakumo_yukari'] },
      }),
    ])

    await w.find('.arg-card').trigger('click')

    const items = firstCallItems()
    expect(items[0].width).toBe(1270)
    expect(items[0].height).toBe(1366)
    expect(items[0]._tagsByCategory).toEqual({
      general: ['blighthouse'],
      artist: ['yakumo_yukari'],
    })
    expect(items[0].tags).toContain('blighthouse')
    w.unmount()
  })

  it('covers every result so lightbox paging spans the whole scan', async () => {
    const w = mountGrid([
      makeItem({ rel_path: 'a.jpg', file_path: 'a.jpg' }),
      makeItem({ rel_path: 'b.jpg', file_path: 'b.jpg' }),
      makeItem({ rel_path: 'c.jpg', file_path: 'c.jpg' }),
    ])

    await w.find('.arg-card').trigger('click')

    expect(firstCallItems()).toHaveLength(3)
    w.unmount()
  })
})
