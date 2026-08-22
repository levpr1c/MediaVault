import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagCategoriesView from '../content-mgmt/views/TagCategoriesView.vue'

/* ═══════════════════════════════════════════════════════════════
 * /content-mgmt/tag-categories: drop-on-Uncategorized removes a tag
 * from ALL categories (POST /api/categories {action:'remove_tag'}).
 *
 * Contract:
 *  - chips are draggable; dataTransfer carries the tag name;
 *  - ONLY the «Uncategorized» section is a drop target;
 *  - drop → OPTIMISTIC removal from every section listing the tag
 *    (incl. orphan pool), then POST {action:'remove_tag', tag}
 *    (NO category field = remove everywhere);
 *  - success → success notify; failure → error notify + ROLLBACK
 *    to the pre-drop snapshot.
 * ═══════════════════════════════════════════════════════════════ */

const CATEGORIES = {
  categories: [
    { name: 'artist', color: '#ff4444' },
    { name: 'general', color: '#cccccc' },
  ],
  members: {
    artist: ['some_artist'],
    general: ['1girl', 'highres'],
  },
}

const POPULAR = {
  tags: [
    { name: '1girl', count: 50 },
    { name: 'orphan_tag', count: 12 },
    { name: 'some_artist', count: 8 },
    { name: 'lonely_orphan', count: 3 },
  ],
}

function jsonResponse(data: unknown): Response {
  // Deep-clone per call: production resp.json() never shares object identity
  // between calls, and the view mutates members arrays optimistically.
  return { ok: true, json: async () => structuredClone(data) } as unknown as Response
}

interface PostCapture {
  body: string | undefined
  response: Response
}

/** fetch-мок: GET /api/categories|popular_tags → фикстуры; POST /api/categories → capture. */
function installFetchMock(post?: PostCapture): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
    const method = init?.method ?? (typeof url !== 'string' && !(url instanceof URL) ? url.method : 'GET')
    if (u.startsWith('/api/categories') && method === 'POST') {
      if (post) {
        post.body = typeof init?.body === 'string' ? init.body : undefined
        return post.response
      }
      return jsonResponse({ ok: true })
    }
    if (u.startsWith('/api/categories')) return jsonResponse(CATEGORIES)
    if (u.startsWith('/api/popular_tags')) return jsonResponse(POPULAR)
    throw new Error(`unexpected fetch in test: ${u}`)
  }))
}

/** Минимальный DataTransfer-двойник (happy-dom не гарантирует конструктор). */
function fakeDataTransfer(): DataTransfer {
  const store = new Map<string, string>()
  return {
    setData: (type: string, val: string) => void store.set(type, val),
    getData: (type: string) => store.get(type) ?? '',
    effectAllowed: 'all',
    dropEffect: 'none',
  } as unknown as DataTransfer
}

let wrapper: VueWrapper | null = null
const notifySpy = vi.fn()

async function mountCategoriesPage(): Promise<VueWrapper> {
  const w = mount(TagCategoriesView, {
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
  await flushPromises()
  return w
}

/** dragstart на чипе с текстом tag внутри карточки категории catName. */
async function dragChip(tag: string, catName: string): Promise<DataTransfer> {
  const card = wrapper!.findAll('.tc-card').find((c) => c.find('.tc-name').text() === catName)!
  const chip = card.findAll('.tc-chip').find((c) => c.text() === tag)!
  const dt = fakeDataTransfer()
  await chip.trigger('dragstart', { dataTransfer: dt })
  return dt
}

/** dragover+drop того же dataTransfer на секцию uncategorized. */
async function dropOnUncategorized(dt: DataTransfer): Promise<void> {
  const target = wrapper!.findAll('.tc-card')[0]
  expect(target.find('.tc-name').text()).toBe('Uncategorized')
  await target.trigger('dragover', { dataTransfer: dt })
  expect(target.classes()).toContain('tc-card--dropactive')
  await target.trigger('drop', { dataTransfer: dt })
  await flushPromises()
}

beforeEach(() => {
  installFetchMock()
  vi.stubGlobal('Shared', { notify: notifySpy })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  notifySpy.mockClear()
})

describe('TagCategoriesView — drop-to-uncategorize (remove_tag)', () => {
  it('dragstart puts the tag name into dataTransfer text/plain', async () => {
    wrapper = await mountCategoriesPage()
    const dt = await dragChip('some_artist', 'artist')
    expect(dt.getData('text/plain')).toBe('some_artist')
  })

  it('successful drop removes tag from every category optimistically, POSTs remove_tag, notifies success', async () => {
    const post: PostCapture = { body: undefined, response: jsonResponse({ ok: true }) }
    installFetchMock(post)
    wrapper = await mountCategoriesPage()

    const dt = await dragChip('some_artist', 'artist')
    await dropOnUncategorized(dt)

    // Network contract: exact body shape, NO category field.
    expect(post.body).toBeDefined()
    expect(JSON.parse(post.body!)).toEqual({ action: 'remove_tag', tag: 'some_artist' })

    // Optimistic UI: gone from artist…
    const cards = wrapper.findAll('.tc-card')
    const artistChips = cards.find((c) => c.find('.tc-name').text() === 'artist')!.findAll('.tc-chip').map((c) => c.text())
    expect(artistChips).not.toContain('some_artist')
    // …general untouched…
    const generalChips = cards.find((c) => c.find('.tc-name').text() === 'general')!.findAll('.tc-chip').map((c) => c.text())
    expect(generalChips).toEqual(['1girl', 'highres'])
    // …and NOTHING added to the orphan pool (server reconciles on next load).
    const orphans = cards[0].findAll('.tc-chip').map((c) => c.text())
    expect(orphans).toContain('orphan_tag')
    expect(orphans).not.toContain('some_artist')

    expect(notifySpy).toHaveBeenCalledWith(expect.stringContaining('some_artist'), 'success')
  })

  it('failed POST rolls back to snapshot and notifies error', async () => {
    const post: PostCapture = {
      body: undefined,
      response: { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as unknown as Response,
    }
    installFetchMock(post)
    wrapper = await mountCategoriesPage()

    const before = wrapper.findAll('.tc-card').map((c) => ({
      name: c.find('.tc-name').text(),
      chips: c.findAll('.tc-chip').map((x) => x.text()),
      count: c.find('.tc-count').text(),
    }))

    const dt = await dragChip('1girl', 'general')
    await dropOnUncategorized(dt)

    expect(notifySpy).toHaveBeenCalledWith(expect.stringContaining('boom'), 'error')
    // Full rollback: every section identical to the pre-drop snapshot.
    const after = wrapper.findAll('.tc-card').map((c) => ({
      name: c.find('.tc-name').text(),
      chips: c.findAll('.tc-chip').map((x) => x.text()),
      count: c.find('.tc-count').text(),
    }))
    expect(after).toEqual(before)
  })

  it('non-Uncategorized sections are NOT drop targets (no POST fired)', async () => {
    const post: PostCapture = { body: undefined, response: jsonResponse({ ok: true }) }
    installFetchMock(post)
    wrapper = await mountCategoriesPage()

    const general = wrapper.findAll('.tc-card').find((c) => c.find('.tc-name').text() === 'general')!
    const dt = fakeDataTransfer()
    dt.setData('text/plain', '1girl')
    await general.trigger('dragover', { dataTransfer: dt })
    expect(general.classes()).not.toContain('tc-card--dropactive')
    await general.trigger('drop', { dataTransfer: dt })
    await flushPromises()

    expect(post.body).toBeUndefined()
    // Chip stays put.
    expect(general.findAll('.tc-chip').map((c) => c.text())).toContain('1girl')
  })
})
