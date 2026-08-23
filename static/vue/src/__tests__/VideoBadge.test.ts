import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import VideoBadge from '../content-mgmt/components/common/VideoBadge.vue'

/* ═══════════════════════════════════════════════════════════════
 * Shared VideoBadge component (plan task 23): extraction of the
 * cs-vid-badge pattern (mediavault ContentSearchCard.vue markup
 * :144-148 / CSS :248-263) used by BOTH TagManagerView and
 * AutoResultsGrid. 1:1 visual parity is the contract.
 *
 * happy-dom does NOT inject scoped SFC styles → CSS contract is
 * asserted against the SFC source (cssBlock pattern), DOM behavior
 * via real mount.
 * ═══════════════════════════════════════════════════════════════ */

const SFC_SOURCE = readFileSync(
  join(process.cwd(), 'src/content-mgmt/components/common/VideoBadge.vue'),
  'utf8',
)

/** Extract a CSS rule block body by selector from the SFC source. */
function cssBlock(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = SFC_SOURCE.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1].replace(/\s+/g, ' ') : ''
}

describe('VideoBadge (shared cs-vid-badge component)', () => {
  it('renders span.cs-vid-badge with the play-triangle svg 1:1', () => {
    const w = mount(VideoBadge)
    const badge = w.find('.cs-vid-badge')
    expect(badge.exists()).toBe(true)

    const svg = badge.find('svg')
    expect(svg.attributes('width')).toBe('10')
    expect(svg.attributes('height')).toBe('10')
    expect(svg.attributes('viewBox')).toBe('0 0 24 24')
    expect(svg.attributes('fill')).toBe('currentColor')
    expect(svg.find('polygon').attributes('points')).toBe('5,3 19,12 5,21')
  })

  it('keeps the canonical cs-vid-badge CSS block verbatim', () => {
    const css = cssBlock('.cs-vid-badge')
    expect(css).not.toBe('')
    for (const frag of [
      'position: absolute',
      'z-index: 2',
      'top: 6px',
      'right: 6px',
      'width: 20px',
      'height: 20px',
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'border-radius: 4px',
      'backdrop-filter: blur(4px)',
      '-webkit-backdrop-filter: blur(4px)',
      'background: rgba(0, 0, 0, 0.7)',
      'color: #fff',
    ]) {
      expect(css).toContain(frag)
    }
  })
})
