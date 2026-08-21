import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ComicPageViewer from '../content-mgmt/components/ComicPageViewer.vue'
import i18n from '../i18n'

/* ═══════════════════════════════════════════════════════════════
 * ComicPageViewer — обёртка над shared/viewer/ComicViewer.vue.
 * Контракт: props {pageUrl?, title?, show?=true}, emit close.
 * pageUrl приходит как /api/media?path=… или /api/thumbnail?path=… —
 * обёртка извлекает path и отдаёт вьюеру страницу {id:0, file_path,
 * page_number:1}, а тот сам строит src=/api/media?path=… и рендерит
 * видео по расширению. DOM обёртки: .cpv-backdrop (click.self → close)
 * → .cpv-panel → .cpv-header (.cpv-title = i18n «Preview» + .cpv-btn--icon
 * с PhX) + .cpv-body с shared-вьюером. show=false ничего не рендерит,
 * Esc закрывает. Teleport → body (проверяем через document.body).
 * ═══════════════════════════════════════════════════════════════ */

function mountViewer(pageUrl?: string, title?: string, show = true): VueWrapper {
  return mount(ComicPageViewer, {
    props: { pageUrl, title, show },
    global: { plugins: [i18n] },
  })
}

afterEach(() => {
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('ComicPageViewer.vue', () => {
  it('рендерит shared ComicViewer: thumbnail-URL маппится в src=/api/media?path=', async () => {
    const wrapper = mountViewer('/api/thumbnail?path=Comics%2FTest%2F01.png', 'Test comic')
    await nextTick()

    // Teleport → body; классы картинки — из shared-вьюера (.cv-*), не обёртки
    const img = document.body.querySelector('.cv-page-img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/api/media?path=Comics%2FTest%2F01.png')

    // шапка обёртки: заголовок превью (i18n cm.tagfetch.preview) + кнопка закрытия
    expect(document.body.querySelector('.cpv-title')?.textContent).toBe('Preview')
    expect(document.body.querySelector('.cpv-btn--icon')).not.toBeNull()

    // клик по подложке (мимо панели, click.self) закрывает
    document.body.querySelector('.cpv-backdrop')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(wrapper.emitted('close')).toBeTruthy()

    wrapper.unmount()
  })

  it('видео-страница (pageUrl .mp4) рендерится как <video controls>', async () => {
    const wrapper = mountViewer('/api/media?path=Comics%2FTest%2Fclip.mp4')
    await nextTick()

    const video = document.body.querySelector('.cv-page-video')
    expect(video).not.toBeNull()
    expect(video?.getAttribute('controls')).toBeDefined()
    expect(video?.getAttribute('preload')).toBe('metadata')
    expect(video?.getAttribute('src')).toBe('/api/media?path=Comics%2FTest%2Fclip.mp4')

    // для видео <img> не рендерится
    expect(document.body.querySelector('.cv-page-img')).toBeNull()

    wrapper.unmount()
  })

  it('голый path (без query) передаётся как есть — fallback обёртки', async () => {
    const wrapper = mountViewer('Comics/Comic One/002.png')
    await nextTick()

    const img = document.body.querySelector('.cv-page-img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/api/media?path=Comics%2FComic%20One%2F002.png')

    wrapper.unmount()
  })

  it('show=false ничего не рендерит; Esc закрывает открытое окно', async () => {
    const wrapper = mountViewer('/api/media?path=Comics%2FTest%2F01.png', undefined, false)
    await nextTick()

    expect(document.body.querySelector('.cpv-backdrop')).toBeNull()

    await wrapper.setProps({ show: true })
    await nextTick()
    expect(document.body.querySelector('.cpv-backdrop')).not.toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toBeTruthy()

    wrapper.unmount()
  })
})
