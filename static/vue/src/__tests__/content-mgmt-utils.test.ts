import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { esc, errorText, hexToRgba, notify, readApiError } from '../content-mgmt/utils'

/* ═══════════════════════════════════════════════════════════════
 * utils.ts content-mgmt — все экспортированные чистые функции:
 * happy path + краевые случаи (пустой/кривой ввод).
 * ═══════════════════════════════════════════════════════════════ */

describe('hexToRgba', () => {
  it('#rrggbb → rgba(r,g,b,alpha)', () => {
    expect(hexToRgba('#ff9800', 0.14)).toBe('rgba(255,152,0,0.14)')
    expect(hexToRgba('#000000', 1)).toBe('rgba(0,0,0,1)')
    expect(hexToRgba('#FFFFFF', 0)).toBe('rgba(255,255,255,0)')
  })

  it('работает без решётки', () => {
    expect(hexToRgba('ff9800', 0.5)).toBe('rgba(255,152,0,0.5)')
  })

  it('3-символьный шорткат разворачивается в 6', () => {
    expect(hexToRgba('#f0a', 0.25)).toBe('rgba(255,0,170,0.25)')
    expect(hexToRgba('#fff', 1)).toBe('rgba(255,255,255,1)')
  })

  it('мусорный ввод → серый fallback rgba(128,128,128,alpha)', () => {
    expect(hexToRgba('nothex', 0.3)).toBe('rgba(128,128,128,0.3)')
    expect(hexToRgba('#12345', 0.9)).toBe('rgba(128,128,128,0.9)')
    expect(hexToRgba('', 0.2)).toBe('rgba(128,128,128,0.2)')
    expect(hexToRgba('#gggggg', 0.4)).toBe('rgba(128,128,128,0.4)')
  })
})

describe('esc', () => {
  it('экранирует все пять спецсимволов', () => {
    expect(esc(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;')
  })

  it('пустая строка и строка без спецсимволов проходят как есть', () => {
    expect(esc('')).toBe('')
    expect(esc('plain text 123')).toBe('plain text 123')
  })

  it('последовательные замены не портят уже экранированное (amp — первым)', () => {
    expect(esc('&lt;')).toBe('&amp;lt;')
  })
})

describe('notify', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).Shared
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleSpy.mockRestore()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).Shared
  })

  it('через window.Shared.notify, если он есть', () => {
    const sharedNotify = vi.fn()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).Shared = { notify: sharedNotify }

    notify('hello', 'success')

    expect(sharedNotify).toHaveBeenCalledWith('hello', 'success')
    expect(consoleSpy).not.toHaveBeenCalled()
  })

  it('fallback → console.log с префиксом content-mgmt:<type>', () => {
    notify('boom', 'error')

    expect(consoleSpy).toHaveBeenCalledWith('[content-mgmt:error] boom')
  })

  it('дефолтный тип — info; отсутствие Shared.notify в объекте тоже даёт fallback', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).Shared = {}

    notify('msg')

    expect(consoleSpy).toHaveBeenCalledWith('[content-mgmt:info] msg')
  })
})

describe('errorText', () => {
  it('Error → message', () => {
    expect(errorText(new Error('kaboom'))).toBe('kaboom')
  })

  it('не-Error значения стрингифицируются', () => {
    expect(errorText('plain')).toBe('plain')
    expect(errorText(404)).toBe('404')
    expect(errorText(null)).toBe('null')
    expect(errorText(undefined)).toBe('undefined')
  })
})

describe('readApiError', () => {
  it('JSON с error → текст error', async () => {
    const resp = new Response(JSON.stringify({ error: 'alias exists' }), { status: 409 })
    await expect(readApiError(resp, 'fallback')).resolves.toBe('alias exists')
  })

  it('JSON с message (без error) → текст message', async () => {
    const resp = new Response(JSON.stringify({ message: 'broken' }), { status: 500 })
    await expect(readApiError(resp, 'fallback')).resolves.toBe('broken')
  })

  it('JSON без обоих полей → fallback', async () => {
    const resp = new Response(JSON.stringify({ detail: 'x' }), { status: 400 })
    await expect(readApiError(resp, 'fallback')).resolves.toBe('fallback')
  })

  it('не-JSON тело → fallback', async () => {
    const resp = new Response('<html>502</html>', { status: 502 })
    await expect(readApiError(resp, 'Bad Gateway')).resolves.toBe('Bad Gateway')
  })

  it('error приоритетнее message', async () => {
    const resp = new Response(JSON.stringify({ error: 'E', message: 'M' }), { status: 400 })
    await expect(readApiError(resp, 'fallback')).resolves.toBe('E')
  })
})
