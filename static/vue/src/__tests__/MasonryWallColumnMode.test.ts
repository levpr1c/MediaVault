import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  AT_1440,
  disarmWall,
  mountGridSpan,
  stubWallWidth,
} from './masonryWallSpanFixture'

/* masonry-wall `layout="column"` — the LEGACY mode, untouched.
 *
 * Five production consumers render against its per-column wrappers and its
 * variable-height packing, so every assertion in this file is a regression
 * guard on the NEW `grid-span` mode rather than a description of column mode
 * itself. The specific reasons the new mode cannot absorb these: AutoResultsGrid
 * cards have `height: auto`, so flattening them into a CSS grid would make every
 * tile in a row as tall as its tallest sibling (a visible regression), and
 * column mode picks the shortest column by MEASURING it — which is why
 * `content-visibility: auto` stays illegal here.
 *
 * Full rationale for the second mode existing at all is in
 * `masonryWallSpanFixture.ts`. The new mode's own mounted contract is
 * `MasonryWallGridSpanMode.test.ts`; the arithmetic both modes share is
 * `MasonryWallGridSpan.test.ts`.
 */

afterEach(disarmWall)

describe('masonry-wall — column mode is untouched (5 production consumers)', () => {
  it('keeps the exact legacy wall style string', async () => {
 const w = await mountGridSpan([{ id: 'a', ar: 0.6 }], { layout: 'column', gap: 12 })
 const style = w.find('.masonry-wall').attributes('style') ?? ''
 // Byte-identical to the pre-change inline object: flex row + gap only.
 expect(style.replace(/\s+/g, ' ').trim()).toBe('display: flex; gap: 12px;')
 w.unmount()
  })

  it('keeps per-column wrappers and column-major DOM for column-major mode', async () => {
 stubWallWidth(AT_1440.width)
 const tiles = Array.from({ length: 12 }, (_, i) => ({ id: String.fromCharCode(97 + i), ar: 0.7 }))
 const w = await mountGridSpan(tiles, { layout: 'column' })

 expect(w.findAll('.masonry-column')).toHaveLength(6)
    // Every tile stays NESTED in a per-column wrapper: the structure all five
 // production consumers render against, so it must not regress.
 expect(
   w.findAll('.masonry-item').every(i =>
     i.element.parentElement?.classList.contains('masonry-column'),
   ),
 ).toBe(true)
 const wallStyle = w.find('.masonry-wall').attributes('style') ?? ''
 expect(wallStyle).toContain('display: flex')
 expect(wallStyle).not.toContain('grid-auto-rows')
 expect(wallStyle).not.toContain('grid-auto-flow')
 w.unmount()
  })

  it('keeps legacy rowMajor on per-column wrappers (variable-height cards)', async () => {
 stubWallWidth(AT_1440.width)
 // AutoResultsGrid's `.arg-thumb-img { height: auto }` means its cards have
 // DIFFERENT heights and rely on masonry packing. Flattening them into a
 // CSS grid would make every tile in a row as tall as its tallest sibling,
 // which is a visible regression — so legacy rowMajor keeps its wrappers
 // and only the new opt-in mode carries row-major DOM order.
 const tiles = Array.from({ length: 9 }, (_, i) => ({ id: String.fromCharCode(97 + i), ar: 0.7 }))
 const w = await mountGridSpan(tiles, { layout: 'column', rowMajor: true })

 expect(w.findAll('.masonry-column').length).toBeGreaterThanOrEqual(3)
 expect(w.findAll('.masonry-item')).toHaveLength(9)
 expect(w.findAll('.masonry-column')[0]!.findAll('.cell')[0]!.text()).toBe('a')
 expect(w.findAll('.masonry-column')[1]!.findAll('.cell')[0]!.text()).toBe('b')
 w.unmount()
  })

  it('does not read window.innerWidth in any mode', async () => {
 stubWallWidth(AT_1440.width)
 for (const layout of ['column', 'grid-span']) {
   const w = await mountGridSpan([{ id: 'a', ar: 0.7 }], { layout })
   const style = w.find('.masonry-wall').attributes('style') ?? ''
   expect(style).not.toContain('innerWidth')
   w.unmount()
 }
  })
  it('does not read window.innerWidth in any mode', async () => {
    stubWallWidth(AT_1440.width)
    for (const layout of ['column', 'grid-span']) {
      const w = await mountGridSpan([{ id: 'a', ar: 0.7 }], { layout })
      const style = w.find('.masonry-wall').attributes('style') ?? ''
      expect(style).not.toContain('innerWidth')
      w.unmount()
    }
  })

  it('pins the per-column wrapper style the five consumers lay out against', async () => {
    stubWallWidth(AT_1440.width)
    const tiles = Array.from({ length: 6 }, (_, i) => ({ id: String.fromCharCode(97 + i), ar: 0.7 }))
    const w = await mountGridSpan(tiles, { layout: 'column', gap: 12, columnWidth: 230 })
    const wrapper = w.find('.masonry-column').attributes('style') ?? ''

    // Every declaration here is load-bearing: `flex-grow: 1` + `min-width: 0`
    // make the columns share the wall, `height: max-content` is what makes
    // the shortest-column measurement meaningful, and `gap` is the item gap.
    for (const decl of [
      'display: flex',
      'flex-basis: 230px',
      'flex-direction: column',
      'flex-grow: 1',
      'gap: 12px',
      'height: max-content',
      'min-width: 0',
    ]) {
      expect(wrapper).toContain(decl)
    }
    // `content-visibility: auto` is grid-span ONLY: a skipped element reports a
    // false height, so column mode's balancer would read garbage.
    expect(wrapper).not.toContain('content-visibility')
    expect(wrapper).not.toContain('grid-row')
    w.unmount()
  })

  it('still places column-major items by MEASURED height, not round-robin', async () => {
    // Round-robin `i % cols` is the defect the new mode exists to remove, but
    // column mode is NOT being converted — it must keep balancing by height.
    // Column 1 is stubbed shortest, so a measured balancer sends every item
    // there; a round-robin placer would spread them 0,1,2,0,1,2 instead.
    stubWallWidth(AT_1440.width)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const idx = (this as HTMLElement).dataset?.index
      const height = idx === '1' ? 1 : 5000
      const width = idx === undefined ? AT_1440.width : AT_1440.width / 6
      return {
        width, height, top: 0, left: 0, right: width, bottom: height,
        x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect
    })

    const tiles = Array.from({ length: 6 }, (_, i) => ({ id: String.fromCharCode(97 + i), ar: 0.7 }))
    const w = await mountGridSpan(tiles, { layout: 'column', rowMajor: false, rowUnit: 20 })

    const perColumn = w.findAll('.masonry-column').map(col => col.findAll('.cell').length)
    expect(perColumn[1]).toBe(tiles.length)
    expect(perColumn.filter(n => n > 0)).toHaveLength(1)
    w.unmount()
  })
})

