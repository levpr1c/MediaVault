import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import i18n from '../i18n'
import AppHeader from '../shared/AppHeader.vue'

/* ═══════════════════════════════════════════════════════════════
 * C2: общий хедер MV+CM (shared/AppHeader.vue).
 * 1) Справа ровно 3 кнопки: тема (useThemeWave), язык RU/EN, home → /.
 * 2) Пасхалка книжки: клики 2–4 → spin, 10–12 → fall; сброс по таймауту.
 * 3) --brand из app (mv #6366f1 / cm var(--accent)) + переопределение props.brand.
 * 4) Слоты #nav / #actions рендерятся.
 * 5) toggleLocale пишет localStorage + куку + documentElement.lang + событие.
 * ═══════════════════════════════════════════════════════════════ */

let wrapper: VueWrapper | null = null

function stubMatchMedia(matches: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    () =>
      ({
        matches,
        media: '',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  )
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  stubMatchMedia(false)
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({} as Response)))
  // localStorage в этом vitest-окружении отсутствует — ин-мемори заглушка.
  vi.stubGlobal(
    'localStorage',
    {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(() => null),
      length: 0,
    } as unknown as Storage,
  )
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.documentElement.removeAttribute('style')
  document.documentElement.removeAttribute('lang')
  document.documentElement.removeAttribute('data-theme')
  document.body.innerHTML = ''
})

function mountHeader(props: Record<string, unknown> = {}, slots: Record<string, string> = {}): VueWrapper {
  wrapper = mount(AppHeader, {
    props: { app: 'mv', ...props },
    slots,
    global: { plugins: [i18n] },
  })
  return wrapper
}

describe('AppHeader — 3 кнопки справа', () => {
  it('рендерит тему, язык и home (и только их в .app-actions)', () => {
    const w = mountHeader()
    const actions = w.get('.app-actions')
    // Тема + язык + телефонный триггер группы действий (`⋯`). Триггер в DOM
    // всегда, но на десктопе он `display: none` — телефон без него не открыл бы
    // список действий (см. «ОДНА ФОРМА НА ВСЮ ШАПКУ» в AppHeader.vue).
    expect(actions.findAll('button').length).toBe(3)
    expect(actions.get('button[data-ripple]').attributes('aria-label')).toBe('Theme')
    // Язык: кнопка с locale.toUpperCase() в токене, подпись — для телефонного
    // списка (на десктопе span подписи не виден).
    expect(actions.get('.app-btn-value').text()).toBe('EN')
    // Home: обычная ссылка на корень (не RouterLink)
    expect(actions.find('a[href="/"]').exists()).toBe(true)
    expect(actions.find('[data-testid="header-actions-toggle"]').exists()).toBe(true)
  })

  it('кнопка языка переключает локаль: EN → RU (localStorage + кука + lang + событие)', async () => {
    const langSpy = vi.fn()
    document.addEventListener('languageChanged', langSpy as EventListener)
    const w = mountHeader()
    await w.findAll('button')[1].trigger('click')
    expect(i18n.global.locale.value).toBe('ru')
    expect(document.documentElement.lang).toBe('ru')
    expect(localStorage.setItem).toHaveBeenCalledWith('mediavault_lang', 'ru')
    expect(document.cookie).toContain('mediavault_lang=ru')
    expect(langSpy).toHaveBeenCalledTimes(1)
    expect((langSpy.mock.calls[0][0] as CustomEvent).detail).toEqual({ lang: 'ru' })
    document.removeEventListener('languageChanged', langSpy as EventListener)
  })

  it('кнопка темы пишет data-theme + POST /api/theme (themeWave-фолбэк без view transitions)', async () => {
    const w = mountHeader()
    // useThemeWave биндит клик через watch(btnRef) с пре-флашем —
    // дожидаемся флаша до первого клика (паттерн themeWave.test.ts).
    await nextTick()
    document.documentElement.setAttribute('data-theme', 'light')
    await w.get('button[data-ripple]').trigger('click')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(fetch).toHaveBeenCalledWith('/api/theme', expect.objectContaining({ method: 'POST' }))
  })
})

