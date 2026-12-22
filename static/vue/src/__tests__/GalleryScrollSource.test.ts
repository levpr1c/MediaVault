/**
 * `scrollSourceOf` — "which box scrolls" now has TWO answers.
 *
 * The phone shell lets the DOCUMENT scroll so Chrome/Safari can retract their
 * toolbar (owner, 2026-12-08: «скроллю страницу галерею, и не убирается нижняя
 * панель… надо, чтобы когда страница закончилась, убиралась панель»). The
 * element walk `scrollParentOf` finds nothing in that layout, so every consumer
 * has to fall back to the window — but through ONE shape, not four branches.
 *
 * happy-dom has no layout engine: this file proves the wiring (which target, which
 * event, which detach), never geometry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { scrollParentOf, scrollSourceOf } from '../mediavault/views/gallery/ui/scroll-container'

const SHELL_SRC = readFileSync(join(process.cwd(), 'src/mediavault/MediaVaultApp.vue'), 'utf8')

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('scrollSourceOf · an element scroller still wins', () => {
  it('reads and listens to the nearest overflow-y ancestor', () => {
    const box = document.createElement('div')
    box.style.overflowY = 'auto'
    const child = document.createElement('div')
    box.appendChild(child)
    document.body.appendChild(box)

    expect(scrollParentOf(child)).toBe(box)
    const source = scrollSourceOf(child)
    expect(source).not.toBeNull()

    box.scrollTop = 40
    expect(source!.scrollTop()).toBe(40)

    let hits = 0
    const detach = source!.subscribe(() => {
      hits += 1
    })
    box.dispatchEvent(new Event('scroll'))
    expect(hits).toBe(1)
    detach()
    box.dispatchEvent(new Event('scroll'))
    expect(hits).toBe(1)
  })
})

describe('scrollSourceOf · the document is the fallback', () => {
  it('answers the window when nothing above is a scroll container', () => {
    expect(scrollParentOf(null)).toBeNull()
    const source = scrollSourceOf(null)
    expect(source).not.toBeNull()
    expect(typeof source!.scrollTop()).toBe('number')
  })

  it('subscribes to window scroll and detaches from it', () => {
    const source = scrollSourceOf(null)
    let hits = 0
    const detach = source!.subscribe(() => {
      hits += 1
    })
    window.dispatchEvent(new Event('scroll'))
    expect(hits).toBe(1)
    detach()
    window.dispatchEvent(new Event('scroll'))
    expect(hits).toBe(1)
  })

  it('reset() moves the viewport, not an element', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    scrollSourceOf(null)!.reset()
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' })
  })
})

describe('the phone shell hands the scroll to the document', () => {
  it('drops `.mv-main` overflow and lets `.mv-shell` follow the visual viewport', () => {
    const phoneBlock = SHELL_SRC.slice(SHELL_SRC.indexOf('@media (max-width: 599.98px)'))
    expect(phoneBlock, 'the phone block is missing').not.toBe('')
    expect(phoneBlock).toContain('overflow-y: visible')
    // `dvh` after `svh`, so the taller live viewport wins where it exists.
    const svh = phoneBlock.indexOf('min-height: 100svh')
    const dvh = phoneBlock.indexOf('min-height: 100dvh')
    expect(svh).toBeGreaterThan(-1)
    expect(dvh).toBeGreaterThan(svh)
  })
})
