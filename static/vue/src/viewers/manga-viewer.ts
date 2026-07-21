import type { LightboxFile } from '../components/Lightbox.vue'

/** Extended lightbox file with content-search fields */
export interface MangaFile extends LightboxFile {
  _pageUrls?: string[]
  _pageTypes?: string[]     // 'image' | 'video' per page
  _pagePosters?: string[]   // poster URLs for videos
  _numPages?: number
  _galleryTitle?: string
  _tagsByCategory?: Record<string, string[]>
}

/** Lightbox instance API (subset used by viewer) */
export interface LbInstance {
  _id: (suffix: string) => string
  _el: (suffix: string) => HTMLElement | null
  _sizeLb: (w: number, h: number) => void
  _renderContent: (force: boolean) => void
  _getCatListFn?: () => Array<{ name: string; color: string }>
  _getTagCategoryNameFn?: (tag: string) => string
}

export function buildMangaViewer(file: MangaFile, media: HTMLElement, lb: LbInstance): void {
  const CHUNK = 10
  const totalPages = file._pageUrls!.length
  const totalSpreads = Math.ceil(totalPages / 2)
  let currentSpread = 0
  let loadedUpTo = 0

  media.innerHTML =
    '<div class="lb-manga-viewer" id="' + lb._id('MangaViewer') + '">' +
      '<div class="manga-track" id="' + lb._id('MangaTrack') + '"></div>' +
      '<button class="manga-nav manga-prev" id="' + lb._id('MangaPrev') + '"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M15 18l-6-6 6-6"/></svg></button>' +
      '<button class="manga-nav manga-next" id="' + lb._id('MangaNext') + '"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M9 18l6-6-6-6"/></svg></button>' +
      '<span class="manga-counter" id="' + lb._id('MangaCounter') + '">1 / ' + totalSpreads + '</span>' +
    '</div>'

  const viewerEl = document.getElementById(lb._id('MangaViewer'))!
  const track = document.getElementById(lb._id('MangaTrack'))!
  const prevBtn = document.getElementById(lb._id('MangaPrev'))!
  const nextBtn = document.getElementById(lb._id('MangaNext'))!
  const counterEl = document.getElementById(lb._id('MangaCounter'))!

  viewerEl.style.cssText = 'width:100%;height:100%;position:relative;display:flex;overflow:hidden'
  track.style.cssText = 'display:flex;height:100%;gap:3px;transition:transform .25s cubic-bezier(.4,0,.2,1)'
  prevBtn.style.cssText = 'position:absolute;top:50%;left:8px;transform:translateY(-50%);z-index:10;background:rgba(0,0,0,.5);border:none;color:#fff;width:40px;height:40px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s'
  nextBtn.style.cssText = 'position:absolute;top:50%;right:8px;transform:translateY(-50%);z-index:10;background:rgba(0,0,0,.5);border:none;color:#fff;width:40px;height:40px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s'
  counterEl.style.cssText = 'position:absolute;bottom:12px;left:50%;transform:translateX(-50%);z-index:10;background:rgba(0,0,0,.7);color:#fff;padding:4px 14px;border-radius:12px;font-size:13px;font-weight:600;pointer-events:none'

  lb._sizeLb(Math.min(window.innerWidth - 60, 1400), window.innerHeight * 0.92)
  media.style.overflow = 'hidden'

  function createMediaElement(url: string, type: string | undefined, poster: string | undefined): HTMLImageElement | HTMLVideoElement {
    if (type === 'video') {
      const vid = document.createElement('video')
      vid.src = url
      vid.poster = poster || ''
      vid.controls = true
      vid.preload = 'none'
      vid.style.cssText = 'max-height:100%;max-width:calc(50% - 2px);object-fit:contain;border-radius:2px'
      return vid
    }
    const img = document.createElement('img')
    img.src = url
    img.style.cssText = 'max-height:100%;max-width:calc(50% - 2px);object-fit:contain;border-radius:2px'
    img.loading = 'lazy'
    return img
  }

  function loadSpreads(): void {
    if (loadedUpTo >= totalPages) return
    const start = loadedUpTo
    const count = Math.min(CHUNK, totalPages - loadedUpTo)
    for (let i = 0; i < count; i += 2) {
      const spread = document.createElement('div')
      spread.className = 'manga-spread'
      spread.style.cssText = 'flex:0 0 100%;height:100%;display:flex;justify-content:center;align-items:center;gap:3px'
      const idx1 = start + i
      if (idx1 < totalPages) {
        const el1 = createMediaElement(
          file._pageUrls![idx1],
          file._pageTypes?.[idx1],
          file._pagePosters?.[idx1]
        )
        spread.appendChild(el1)
      }
      const idx2 = start + i + 1
      if (idx2 < totalPages) {
        const el2 = createMediaElement(
          file._pageUrls![idx2],
          file._pageTypes?.[idx2],
          file._pagePosters?.[idx2]
        )
        spread.appendChild(el2)
      }
      track.appendChild(spread)
    }
    loadedUpTo = start + count
  }

  function goToSpread(idx: number): void {
    if (idx < 0) idx = 0
    if (idx >= totalSpreads) idx = totalSpreads - 1
    if (idx === currentSpread) return
    currentSpread = idx
    track.style.transform = 'translateX(-' + (idx * 100) + '%)'
    updateCounter()
    if (loadedUpTo < totalPages && currentSpread >= Math.floor(loadedUpTo / 2) - 2) {
      loadSpreads()
    }
  }

  function updateCounter(): void {
    const pageStart = currentSpread * 2 + 1
    const pageEnd = Math.min(pageStart + 1, totalPages)
    const label = pageStart === pageEnd ? pageStart + ' / ' + totalPages : pageStart + '-' + pageEnd + ' / ' + totalPages
    counterEl.textContent = label
    const posEl = lb._el('Position')
    if (posEl) posEl.textContent = label
  }

  loadSpreads()
  updateCounter()

  prevBtn.addEventListener('click', function() { goToSpread(currentSpread - 1) })
  nextBtn.addEventListener('click', function() { goToSpread(currentSpread + 1) })
  prevBtn.addEventListener('mouseenter', function() { this.style.background = 'rgba(0,0,0,.8)' })
  prevBtn.addEventListener('mouseleave', function() { this.style.background = 'rgba(0,0,0,.5)' })
  nextBtn.addEventListener('mouseenter', function() { this.style.background = 'rgba(0,0,0,.8)' })
  nextBtn.addEventListener('mouseleave', function() { this.style.background = 'rgba(0,0,0,.5)' })

  const kbHandler = function(e: KeyboardEvent): void {
    const v = document.getElementById(lb._id('MangaViewer'))
    if (!v) return
    if (e.key === 'PageUp') { e.preventDefault(); goToSpread(currentSpread - 1) }
    if (e.key === 'PageDown') { e.preventDefault(); goToSpread(currentSpread + 1) }
  }
  document.addEventListener('keydown', kbHandler)
  ;(viewerEl as { _kbCleanup?: () => void })._kbCleanup = function() { document.removeEventListener('keydown', kbHandler) }
}
