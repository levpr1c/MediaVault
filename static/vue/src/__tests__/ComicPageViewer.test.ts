import { describe, it, expect, afterEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import ComicPageViewer from '../content-mgmt/components/ComicPageViewer.vue'
import i18n from '../i18n'

/* ═══════════════════════════════════════════════════════════════
 * ComicPageViewer (F3) — обёртка над shared/viewer/ComicViewer.vue.
 * Контракт: props {pageUrl, title?}, emit close. pageUrl приходит как
 * /api/media?path=… или /api/thumbnail?path=… — обёртка извлекает path и
 * отдаёт вьюеру страницу {id:0, file_path, page_number:1}, а тот сам
 * строит src=/api/media?path=… и рендерит видео по расширению. Проверяем
 * РЕАЛЬНОЕ поведение: DOM-рендер shared-вьюера (Teleport → body).
 * ═══════════════════════════════════════════════════════════════ */

function mountViewer(pageUrl: string | undefined, title?: string): VueWrapper {
  return mount(ComicPageViewer, {
    props: { pageUrl, title },
    global: { plugins: [i18n] },
  })
}

afterEach(() => {
  document.body.innerHTML = ''
  document.body.style.overflow = ''
})

describe('ComicPageViewer.vue (F3)', () => {
  it('рендерит shared ComicViewer: thumbnail-URL маппится в src=/api/media?path=', async () => {
    const wrapper = mountViewer('/api/thumbnail?path=Comics%2FTest%2F01.png', 'Test comic')
    await nextTick()

    // Teleport → body; классы — из shared-вьюера (.cv-*), не обёртки
    const img = document.body.querySelector('.cv-page-img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('/api/media?path=Comics%2FTest%2F01.png')

    // шапка обёртки: title + кнопка закрытия (Teleport → body, паттерн
    // ComicsEditorView.test.ts — document.body вместо wrapper.find)
    expect(document.body.querySelector('.cpv-title')?.textContent).toBe('Test comic')
    expect(document.body.querySelector('.cpv-close')).not.toBeNull()

    // клик по подложке (мимо шапки/вьюера) закрывает
    document.body.querySelector('.cpv-overlay')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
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

  it('undefined pageUrl → пустое состояние без вьюера', async () => {
    const wrapper = mountViewer(undefined)
    await nextTick()

    expect(document.body.querySelector('.cv-root')).toBeNull()
    expect(document.body.querySelector('.cpv-empty')?.textContent).toBe('Нет изображения')

    wrapper.unmount()
  })
})
