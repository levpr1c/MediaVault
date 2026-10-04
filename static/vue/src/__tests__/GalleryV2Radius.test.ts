import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import GalleryV2ViewSource from '../mediavault/views/gallery-v2/GalleryV2View.vue?raw'
import V2ToolbarSource from '../mediavault/views/gallery-v2/V2Toolbar.vue?raw'
import V2SidebarSource from '../mediavault/views/gallery-v2/V2Sidebar.vue?raw'
import V2CardSource from '../mediavault/views/gallery-v2/V2Card.vue?raw'
import V2BentoCardSource from '../mediavault/views/gallery-v2/V2BentoCard.vue?raw'
import V2MasonryGridSource from '../mediavault/views/gallery-v2/V2MasonryGrid.vue?raw'
import V2BentoGridSource from '../mediavault/views/gallery-v2/V2BentoGrid.vue?raw'
import V2CmdPaletteSource from '../mediavault/views/gallery-v2/V2CmdPalette.vue?raw'
import V2PaginationSource from '../mediavault/views/gallery-v2/V2Pagination.vue?raw'
/* Правила оболочки вынесены в gv2Shell.css (нативный <style scoped src>),
 * а Vitest обнуляет css-импорты до ?raw — читаем файл через fs, как уже
 * делает GalleryV2Sidebar.test.ts для V2Sidebar.vue. */
const ShellCss = readFileSync(
  join(process.cwd(), 'src/mediavault/views/gallery-v2/gv2Shell.css'),
  'utf8',
)

/* W5-radius-revert: selective revert of the W5-chrome2 10px sweep.
 * 10px survives ONLY on photo cards (B-09 --gv2-card-radius token +
 * skeleton token consumers) and toolbar buttons/pills (.gv2-seg,
 * .gv2-pill, seg buttons, cnt, reopen, dl-btn — user likes them).
 * Everything else is back to pre-sweep values:
 * sidebar 20px / floating toolbar 16px / palette dialog on the card token /
 * inputs 8px / cmdp-item 8px / side-item 6px / scrollbar thumb 8px /
 * empty+error banners 16px / non-toolbar pills + pager + tags/chips 9999px /
 * card badges 4px (v1 FlowTile idiom). Sidebar tag chips are legacy pills
 * (9999px, tags.js chip recipe), exempt from the 10px card/toolbar lock.
 * card badges 4px (v1 FlowTile idiom). Guesses (no pre-sweep source):
 * .gv2-tags 12px (demo scroll-good), .gv2-chrome-btn/.gv2-retry 9999px
 * (pill neighbors), .gv2-cmdp-x 8px (side-clear analog), .gv2-error 16px
 * (empty-banner neighbor). */

const SOURCES: Record<string, string> = {
  'GalleryV2View.vue': GalleryV2ViewSource,
  'gv2Shell.css': ShellCss,
  'V2Toolbar.vue': V2ToolbarSource,
  'V2Sidebar.vue': V2SidebarSource,
  'V2Card.vue': V2CardSource,
  'V2BentoCard.vue': V2BentoCardSource,
  'V2MasonryGrid.vue': V2MasonryGridSource,
  'V2BentoGrid.vue': V2BentoGridSource,
  'V2CmdPalette.vue': V2CmdPaletteSource,
  'V2Pagination.vue': V2PaginationSource,
}

const TOKEN = 'var(--gv2-card-radius, 10px)'
const TOKEN_TOP = `${TOKEN} ${TOKEN} 0 0`

/* Per-file allowlists: bare 10px only where the revert keeps it. */
const ALLOWED: Record<string, Set<string>> = {
  'GalleryV2View.vue': new Set(['20px', '16px', '9999px', '0']),
  'gv2Shell.css': new Set(['20px', '16px', '9999px', '0']),
  'V2Toolbar.vue': new Set(['10px', '50%']),
  'V2Sidebar.vue': new Set(['12px', '8px', '6px', '9999px']),
  'V2Card.vue': new Set([TOKEN, TOKEN_TOP, '4px', '50%', '9999px']),
  'V2BentoCard.vue': new Set([TOKEN, '4px', '50%', '9999px']),
  'V2MasonryGrid.vue': new Set(['16px', '50%', '9999px', TOKEN]),
  'V2BentoGrid.vue': new Set(['16px', '50%', '9999px', TOKEN]),
  'V2CmdPalette.vue': new Set([TOKEN, '8px']),
  'V2Pagination.vue': new Set(['9999px']),
}

function radiiOf(source: string): string[] {
  const out: string[] = []
  const re = /border-radius\s*:\s*([^;]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source)) !== null) out.push(m[1]!.trim().replace(/\s+/g, ' '))
  return out
}

function radiusOf(src: string, selector: string): string | null {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(esc + '[^{]*\\{([^}]*)\\}', 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    const r = m[1]!.match(/border-radius\s*:\s*([^;]+);/)
    if (r) return r[1]!.trim()
  }
  return null
}

describe('GalleryV2Radius — selective revert (10px only cards + toolbar)', () => {
  it('every border-radius declaration is in its file allowlist', () => {
    for (const [name, src] of Object.entries(SOURCES)) {
      for (const v of radiiOf(src)) {
        expect(ALLOWED[name]!.has(v), `${name}: border-radius ${v} not in the allowlist`).toBe(true)
      }
    }
  })

  it('bare 10px survives only in V2Toolbar (buttons/pills user likes)', () => {
    for (const [name, src] of Object.entries(SOURCES)) {
      if (name === 'V2Toolbar.vue') continue
      for (const v of radiiOf(src)) {
        expect(v, `${name}: stray bare 10px ${v}`).not.toBe('10px')
      }
    }
    expect(radiiOf(SOURCES['V2Toolbar.vue']!)).toContain('10px')
  })

  it('key chrome selectors carry their reverted values', () => {
    const cases: Array<[string, string, string]> = [
      ['gv2Shell.css', '.gv2-sidebar', '20px'],
      ['gv2Shell.css', '.gv2-empty', '16px'],
      ['gv2Shell.css', '.gv2-empty-cta', '9999px'],
      ['gv2Shell.css', '.gv2-load-more', '9999px'],
      ['V2CmdPalette.vue', '.gv2-cmdp-dialog', TOKEN],
      ['V2CmdPalette.vue', '.gv2-cmdp-item', '8px'],
      ['V2Sidebar.vue', '.gv2-side-search', '8px'],
      ['V2Sidebar.vue', '.gv2-tagrow', '9999px'],
      ['V2Sidebar.vue', '.gv2-side-item', '6px'],
      ['V2Toolbar.vue', '.gv2-seg', '10px'],
      ['V2Toolbar.vue', '.gv2-pill', '10px'],
      ['V2Pagination.vue', '.gv2-pager-btn', '9999px'],
      ['V2Card.vue', '.gv2-card', TOKEN],
      ['V2BentoCard.vue', '.gv2-bento-card', TOKEN],
    ]
    for (const [name, selector, want] of cases) {
      expect(radiusOf(SOURCES[name]!, selector), `${name} ${selector}`).toBe(want)
    }
  })
})
