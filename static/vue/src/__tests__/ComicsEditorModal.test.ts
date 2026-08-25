import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import i18n from '../i18n'
import ComicsEditorView from '../content-mgmt/views/ComicsEditorView.vue'
import { useComicsStore } from '../content-mgmt/stores/useComicsStore'

/* ═══════════════════════════════════════════════════════════════
 * ComicsEditorView — EDIT MODAL (A-base): открытие по карандашу,
 * вертикальный filmstrip справа (строки .pfs-row: миниатюра + имя +
 * страница), счётчик страниц, split-кнопка и сохранение через
 * store.update с полным упорядоченным списком путей.
 * ═══════════════════════════════════════════════════════════════ */

const comics = [
  {
    id: 1,
    title: 'Comic One',
    cover: 'Comics/One/001.png',
    created_at: '2026-01-01',
    source: 'local',
    page_count: 3,
  },
]

const detail = {
  id: 1,
  title: 'Comic One',
  cover: 'Comics/One/001.png',
  pages: [
    { page_number: 1, path: 'Comics/One/001.png' },
    { page_number: 2, path: 'Comics/One/002.png' },
    { page_number: 3, path: 'Comics/One/003.png' },
  ],
}

function okJson(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function routeFetch(url: string): Response {
  if (url.startsWith('/api/comics/list')) return okJson(comics)
  if (url.startsWith('/api/comics/get')) return okJson(detail)
  if (url.startsWith('/api/gallery')) {
    return okJson({ files: [{ path: 'Gallery/x.png', name: 'x.png' }], total: 1 })
  }
  return okJson({})
}

async function mountWithModal(): Promise<VueWrapper> {
  const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) =>
    Promise.resolve(routeFetch(String(input))),
  )
  vi.stubGlobal('fetch', fetchMock)
  // One shared Pinia: the component and this test must resolve the SAME store.
  const pinia = createPinia()
  setActivePinia(pinia)
  const wrapper = mount(ComicsEditorView, {
    global: { plugins: [i18n, pinia] },
  })
  await flushPromises()

  const editBtn = wrapper.find('.cm-comic-tool')
  await editBtn.trigger('click')
  await flushPromises()
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  // Force prefers-reduced-motion ON → instant modal/filmstrip transitions.
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })))
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('ComicsEditorView — edit modal', () => {
  it('opens via the card edit tool and renders the vertical filmstrip with pages', async () => {
    const wrapper = await mountWithModal()

    const panel = document.body.querySelector('.cmce-panel')
    expect(panel).not.toBeNull()

    const rows = document.body.querySelectorAll('.pfs-row')
    expect(rows).toHaveLength(3)

    const thumbs = document.body.querySelectorAll('.pfs-thumb img')
    expect(thumbs.length).toBeGreaterThan(0)
    const src = thumbs[0]!.getAttribute('src') ?? ''
    expect(src).toMatch(/^\/api\/thumbnail\?path=/)
    expect(new URLSearchParams(src.split('?')[1]).get('path')).toBe('Comics/One/001.png')

    wrapper.unmount()
  })

  it('shows the page counter and a disabled split button without a selected row', async () => {
    const wrapper = await mountWithModal()

    expect(document.body.querySelector('.cmce-count')?.textContent?.trim()).toBe('3')

    const stripBar = document.body.querySelector('.cmce-strip-bar')
    const splitBtn = stripBar?.querySelector('button.action-btn') as HTMLButtonElement | null
    expect(splitBtn).not.toBeNull()
    expect(splitBtn!.disabled).toBe(true)

    wrapper.unmount()
  })

  it('selecting a row arms the split button with the boundary label', async () => {
    const wrapper = await mountWithModal()

    const rows = Array.from(document.body.querySelectorAll('.pfs-row'))
    await (rows[1] as HTMLElement).dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()

    const splitBtn = document.body.querySelector(
      '.cmce-strip-bar button.action-btn',
    ) as HTMLButtonElement | null
    expect(splitBtn).not.toBeNull()
    expect(splitBtn!.disabled).toBe(false)
    expect(splitBtn!.textContent).toContain('Split before page 2')

    wrapper.unmount()
  })

  it('save posts the full ordered paths list through store.update', async () => {
    const wrapper = await mountWithModal()
    const store = useComicsStore()
    const updateSpy = vi.spyOn(store, 'update').mockResolvedValue(undefined)

    const footer = document.body.querySelector('.cmce-footer')!
    const saveBtn = footer.querySelectorAll('button.action-btn')[1] as HTMLButtonElement
    saveBtn.click()
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).toHaveBeenCalledWith({
      id: 1,
      title: 'Comic One',
      paths: ['Comics/One/001.png', 'Comics/One/002.png', 'Comics/One/003.png'],
      cover_path: 'Comics/One/001.png',
    })

    wrapper.unmount()
  })
})
