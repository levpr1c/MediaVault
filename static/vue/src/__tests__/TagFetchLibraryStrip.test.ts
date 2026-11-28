/**
 * TagFetchLibraryStrip — the numbers, their denominator, and the scan line.
 *
 * The defect this suite guards (reported 2026-11-28): the strip printed
 * «938 без тегов · 938 не запрашивали · 0 не найдено» with no denominator while a
 * full library scan was on folder 4 of 1328. The owner read a four-folder
 * snapshot as the whole library. So:
 *
 *   · the denominator is asserted as the rendered sentence, not as a loose digit
 *     — drop `ofTotal` and this fails;
 *   · the scope of the numerator is on the same line and flips with the control
 *     — «без комиксов» / «с комиксами», from the prop, never a literal (second
 *     report: 1688 of 3054 rows are comic pages the queue hides);
 *   · a live scan produces exactly one line, with the scan's own `4 / 1328`;
 *   · an idle scan produces NO line at all, so the note cannot become permanent;
 *   · English parity is asserted on the same strings.
 *
 * happy-dom has no layout: nothing here proves geometry or paint.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import i18n, { loadLocaleMessages } from '../i18n'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'
import TagFetchLibraryStrip from '../content-mgmt/components/tagfetch/portal/TagFetchLibraryStrip.vue'

const COUNTS = { all: 938, never_fetched: 938, no_match: 0 }
const FILES_TOTAL = 2130
const SCAN = { active: true, done: 4, total: 1328 }

let wrapper: VueWrapper | null = null

function mountStrip(props: Record<string, unknown> = {}): VueWrapper {
  const w = mount(TagFetchLibraryStrip, {
    props: { counts: COUNTS, filesTotal: FILES_TOTAL, error: '', includeComics: false, ...props },
    global: { plugins: [i18n] },
  })
  wrapper = w
  return w
}

function fill(template: string, params: Record<string, string | number>): string {
  return Object.entries(params).reduce(
    (acc, [key, value]) => acc.replace(`{${key}}`, String(value)),
    template,
  )
}

beforeEach(async () => {
  // `ru` arrives as a lazy chunk (`i18n/index.ts`), so the assignment only
  // queues the import; without awaiting it the strip would render English.
  i18n.global.locale.value = 'ru'
  await loadLocaleMessages('ru')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('TagFetchLibraryStrip — the denominator', () => {
  it('reads «938 без тегов · из 2130 в базе», one sentence', () => {
    const w = mountStrip()

    const sentence = fill(ru.cm.tagfetch.portal.ofTotal, { n: FILES_TOTAL })
    expect(w.find('.tfl').text()).toContain(sentence)
    // The count and its label are the same cell as the denominator, so the
    // three cannot be separated on screen.
    expect(w.find('.tfl-cell').text()).toContain('938')
    expect(w.find('.tfl-cell').text()).toContain(ru.cm.tagfetch.portal.noTags)
    expect(w.find('.tfl-cell').text()).toContain(sentence)
  })

  it('omits the denominator rather than guessing it, and keeps the counts', () => {
    const w = mountStrip({ filesTotal: null })

    expect(w.find('.tfl-of').exists()).toBe(false)
    expect(w.find('.tfl').text()).not.toContain('в базе')
    expect(w.find('.tfl').text()).toContain('938')
  })

  it('says the same thing in English', () => {
    i18n.global.locale.value = 'en'
    const w = mountStrip()

    expect(w.find('.tfl').text()).toContain(
      fill(en.cm.tagfetch.portal.ofTotal, { n: FILES_TOTAL }),
    )
  })
})

describe('TagFetchLibraryStrip — the comics scope', () => {
  it('names the scope of the numerator: «без комиксов» / «с комиксами»', () => {
    const off = mountStrip()
    expect(off.find('.tfl-cell').text()).toContain(ru.cm.tagfetch.portal.comicsOut)
    expect(off.find('.tfl-cell').text()).not.toContain(ru.cm.tagfetch.portal.comicsIn)
    expect(off.find('.tfl-scope').attributes('aria-pressed')).toBe('false')
    off.unmount()
    wrapper = null

    const on = mountStrip({ includeComics: true })
    expect(on.find('.tfl-cell').text()).toContain(ru.cm.tagfetch.portal.comicsIn)
    expect(on.find('.tfl-cell').text()).not.toContain(ru.cm.tagfetch.portal.comicsOut)
    expect(on.find('.tfl-scope').attributes('aria-pressed')).toBe('true')
  })

  it('keeps the sentence in reading order: count · scope · denominator', () => {
    const w = mountStrip()
    const text = w.find('.tfl-cell').text()

    const count = text.indexOf('938')
    const label = text.indexOf(ru.cm.tagfetch.portal.noTags)
    const scope = text.indexOf(ru.cm.tagfetch.portal.comicsOut)
    const denominator = text.indexOf(fill(ru.cm.tagfetch.portal.ofTotal, { n: FILES_TOTAL }))

    expect(count).toBeGreaterThanOrEqual(0)
    expect(label).toBeGreaterThan(count)
    expect(scope).toBeGreaterThan(label)
    expect(denominator).toBeGreaterThan(scope)
  })

  it('flips the scope when the qualifier is pressed', async () => {
    const w = mountStrip()

    await w.find('.tfl-scope').trigger('click')

    expect(w.emitted('toggleScope')).toHaveLength(1)
  })

  it('says the same thing in English, in both directions', () => {
    i18n.global.locale.value = 'en'
    const off = mountStrip()
    expect(off.find('.tfl-cell').text()).toContain(en.cm.tagfetch.portal.comicsOut)
    off.unmount()
    wrapper = null

    const on = mountStrip({ includeComics: true })
    expect(on.find('.tfl-cell').text()).toContain(en.cm.tagfetch.portal.comicsIn)
  })
})

describe('TagFetchLibraryStrip — the scan line', () => {
  it('draws one line while the library is being scanned, with the scan’s own numbers', () => {
    const w = mountStrip({ scan: SCAN })

    const line = w.find('.tfl-scan')
    expect(line.exists()).toBe(true)
    expect(line.text()).toBe(fill(ru.cm.tagfetch.portal.scanLine, { done: 4, total: 1328 }))
    // The figures themselves, not just the sentence: a template that lost
    // `{done}`/`{total}` would still interpolate a phrase.
    expect(line.text()).toMatch(/4\s*\/\s*1328/)
    expect(line.text()).toContain('папок')
  })

  it('draws no line when the scan is idle', () => {
    for (const scan of [null, undefined, { active: false, done: 1328, total: 1328 }]) {
      const w = mountStrip({ scan })
      expect(w.find('.tfl-scan').exists()).toBe(false)
      expect(w.text()).not.toContain('числа вырастут')
      w.unmount()
      wrapper = null
    }
  })

  it('falls back to a bare note before the scan has listed its folders', () => {
    const w = mountStrip({ scan: { active: true, done: 0, total: 0 } })

    expect(w.find('.tfl-scan').text()).toBe(ru.cm.tagfetch.portal.scanLineOpen)
  })

  it('says the same thing in English', () => {
    i18n.global.locale.value = 'en'
    const w = mountStrip({ scan: SCAN })

    expect(w.find('.tfl-scan').text()).toBe(
      fill(en.cm.tagfetch.portal.scanLine, { done: 4, total: 1328 }),
    )
  })
})