describe('AppHeader — пасхалка книжки', () => {
  // DOMWrapper кеширует element; после ре-рендера (снятие fx-класса) ссылка
  // может стать stale — иконку пере-запрашиваем на каждой проверке.
  const iconClasses = (w: VueWrapper): string[] => w.get('.app-brand-icon').classes()

  it('клики 2–4 → класс app-brand-fx--spin', async () => {
    const w = mountHeader()
    await w.get('.app-brand').trigger('click') // 1
    expect(iconClasses(w)).not.toContain('app-brand-fx--spin')
    await w.get('.app-brand').trigger('click') // 2
    await w.get('.app-brand').trigger('click') // 3
    expect(iconClasses(w)).toContain('app-brand-fx--spin')
    await w.get('.app-brand').trigger('click') // 4
    expect(iconClasses(w)).toContain('app-brand-fx--spin')
    await w.get('.app-brand').trigger('click') // 5 — вне диапазона, класс снимается
    expect(iconClasses(w)).not.toContain('app-brand-fx--spin')
  })

  it('клики 10–12 → класс app-brand-fx--fall', async () => {
    const w = mountHeader()
    // Снимаем fx-класс после каждого клика — assert один в конце (мешанные
    // trigger+expect+ре-запросы в happy-dom гоняют состояние, тест был flaky).
    const fx: string[] = []
    const snap = () => {
      const c = w.get('.app-brand-icon').classes().filter((x) => x !== 'app-brand-icon')
      fx.push(c.join(',') || '(none)')
    }
    snap()
    for (let i = 0; i < 13; i++) {
      await w.get('.app-brand').trigger('click')
      snap()
    }
    expect(fx[10]).toContain('app-brand-fx--fall')
    expect(fx[11]).toContain('app-brand-fx--fall')
    expect(fx[12]).toContain('app-brand-fx--fall')
    expect(fx[13]).not.toContain('app-brand-fx--fall')
  })

  it('сброс счётчика по таймауту (fake timers): клик → 3с → fx-классов нет', async () => {
    vi.useFakeTimers()
    const w = mountHeader()
    await w.get('.app-brand').trigger('click') // 1
    await w.get('.app-brand').trigger('click') // 2 → spin
    expect(iconClasses(w)).toContain('app-brand-fx--spin')
    vi.advanceTimersByTime(3000)
    // Таймер сбрасывает состояние синхронно; Vue патчит DOM на микротаске.
    await nextTick()
    expect(iconClasses(w)).not.toContain('app-brand-fx--spin')
    await w.get('.app-brand').trigger('click') // счётчик сброшен → снова 1 клик
    expect(iconClasses(w)).not.toContain('app-brand-fx--spin')
    await w.get('.app-brand').trigger('click') // 2 → spin снова
    expect(iconClasses(w)).toContain('app-brand-fx--spin')
  })
})

describe('AppHeader — бренд-цвет', () => {
  it('mv → --brand: #6366f1', () => {
    const w = mountHeader({ app: 'mv' })
    expect(w.get('.app-header').attributes('style')).toContain('--brand: #6366f1')
  })

  it('cm → --brand: var(--accent)', () => {
    const w = mountHeader({ app: 'cm' })
    expect(w.get('.app-header').attributes('style')).toContain('--brand: var(--accent)')
  })

  it('props.brand переопределяет значение app', () => {
    const w = mountHeader({ app: 'mv', brand: '#ff0000' })
    expect(w.get('.app-header').attributes('style')).toContain('--brand: #ff0000')
  })
})

describe('AppHeader — слоты', () => {
  it('#actions рендерится перед стандартными кнопками', () => {
    const w = mountHeader({}, { actions: '<a href="/mediavault/gallery" class="gallery-link">Gallery</a>' })
    const actions = w.get('.app-actions')
    expect(actions.find('a.gallery-link').exists()).toBe(true)
    // Стандартные кнопки на месте
    expect(actions.find('a[href="/"]').exists()).toBe(true)
  })

  it('#nav рендерится между брендом и кнопками', () => {
    const w = mountHeader({}, { nav: '<a href="/tags" class="nav-link">Tags</a>' })
    expect(w.get('.app-nav').find('a.nav-link').exists()).toBe(true)
    expect(w.find('.app-brand').exists()).toBe(true)
    expect(w.find('.app-actions').exists()).toBe(true)
  })
})
