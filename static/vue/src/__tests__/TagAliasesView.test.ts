import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import i18n from '../i18n'
import TagAliasesView from '../content-mgmt/views/TagAliasesView.vue'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'

/* ═══════════════════════════════════════════════════════════════
 * TagAliasesView — CRUD-поток алиасов поверх /api/tag-aliases.
 * View ходит сырым fetch (без api-модуля) → мокаем глобальный fetch
 * идиомой репозитория: vi.stubGlobal + vi.unstubAllGlobals.
 *
 * Контракт:
 *  - mount → GET /api/tag-aliases, таблица строк;
 *  - add: POST {alias, tag} → очистка инпутов → перезагрузка списка;
 *  - delete: window.confirm → DELETE /api/tag-aliases/{alias} → перезагрузка;
 *  - import: POST /api/tag-aliases/fetch → баннер cm.tagAliases.fetchOk;
 *  - поиск: debounce 300ms → GET ?q=…;
 *  - ошибка загрузки → текст статуса в DOM; ошибка add → Shared.notify('error').
 * ═══════════════════════════════════════════════════════════════ */

interface CapturedCall {
  url: string
  method: string
  body?: string
}

let calls: CapturedCall[] = []
let wrapper: VueWrapper | null = null

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Мок fetch с маршрутизацией по handler'у; каждый вызов пишется в calls. */
function installFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? init.body : undefined
    calls.push({ url, method, body })
    return handler(url, init)
  }))
}

/** Стандартный список алиасов для GET. */
const ROWS = [
  { alias: 'hypno', tag: 'hypnotized', source: 'danbooru' },
  { alias: 'mc', tag: 'mind_control', source: 'manual' },
]

function defaultHandler(url: string, init?: RequestInit): Response {
  const method = (init?.method ?? 'GET').toUpperCase()
  if (method === 'GET' && url.startsWith('/api/tag-aliases')) return jsonResponse(ROWS)
  if (method === 'POST' && url === '/api/tag-aliases') return jsonResponse({ ok: true }, 200)
  if (method === 'DELETE' && url.startsWith('/api/tag-aliases/')) return jsonResponse({ ok: true }, 200)
  if (method === 'POST' && url === '/api/tag-aliases/fetch') return jsonResponse({ inserted: 42, pages: 2 })
  return jsonResponse({ error: 'unexpected' }, 404)
}

async function mountView(): Promise<VueWrapper> {
  const w = mount(TagAliasesView, { global: { plugins: [i18n] } })
  await flushPromises()
  wrapper = w
  return w
}

function buttonByText(w: VueWrapper, text: string): ReturnType<VueWrapper['find']> {
  const btn = w.findAll('button').find((b) => b.text().includes(text))
  if (!btn) throw new Error(`button "${text}" not found`)
  return btn
}

beforeEach(() => {
  calls = []
  i18n.global.locale.value = 'en'
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.useRealTimers()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete (window as any).Shared
  vi.restoreAllMocks()
})

describe('TagAliasesView — список и рендер', () => {
  it('на mount грузит GET /api/tag-aliases и рендерит строки таблицы', async () => {
    installFetch(defaultHandler)
    const w = await mountView()

    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(1)
    expect(calls[0].url).toBe('/api/tag-aliases')

    const rows = w.findAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('hypno')
    expect(rows[0].text()).toContain('hypnotized')
    expect(rows[0].text()).toContain('danbooru')
    expect(rows[1].text()).toContain('mc')
  })

  it('пока список грузится — показывается cm.common.loading', async () => {
    let resolveGet!: (r: Response) => void
    installFetch(() => new Promise<Response>((resolve) => { resolveGet = resolve }))
    const w = mount(TagAliasesView, { global: { plugins: [i18n] } })
    await flushPromises()

    expect(w.text()).toContain(i18n.global.t('cm.common.loading'))
    resolveGet(jsonResponse(ROWS))
    await flushPromises()
    expect(w.findAll('tbody tr')).toHaveLength(2)
  })

  it('пустой список → cm.tagAliases.empty; ошибка загрузки → текст ошибки в DOM', async () => {
    installFetch((url) => (url.includes('/api/tag-aliases') && !url.includes('/fetch')
      ? jsonResponse([])
      : jsonResponse({ error: 'nope' }, 404)))
    const w = await mountView()
    expect(w.text()).toContain(i18n.global.t('cm.tagAliases.empty'))

    // Ошибка: GET отдаёт 500 → loadError со статусом виден, таблицы нет.
    installFetch(() => new Response('server boom', { status: 500 }))
    const wErr = mount(TagAliasesView, { global: { plugins: [i18n] } })
    await flushPromises()
    expect(wErr.text()).toContain('500')
    expect(wErr.find('table').exists()).toBe(false)
    wErr.unmount()
  })
})

