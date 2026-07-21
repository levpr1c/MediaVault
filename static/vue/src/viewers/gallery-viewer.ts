import type { MangaFile, LbInstance } from './manga-viewer'

/** Gallery-type file with spread viewer fields */
export interface GalleryFile extends MangaFile {
  _galleryType?: string // 'spread' | 'manga'
}

export function buildGalleryViewer(file: GalleryFile, media: HTMLElement, lb: LbInstance): void {
  const total = file._pageUrls!.length
  const numSpreads = Math.ceil(total / 2)
  let curSpread = 0

  media.innerHTML = ''
  media.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden'

  const track = document.createElement('div')
  track.style.cssText = 'display:flex;height:100%;transition:transform .25s cubic-bezier(.4,0,.2,1)'
  media.appendChild(track)

  for (let s = 0; s < numSpreads; s++) {
    const spread = document.createElement('div')
    const start = s * 2
    const end = Math.min(start + 2, total)
    spread.style.cssText = 'flex:0 0 100%;height:100%;display:flex;flex-direction:row;align-items:center;justify-content:center;box-sizing:border-box'
    for (let i = start; i < end; i++) {
      const url = file._pageUrls![i]
      const type = file._pageTypes && file._pageTypes[i]
      const poster = file._pagePosters && file._pagePosters[i]
      let el: HTMLImageElement | HTMLVideoElement
      if (type === 'video') {
        el = document.createElement('video')
        el.src = url
        el.poster = poster || ''
        el.controls = true
        el.preload = 'none'
      } else {
        el = document.createElement('img')
        el.src = url
        el.loading = 'eager'
      }
      el.style.cssText = 'max-height:100%;max-width:calc(50% - 2px);object-fit:contain;flex:none;display:block'
      spread.appendChild(el)
    }
    track.appendChild(spread)
  }

  let counter: HTMLDivElement | null = null

  function fitLb(): void {
    const spread = track.children[curSpread] as HTMLElement | undefined
    if (!spread) return
    const imgs = spread.querySelectorAll('img')
    let sumAspect = 0
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i]
      if (img.naturalWidth && img.naturalHeight) {
        sumAspect += img.naturalWidth / img.naturalHeight
      }
    }
    if (sumAspect > 0) {
      const boxH = window.innerHeight * 0.9
      const mediaW = boxH * sumAspect
      const panelEl = lb._el('Panel')
      const panelW = panelEl ? panelEl.offsetWidth : 0
      const box = document.querySelector('#' + lb._id('Overlay') + ' .lightbox-content')
      if (box) {
        ;(box as HTMLElement).style.width = (mediaW + panelW) + 'px'
        ;(box as HTMLElement).style.height = boxH + 'px'
      }
    }
  }

  function layoutCurrentSpread(): void {
    const spread = track.children[curSpread] as HTMLElement | undefined
    if (!spread) return
    const imgs = spread.querySelectorAll('img')
    if (imgs.length === 0) return
    const availW = spread.clientWidth
    const availH = spread.clientHeight
    if (availW <= 0 || availH <= 0) return

    const items: Array<{ el: HTMLImageElement; iw: number; ih: number }> = []
    let sumAspect = 0

    for (let i = 0; i < imgs.length; i++) {
      const el = imgs[i]
      const iw = el.naturalWidth || 100
      const ih = el.naturalHeight || 100
      if (iw <= 0 || ih <= 0) return
      sumAspect += iw / ih
      items.push({ el, iw, ih })
    }

    if (items.length === 0) return

    // Single image: let CSS handle it with max-width constraint
    if (items.length === 1) {
      items[0].el.style.cssText = 'height:100%;width:auto;object-fit:contain;flex:none;display:block;max-width:100%'
      return
    }

    // Multiple images: use sum of aspect ratios (same as fitLb)
    const needH = Math.min(availH - 2, (availW - 4) / sumAspect)

    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const w = needH * (item.iw / item.ih)
      item.el.style.width = w + 'px'
      item.el.style.height = needH + 'px'
      item.el.style.flex = 'none'
      item.el.style.maxWidth = 'none'
      item.el.style.maxHeight = 'none'
    }
  }

  function goTo(idx: number): void {
    if (idx < 0) idx = 0
    if (idx >= numSpreads) idx = numSpreads - 1
    curSpread = idx
    track.style.transform = 'translateX(-' + (idx * 100) + '%)'
    if (counter) counter.textContent = (curSpread + 1) + ' / ' + numSpreads
    // Hide spread until images load, then show + resize once
    const spread = track.children[curSpread] as HTMLElement | undefined
    if (spread) {
      spread.style.opacity = '0'
      const imgs = spread.querySelectorAll('img')
      let need = imgs.length, done = 0
      let scheduled = false
      if (need === 0) { spread.style.opacity = ''; fitLb(); return }
      const onDone = function(): void {
        if (scheduled) return
        done++
        if (done >= need) {
          scheduled = true
          ;(function tryLb(): void {
            fitLb()
            requestAnimationFrame(function(): void {
              layoutCurrentSpread()
              let _all = true
              for (let _i = 0; _i < imgs.length; _i++) {
                if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) {
                  _all = false; break
                }
              }
              if (_all) { spread.style.opacity = '' }
              else { requestAnimationFrame(tryLb) }
            })
          })()
        }
      }
      for (let i = 0; i < need; i++) {
        imgs[i].onload = onDone
        imgs[i].onerror = onDone
        if (imgs[i].complete) { done++ }
      }
      if (done >= need && !scheduled) {
        scheduled = true
        ;(function tryLb(): void {
          fitLb()
          requestAnimationFrame(function(): void {
            layoutCurrentSpread()
            let _all = true
            for (let _i = 0; _i < imgs.length; _i++) {
              if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) {
                _all = false; break
              }
            }
            if (_all) { spread.style.opacity = '' }
            else { requestAnimationFrame(tryLb) }
          })
        })()
      }
    }
  }

  // Hide first spread until images load, then show + resize
  ;(function(): void {
    const first = track.children[0] as HTMLElement | undefined
    if (!first) return
    first.style.opacity = '0'
    const imgs = first.querySelectorAll('img')
    let need = imgs.length, done = 0
    let scheduled = false
    if (need === 0) { first.style.opacity = ''; fitLb(); return }
    const onDone = function(): void {
      if (scheduled) return
      done++
      if (done >= need) {
        scheduled = true
        ;(function tryLb(): void {
          fitLb()
          requestAnimationFrame(function(): void {
            layoutCurrentSpread()
            let _all = true
            for (let _i = 0; _i < imgs.length; _i++) {
              if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) {
                _all = false; break
              }
            }
            if (_all) { first.style.opacity = '' }
            else { requestAnimationFrame(tryLb) }
          })
        })()
      }
    }
    for (let i = 0; i < need; i++) {
      imgs[i].onload = onDone
      imgs[i].onerror = onDone
      if (imgs[i].complete) { done++ }
    }
    if (done >= need && !scheduled) {
      scheduled = true
      ;(function tryLb(): void {
        fitLb()
        requestAnimationFrame(function(): void {
          layoutCurrentSpread()
          let _all = true
          for (let _i = 0; _i < imgs.length; _i++) {
            if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) {
              _all = false; break
            }
          }
          if (_all) { first.style.opacity = '' }
          else { requestAnimationFrame(tryLb) }
        })
      })()
    }
  })()

  if (numSpreads > 1) {
    counter = document.createElement('div')
    counter.textContent = '1 / ' + numSpreads
    counter.style.cssText = 'position:absolute;bottom:12px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.55);color:#fff;padding:3px 10px;border-radius:10px;font-size:12px;pointer-events:none;z-index:5;font-family:sans-serif'
    media.appendChild(counter)
  }

  // Click zones for spread navigation
  if (numSpreads > 1) {
    const prevZone = document.createElement('div')
    prevZone.style.cssText = 'position:absolute;left:0;top:0;width:33%;height:100%;cursor:w-resize;z-index:2'
    prevZone.addEventListener('click', function(e: MouseEvent): void { e.stopPropagation(); goTo(curSpread - 1) })
    media.appendChild(prevZone)

    const nextZone = document.createElement('div')
    nextZone.style.cssText = 'position:absolute;right:0;top:0;width:33%;height:100%;cursor:e-resize;z-index:2'
    nextZone.addEventListener('click', function(e: MouseEvent): void { e.stopPropagation(); goTo(curSpread + 1) })
    media.appendChild(nextZone)
  }

  // Capture-phase keyboard: intercept before lightbox handler
  const kb = function(e: KeyboardEvent): void {
    if (e.key === 'PageUp' && curSpread > 0) {
      e.preventDefault()
      e.stopImmediatePropagation()
      goTo(curSpread - 1)
      return
    }
    if (e.key === 'PageDown' && curSpread < numSpreads - 1) {
      e.preventDefault()
      e.stopImmediatePropagation()
      goTo(curSpread + 1)
      return
    }
  }
  document.addEventListener('keydown', kb, true)

  const onResize = function(): void {
    fitLb()
    layoutCurrentSpread()
  }
  window.addEventListener('resize', onResize)

  const _origCleanup = (media as any)._kbCleanup || function(): void {}
  ;(media as any)._kbCleanup = function(): void {
    _origCleanup()
    document.removeEventListener('keydown', kb, true)
    window.removeEventListener('resize', onResize)
  }
}
