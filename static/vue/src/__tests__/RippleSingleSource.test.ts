import { describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'

import { useRipple } from '../shared/fx/ripple'

/* Ripple single-source guard (task 33).
 *
 * `admin/composables/fx/ripple.ts` and `content-mgmt/composables/fx/ripple.ts`
 * were code-identical forks (only comments differed). The project idiom is
 * "don't copy a shared/ helper into a per-SPA folder; fix it in shared/"
 * (precedent: themeWave copies were already consolidated into shared/fx/).
 * This guard pins the consolidation:
 *  - the canonical module lives at src/shared/fx/ripple.ts;
 *  - NO per-SPA fork exists under either composables/fx/;
 *  - both app shells import useRipple from the shared path.
 * The behavioural case below proves the shared module actually ripples —
 * a guard that cannot fire is worse than no guard. */

const SHARED = 'src/shared/fx/ripple.ts'
const ADMIN_FORK = 'src/admin/composables/fx/ripple.ts'
const CM_FORK = 'src/content-mgmt/composables/fx/ripple.ts'

function read(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8')
}

describe('ripple single source (task 33)', () => {
  it('canonical module exists and exports a callable useRipple', () => {
    expect(existsSync(join(process.cwd(), SHARED)), SHARED).toBe(true)
    expect(typeof useRipple).toBe('function')
  })

  it('no per-SPA fork exists under either composables/fx/', () => {
    expect(existsSync(join(process.cwd(), ADMIN_FORK)), ADMIN_FORK).toBe(false)
    expect(existsSync(join(process.cwd(), CM_FORK)), CM_FORK).toBe(false)
  })

  it('both app shells import useRipple from the shared path (quoted literal)', () => {
    for (const shell of ['src/admin/AdminApp.vue', 'src/content-mgmt/ContentMgmtApp.vue']) {
      const code = read(shell)
      expect(code, shell).toContain("'../shared/fx/ripple'")
      expect(code, shell).not.toContain("'./composables/fx/ripple'")
    }
  })

  it('shared useRipple appends .fx-ripple-ink at the click point', async () => {
    // Mounted host: the composable registers onUnmounted, which needs a real
    // setup context (calling it bare prints a Vue warn to stderr).
    const Host = defineComponent({
      setup() {
        const rootRef = ref<HTMLElement | null>(null)
        useRipple(rootRef)
        return () => h('div', { ref: rootRef }, [h('button', { 'data-ripple': '' })])
      },
    })
    const w = mount(Host, { attachTo: document.body })
    // The composable binds on a watcher: flush the ref assignment first.
    await nextTick()
    try {
      const btn = w.find('button').element as HTMLElement
      vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
        width: 100, height: 40, left: 10, top: 20,
        right: 110, bottom: 60, x: 10, y: 20, toJSON: () => ({}),
      })
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 30, clientY: 25 }))
      const ink = btn.querySelector('.fx-ripple-ink') as HTMLElement | null
      expect(ink, 'ink span appended').not.toBeNull()
      expect(ink!.style.getPropertyValue('--x')).toBe('20px')
      expect(ink!.style.getPropertyValue('--y')).toBe('5px')
    } finally {
      w.unmount()
      vi.restoreAllMocks()
    }
  })
})