describe('TagAliasesView — добавление алиаса', () => {
  it('submit формы → POST /api/tag-aliases с {alias, tag}, инпуты очищаются, список перезагружается', async () => {
    installFetch(defaultHandler)
    const w = await mountView()
    const postCountBefore = calls.filter((c) => c.method === 'POST').length

    const inputs = w.findAll('form input')
    await inputs[0].setValue('hyp')
    await inputs[1].setValue('hypnotized')
    await w.find('form').trigger('submit')
    await flushPromises()

    const posts = calls.filter((c) => c.method === 'POST' && c.url === '/api/tag-aliases')
    expect(posts.length).toBe(postCountBefore + 1)
    expect(JSON.parse(posts[0].body ?? '{}')).toEqual({ alias: 'hyp', tag: 'hypnotized' })

    // Инпуты очищены + перезагрузка списка (второй GET).
    expect((w.findAll('form input')[0].element as HTMLInputElement).value).toBe('')
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2)
  })

  it('пустые поля — POST не отправляется (guard)', async () => {
    installFetch(defaultHandler)
    const w = await mountView()

    await w.find('form').trigger('submit')
    await flushPromises()

    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('ошибка POST → текст из тела ответа уходит в Shared.notify(msg, "error")', async () => {
    const notifyMock = vi.fn()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).Shared = { notify: notifyMock }
    installFetch((url, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'POST' && url === '/api/tag-aliases') return jsonResponse({ error: 'alias already exists' }, 409)
      return jsonResponse(ROWS)
    })
    const w = await mountView()

    const inputs = w.findAll('form input')
    await inputs[0].setValue('dup')
    await inputs[1].setValue('tag')
    await w.find('form').trigger('submit')
    await flushPromises()

    expect(notifyMock).toHaveBeenCalledWith('alias already exists', 'error')
  })
})

describe('TagAliasesView — удаление алиаса', () => {
  it('confirm=true → DELETE /api/tag-aliases/{alias} и перезагрузка списка', async () => {
    // happy-dom не реализует window.confirm — подменяем напрямую.
    const confirmMock = vi.fn(() => true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).confirm = confirmMock
    installFetch(defaultHandler)
    const w = await mountView()

    buttonByText(w, i18n.global.t('cm.common.delete')).trigger('click')
    await flushPromises()

    const del = calls.find((c) => c.method === 'DELETE')
    expect(del).toBeDefined()
    expect(del!.url).toBe('/api/tag-aliases/hypno')
    expect(confirmMock).toHaveBeenCalledWith(`Delete "hypno"?`)
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2)
  })

  it('confirm=false → DELETE не отправляется', async () => {
    const confirmMock = vi.fn(() => false)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(window as any).confirm = confirmMock
    installFetch(defaultHandler)
    const w = await mountView()

    buttonByText(w, i18n.global.t('cm.common.delete')).trigger('click')
    await flushPromises()

    expect(confirmMock).toHaveBeenCalledOnce()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
  })
})

