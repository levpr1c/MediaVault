/**
 * TagFetchJobDock — the one place where work is visible.
 *
 * Two halves, because the dock is both:
 *   · a VIEW over a list of jobs. Two running jobs must BOTH appear (that was the
 *     point of lifting state out of the modes), the × must cancel what the
 *     backend can cancel and merely dismiss what it cannot, and collapsing must
 *     leave the header on screen;
 *   · a READER of the composed list. The retry job comes from
 *     `GET /api/tagfetch/retry/status` through the shared `useUntagged()`, which
 *     is why this suite drives the real dispatch instead of inventing a payload:
 *     if the composition stops working, the dock goes empty and this fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import i18n from '../i18n'
import en from '../i18n/locales/en.json'
import TagFetchJobDock from '../content-mgmt/components/tagfetch/portal/TagFetchJobDock.vue'
import {
  addJob,
  resetTagfetchJobsForTests,
  useTagfetchJobs,
  initTagfetchJobs,
} from '../content-mgmt/composables/useTagfetchJobs'
import { resetUntaggedForTests, useUntagged } from '../content-mgmt/composables/useUntagged'
import { resetIncludeComicsForTests } from '../content-mgmt/components/tagfetch/includeComics'
import { ref } from 'vue'

type Call = { url: string; init?: RequestInit }

let wrapper: VueWrapper | null = null
let calls: Call[] = []

function jsonResponse(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

const RETRY_ACTIVE = {
  task_id: 'task-1',
  scope: 'all',
  status: 'running',
  total: 12,
  done: 3,
  matched: 1,
  still_untagged: 2,
  withheld: 0,
  skipped: 0,
  missing: 0,
  errors: 0,
  current: 'Downloads/a.jpg',
  error: '',
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).startsWith('/api/tagfetch/retry/status')) {
        return jsonResponse({ active: RETRY_ACTIVE, jobs: [RETRY_ACTIVE] })
      }
      if (String(url).startsWith('/api/tagfetch/retry')) {
        return jsonResponse({ ok: true, task_id: 'task-1', total: 12 })
      }
      if (String(url).startsWith('/api/tagfetch/untagged')) {
        return jsonResponse({
          items: [],
          page: 1,
          per_page: 24,
          pages: 1,
          total: 0,
          state: 'all',
          folder: '',
          counts: { all: 0, never_fetched: 0, no_match: 0 },
          folders: [],
        })
      }
      return jsonResponse({})
    }),
  )
}

function mountDock(): VueWrapper {
  const api = useTagfetchJobs()
  const w = mount(TagFetchJobDock, {
    props: { jobs: api.jobs, running: api.running.value },
    global: { plugins: [i18n] },
  })
  wrapper = w
  return w
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  calls = []
  resetIncludeComicsForTests()
  resetUntaggedForTests()
  resetTagfetchJobsForTests()
  stubFetch()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TagFetchJobDock — the view', () => {
  it('shows two running jobs at once, with their own numbers and logs', async () => {
    addJob({
      mode: '04',
      kind: 'scan',
      title: 'Auto-scan · Downloads',
      log: 'tags found 4 · empty 1 · errors 0',
      done: 5,
      total: 20,
      percent: 25,
      status: 'running',
      cancellable: true,
    })
    addJob({
      mode: '03',
      kind: 'retry',
      title: 'Auto-tags · 12 files',
      log: 'matched 1 · missing 2 · errors 0',
      done: 3,
      total: 12,
      percent: 25,
      status: 'running',
      cancellable: false,
    })

    const w = mountDock()
    await flushPromises()

    expect(w.findAll('.tfd-job')).toHaveLength(2)
    expect(w.text()).toContain('Auto-scan · Downloads')
    expect(w.text()).toContain('Auto-tags · 12 files')
    expect(w.find('.tfd-count').text()).toContain('2')
  })

  it('cancel removes a cancellable entry and dismiss explains itself on the others', async () => {
    addJob({
      mode: '02',
      kind: 'iqdb',
      title: 'IQDB · sample_1.jpg',
      log: 'waiting',
      done: 0,
      total: 0,
      percent: null,
      status: 'running',
      cancellable: true,
    })
    addJob({
      mode: '03',
      kind: 'retry',
      title: 'Auto-tags · 5 files',
      log: '',
      done: 0,
      total: 5,
      percent: 0,
      status: 'running',
      cancellable: false,
    })

    const w = mountDock()
    await flushPromises()

    const buttons = w.findAll('.tfd-x')
    expect(buttons).toHaveLength(2)
    // The non-cancellable × says what it really does.
    expect(buttons[1].attributes('title')).toBe(en.cm.tagfetch.portal.dock.dismissHint)

    await buttons[1].trigger('click')
    await flushPromises()
    expect(w.findAll('.tfd-job')).toHaveLength(1)

    await w.find('.tfd-x').trigger('click')
    await flushPromises()
    expect(w.findAll('.tfd-job')).toHaveLength(0)
    expect(w.find('.tfd-empty').exists()).toBe(true)
  })

  it('collapses to its header and keeps the entry count', async () => {
    addJob({
      mode: '04',
      kind: 'scan',
      title: 'Auto-scan · whole library',
      log: '',
      done: 1,
      total: 4,
      percent: 25,
      status: 'running',
      cancellable: true,
    })
    const w = mountDock()
    await flushPromises()

    await w.find('.tfd-toggle').trigger('click')
    await flushPromises()

    expect(w.find('.tfd-body').exists()).toBe(false)
    expect(w.find('.tfd-count').text()).toContain('1')
  })
})

describe('TagFetchJobDock — the composed list', () => {
  it('picks up the retry job from /api/tagfetch/retry/status', async () => {
    const Holder = defineComponent({
      setup() {
        const queue = useUntagged()
        const mediaDir = ref('/media')
        initTagfetchJobs({
          mediaDir,
          t: (key: string, params?: Record<string, number | string>) =>
            (params ? i18n.global.t(key, params) : i18n.global.t(key)),
        })
        return { queue }
      },
      template: '<div />',
    })

    const holder = mount(Holder, { global: { plugins: [i18n] } })
    await flushPromises()

    // Dispatch through the real endpoint, then let the store's sync pick it up.
    await useUntagged().retry({ state: 'all' })
    await flushPromises()

    const retry = useTagfetchJobs().jobs.find((job) => job.kind === 'retry')
    expect(retry, 'the dock must compose the retry job').toBeTruthy()
    expect(retry!.title).toContain('12')
    expect(retry!.cancellable).toBe(false)
    expect(retry!.percent).toBe(25)
    expect(retry!.status).toBe('running')
    holder.unmount()
  })
})