describe('masonry-wall — production consumers are pinned to a mode', () => {
  // Read off disk, not `?raw`: the CSS plugin intercepts `?raw` on `.css`, and
  // these are `.vue` sources read for a `layout` prop either way. A silent
  // `layout="grid-span"` on a content-mgmt consumer would be an invisible
  // layout change — the component is shared, the opt-in is not.
  const COLUMN_CONSUMERS = [
    'src/content-mgmt/components/tabs/FilesTab.vue',
    'src/content-mgmt/components/tabs/ComicsTaggerTab.vue',
    'src/content-mgmt/components/tagfetch/AutoResultsGrid.vue',
    'src/content-mgmt/views/ComicsEditorView.vue',
    'src/mediavault/components/ContentSearchResults.vue',
  ]

  it.each(COLUMN_CONSUMERS)('%s requests no layout, so it stays on column mode', rel => {
    const src = readFileSync(join(process.cwd(), rel), 'utf8')
    const usage = [...src.matchAll(/<\s*MasonryWall\b([\s\S]*?)\/?>/g)]
    expect(usage.length).toBeGreaterThan(0)
    for (const [, attrs] of usage) {
      expect(attrs).not.toMatch(/(?:^|\s)(?::|v-bind:)?layout\b/)
    }
  })

  it('NO production consumer opts into grid-span — the gallery wall stopped using MasonryWall', () => {
    // Was: a single-file check that `GalleryWall.vue` asked for `grid-span`.
    // That consumer is gone — `views/gallery/ui/GalleryGrid.vue` is the wall now
    // and it renders a positioned stack from `core/layout/masonry.ts`, never
    // `masonry-wall.vue`. So `grid-span` currently has ZERO consumers.
    //
    // The single-file form would have been vacuous here (a missing file is not a
    // violation of "the gallery is the only opt-in"), so the check is
    // WHOLE-TREE and NEGATIVE instead: scan every `.vue` under `src/` and assert
    // none of them mounts `<MasonryWall layout="grid-span"`. That is strictly
    // stronger than the old row — the old one could not see a content-mgmt file
    // quietly opting in, and this one can — and it keeps the ORIGINAL intent
    // ("the opt-in is the gallery's alone") true in its new form.
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(path)
          continue
        }
        if (!entry.name.endsWith('.vue')) continue
        const src = readFileSync(path, 'utf8')
        if (/<\s*MasonryWall[\s\S]*?layout="grid-span"/.test(src)) {
          offenders.push(path.replace(`${process.cwd()}/`, ''))
        }
      }
    }
    walk(join(process.cwd(), 'src'))

    expect(
      offenders,
      'grid-span is gallery-only; a content-mgmt opt-in is an invisible layout change',
    ).toEqual([])
  })
})