describe('TagAliasesView — импорт с Danbooru и поиск', () => {
  it('Import → POST /api/tag-aliases/fetch → баннер cm.tagAliases.fetchOk с числами', async () => {
    installFetch(defaultHandler)
    const w = await mountView()

    buttonByText(w, i18n.global.t('cm.tagAliases.fetch')).trigger('click')
    await flushPromises()

    const post = calls.find((c) => c.url === '/api/tag-aliases/fetch')
    expect(post).toBeDefined()
    expect(post!.method).toBe('POST')

    // en: "Imported aliases: {n} (pages: {p})"
    expect(w.text()).toContain('Imported aliases: 42')
    expect(w.text()).toContain('(pages: 2)')
  })

  it('поиск дебаунсится на 300ms → GET /api/tag-aliases?q=…', async () => {
    vi.useFakeTimers()
    installFetch(defaultHandler)
    const w = mount(TagAliasesView, { global: { plugins: [i18n] } })
    await flushPromises()
    const getsBefore = calls.filter((c) => c.method === 'GET').length

    const search = w.find('input[type="search"]')
    await search.setValue('hyp')

    // До истечения debounce запросов нет.
    vi.advanceTimersByTime(299)
    await flushPromises()
    expect(calls.filter((c) => c.method === 'GET').length).toBe(getsBefore)

    vi.advanceTimersByTime(1)
    await flushPromises()
    const last = calls[calls.length - 1]
    expect(last.method).toBe('GET')
    expect(last.url).toBe('/api/tag-aliases?q=hyp')
  })
})

describe('TagAliasesView — i18n ключи существуют в en и ru', () => {
  /** Все ключи cm.tagAliases.* + cm.common.*, используемые вьюхой. */
  const USED_KEYS = [
    ['cm', 'tagAliases', 'fetch'],
    ['cm', 'tagAliases', 'fetchOk'],
    ['cm', 'tagAliases', 'aliasPlaceholder'],
    ['cm', 'tagAliases', 'tagPlaceholder'],
    ['cm', 'tagAliases', 'searchPlaceholder'],
    ['cm', 'tagAliases', 'alias'],
    ['cm', 'tagAliases', 'tag'],
    ['cm', 'tagAliases', 'source'],
    ['cm', 'tagAliases', 'empty'],
    ['cm', 'common', 'add'],
    ['cm', 'common', 'delete'],
    ['cm', 'common', 'loading'],
  ]

  function dig(obj: unknown, path: string[]): unknown {
    let cur: unknown = obj
    for (const seg of path) {
      if (typeof cur !== 'object' || cur === null || !(seg in (cur as Record<string, unknown>))) return undefined
      cur = (cur as Record<string, unknown>)[seg]
    }
    return cur
  }

  it('каждый используемый ключ определён в ОБОИХ локалях (симметрия)', () => {
    for (const path of USED_KEYS) {
      expect(dig(en, path), `en: ${path.join('.')} отсутствует`).toBeDefined()
      expect(dig(ru, path), `ru: ${path.join('.')} отсутствует`).toBeDefined()
    }
  })

  it('плейсхолдеры в DOM совпадают со значениями en-локали (ключи реально резолвятся)', async () => {
    installFetch(defaultHandler)
    const w = await mountView()

    expect(w.findAll('form input')[0].attributes('placeholder')).toBe(dig(en, ['cm', 'tagAliases', 'aliasPlaceholder']))
    expect(w.findAll('form input')[1].attributes('placeholder')).toBe(dig(en, ['cm', 'tagAliases', 'tagPlaceholder']))
    expect(w.find('input[type="search"]').attributes('placeholder')).toBe(dig(en, ['cm', 'tagAliases', 'searchPlaceholder']))
    expect(w.text()).toContain(dig(en, ['cm', 'tagAliases', 'alias']))
    expect(w.text()).toContain(dig(en, ['cm', 'common', 'add']))
  })
})
