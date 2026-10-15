import { vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'

import MasonryWall from '../components/masonry-wall.vue'

/* ═══════════════════════════════════════════════════════════════
 * Shared scaffolding for the `masonry-wall layout="grid-span"` suites.
 *
 * NOT A SUITE: `vitest.config.ts` collects only `*.test` / `*.spec`, so this
 * plain module is never run as tests. It exists because the tile stub, the
 * settable wall width and the measured-corpus constant pushed
 * `MasonryWallGridSpan.test.ts` past the 250-line ceiling — the same reason
 * `galleryWallFixture.ts` and `wallDensityFixture.ts` exist.
 *
 * masonry-wall `layout="grid-span"` — the replacement gallery's mode.
 *
 * Why a second mode exists: four dead gallery generations all shipped
 * column-grouped DOM, so Tab / `j` / screen readers walked one column to
 * the bottom (567-node stride at 1440px, measured) before reaching the
 * next one. `rowMajor: true` did NOT fix it — it only changed VISUAL
 * placement, because the template iterated `columns` outer / `column`
 * inner. `grid-span` is the only layout in this component that can make
 * document order equal item order: one flat grid container, every tile a
 * direct child, `grid-auto-flow: row` and NO `dense` (dense would walk
 * the cursor backwards, which re-introduces the visual/DOM divergence).
 *
 * Height is therefore DETERMINISTIC from arithmetic — no DOM measuring —
 * which is the precondition that makes `content-visibility: auto` safe
 * here and illegal in `column` mode (that mode picks the shortest column
 * via getBoundingClientRect().height; a skipped element reports a false
 * height and the wall height jumps on scroll).
 *
 * The arithmetic is pure and lives in `masonryWallLayout.ts`, so it is
 * tested without mounting anything — `MasonryWallGridSpan.test.ts`. The
 * mounted contracts are `MasonryWallGridSpanMode.test.ts` (the new mode)
 * and `MasonryWallColumnMode.test.ts` (the legacy mode that five
 * production consumers render against). The traps the arithmetic encodes
 * are real: gap-inclusive row height, `floor` not `round` in the ceiling,
 * `NaN` slipping through a `> 0` guard, density target ≠ track width.
 * ═══════════════════════════════════════════════════════════════ */

export interface Tile {
  id: string
  /** Aspect ratio exactly as the DB stores it — `0` for videos. */
  ar: number
}

/** `mount()` on a generic SFC erases `T` to `unknown`, so narrow explicitly. */
export const ASPECT_OF = (item: unknown): number => (item as Tile).ar

/** Measured corpus shape: 6 columns at 1440px for a 220px density target. */
export const AT_1440 = { width: 1440, gap: 12, target: 220, columns: 6, colWidth: 230 }

export function stubWallWidth(width: number): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width,
    height: 0,
    top: 0,
    left: 0,
    right: width,
    bottom: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect)
}

export async function flush(times = 14): Promise<void> {
  for (let i = 0; i < times; i++) await nextTick()
}

export async function mountGridSpan(
  tiles: Tile[],
  extra: Record<string, unknown> = {},
): Promise<VueWrapper> {
  const w = mount(MasonryWall, {
    props: {
      items: tiles,
      columnWidth: 220,
      gap: 12,
      layout: 'grid-span',
      aspectOf: ASPECT_OF,
      ...extra,
    },
    slots: { default: '<div class="cell">{{ params.item.id }}</div>' },
    attachTo: document.body,
  })
  await flush()
  return w
}

/** The teardown every suite in this family registers as its `afterEach`. */
export function disarmWall(): void {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
}