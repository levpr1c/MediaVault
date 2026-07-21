// @ts-nocheck — legacy JS converted to TS, uses globals without strict types
/* ─── Find Originals — поиск оригиналов по дубликатам ─── */

interface FoOriginalFile {
  path: string
  name: string
  file_url: string
  source: string
  tags: string[]
}

interface FoSampleFile {
  path: string
  name: string
}

interface FoOriginalGroup {
  sample_files: FoSampleFile[]
  originals: FoOriginalFile[]
}

interface FoApiOptions {
  method?: string
  body?: Record<string, unknown>
}

interface FoProgressData {
  status: string
  done: number
  total: number
  results?: Record<string, FoOriginalGroup>
  error?: string
  task_id?: string
}

let _toastTimer: ReturnType<typeof setTimeout> | null = null
let _renderedMd5s: Record<string, boolean> = {}
let _taskId: string | null = null
let _pollTimer: ReturnType<typeof setTimeout> | null = null
let _allResults: Record<string, FoOriginalGroup> = {}
let _autoScroll = true

function _t(key: string, params?: Record<string, string | number>): string {
  if (window._i18nData) {
    const lang = document.documentElement.getAttribute('lang') || 'en'
    const d = window._i18nData[lang] || window._i18nData.en || {}
    let val = d[key]
    if (val !== undefined) {
      if (params) {
        for (const k in params) {
          val = val.replace('{' + k + '}', String(params[k]))
        }
      }
      return val
    }
    val = window._i18nData.en && window._i18nData.en[key]
    if (val !== undefined) {
      if (params) {
        for (const k in params) {
          val = val.replace('{' + k + '}', String(params[k]))
        }
      }
      return val
    }
  }
  return key
}

function _toast(msg: string, type?: string): void {
  if (_toastTimer) { clearTimeout(_toastTimer); _toastTimer = null }
  const old = document.querySelector('.admin-toast')
  if (old) old.remove()
  const t = document.createElement('div')
  t.className = 'admin-toast' + (type === 'error' ? ' error' : type === 'success' ? ' success' : '')
  t.textContent = msg
  document.body.appendChild(t)
  _toastTimer = setTimeout(function() { if (t.parentNode) t.remove(); _toastTimer = null }, 3000)
}

function _esc(s: unknown): string {
  if (typeof s !== 'string') return String(s)
  return s.replace(/[&<>"']/g, function(m: string): string {
    return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'} as Record<string, string>)[m]
  })
}

function _api(url: string, opts?: FoApiOptions): Promise<Record<string, unknown>> {
  const o = opts || {}
  return fetch(url, {
    method: o.method || 'GET',
    headers: o.body ? {'Content-Type':'application/json'} : undefined,
    body: o.body ? JSON.stringify(o.body) : undefined
  }).then(function(r: Response) {
    return r.json().then(function(d: Record<string, unknown>) {
      if (!r.ok) { throw new Error((d.error as string) || _t('settingsError')) }
      return d
    })
  })
}

function _closeModal(): void {
  const overlay = document.getElementById('foModal')
  if (overlay) overlay.classList.remove('open')
}

function _ensureModalStructure(): HTMLElement {
  let overlay = document.getElementById('foModal')
  if (!overlay) {
    overlay = document.createElement('div')
    overlay.id = 'foModal'
    overlay.className = 'admin-modal'
    overlay.addEventListener('click', function(e: MouseEvent) {
      if (e.target === overlay) _closeModal()
    })
    document.body.appendChild(overlay)
  }
  const content = overlay.querySelector('.admin-modal-content')
  if (!content) {
    const c = document.createElement('div')
    c.className = 'admin-modal-content'
    c.style.cssText = 'max-width:95vw;width:1400px;max-height:90vh;display:flex;flex-direction:column'
    c.innerHTML =
      '<div class="admin-modal-title" id="foTitle" style="flex-shrink:0"></div>' +
      '<div id="foProgressWrap" style="margin:4px 0 6px;flex-shrink:0">' +
      '<div style="height:6px;background:var(--surface2);border-radius:3px;overflow:hidden">' +
      '<div id="foProgressFill" style="height:100%;width:0%;background:var(--accent);border-radius:3px;transition:width .3s"></div></div>' +
      '<div id="foProgressText" style="font-size:11px;color:var(--text2);margin-top:2px"></div>' +
      '</div>' +
      '<div id="foBody" style="flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding-right:4px"></div>' +
      '<div class="admin-modal-actions" id="foActions" style="flex-shrink:0;margin-top:6px;display:flex;justify-content:space-between;align-items:center">' +
      '<div style="display:flex;align-items:center;gap:8px">' +
      '<button class="btn btn-danger" id="foCancelBtn" onclick="FindOriginals._cancelSearch()">' + _t('cancel') + '</button>' +
      '<button class="btn" id="foAutoScrollBtn" onclick="FindOriginals._toggleAutoScroll()" style="font-size:11px;display:flex;align-items:center;gap:4px">' +
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="7 13 12 18 17 13"/><polyline points="7 6 12 11 17 6"/></svg>' +
      '<span>' + _t('autoScroll') + '</span></button>' +
      '</div>' +
      '<button class="btn action-btn-primary" id="foReplaceAllBtn" disabled onclick="FindOriginals._replaceAll()">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>' +
      '<span>' + _t('replaceAll') + '</span></button>' +
      '</div>'
    overlay.appendChild(c)
  }
  overlay.classList.add('open')
  return overlay
}

function _setProgress(pct: number, text: string): void {
  const fill = document.getElementById('foProgressFill')
  if (fill) fill.style.width = Math.min(pct, 100) + '%'
  const txt = document.getElementById('foProgressText')
  if (txt) txt.textContent = text || ''
}

function _showCloseButton(): void {
  const actions = document.getElementById('foActions')
  if (!actions) return
  actions.innerHTML =
    '<div>' +
    '<button class="btn" onclick="FindOriginals._closeModal()">' + _t('close') + '</button>' +
    '</div>' +
    '<button class="btn action-btn-primary" id="foReplaceAllBtn" onclick="FindOriginals._replaceAll()">' +
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>' +
    '<span>' + _t('replaceAll') + '</span></button>'
}

function _toggleAutoScroll(): void {
  _autoScroll = !_autoScroll
  const btn = document.getElementById('foAutoScrollBtn')
  if (btn) {
    btn.style.opacity = _autoScroll ? '1' : '0.4'
    btn.title = _autoScroll ? _t('autoScrollOn') : _t('autoScrollOff')
  }
}

function _openLightbox(md5: string, sampleIdx: number): void {
  const group = _allResults[md5]
  if (!group) return
  const files = group.sample_files.map(function(f: FoSampleFile) {
    return { path: f.path, name: f.name, tags: '', width: 0, height: 0 }
  })
  const idx = sampleIdx || 0
  window.Lb.open(idx, files, {
    prefix: 'fo',
    tagPanel: false,
    arrowNav: true,
    mediaUrlFn: function(path: string): string {
      return '/api/media?path=' + encodeURIComponent(path)
    }
  })
}

function _buildCardHtml(md5: string, group: FoOriginalGroup): string {
  const sample = group.sample_files[0]
  const sampleUrl = sample ? '/api/thumbnail?path=' + encodeURIComponent(sample.path) + '&size=600' : ''
  const cardId = 'foCard_' + md5

  // Tags (deduplicated across all originals)
  const allTags: string[] = []
  group.originals.forEach(function(orig: FoOriginalFile) {
    if (orig.tags) orig.tags.forEach(function(t: string) { if (allTags.indexOf(t) === -1) allTags.push(t) })
  })

  // Card height determined by tags + originals content; sample fills height
  let html = '<div id="' + cardId + '" class="fo-card" style="display:flex;gap:12px;border-radius:12px;background:var(--surface2);padding:10px;flex-shrink:0;align-items:stretch">'

  // LEFT: sample photo fills card height (stretched by flex)
  if (sampleUrl) {
    html += '<div class="fo-sample-wrap" style="width:35%;flex-shrink:0;overflow:hidden;border-radius:8px;display:flex;align-items:center;justify-content:center;cursor:pointer" onclick="FindOriginals._openLightbox(\'' + _esc(md5) + '\',0)">' +
      '<img src="' + sampleUrl + '" loading="lazy" style="width:100%;height:100%;object-fit:contain;display:block">' +
      '</div>'
  }

  // MIDDLE: tags (determines card height)
  html += '<div style="width:20%;flex-shrink:0;display:flex;flex-direction:column;gap:6px;padding-right:4px">'
  html += '<div style="font-size:10px;color:var(--text2);font-weight:600;text-transform:uppercase;letter-spacing:.3px;flex-shrink:0">' + _esc(md5) + '</div>'
  if (allTags.length > 0) {
    html += '<div class="fo-tags" style="display:flex;flex-wrap:wrap;gap:3px">'
    allTags.forEach(function(t: string) {
      html += '<span class="tag-chip" style="font-size:12px;padding:2px 7px;background:var(--surface);color:var(--text);border-radius:5px;font-weight:500;line-height:1.3">' + _esc(t) + '</span>'
    })
    html += '</div>'
  } else {
    html += '<div style="font-size:11px;color:var(--text2)">' + _t('noOriginalsFound') + '</div>'
  }
  html += '</div>'

  // RIGHT: originals with normal-size preview + source label below
  html += '<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:10px;overflow-y:auto;padding-right:4px">'
  group.originals.forEach(function(orig: FoOriginalFile) {
    const origUrl = _esc(orig.file_url)
    let sourceDir = 'unknown'
    let displaySource = 'unknown'
    if (orig.source === 'r34' || orig.source === 'rule34') {
      sourceDir = 'rule34'
      displaySource = 'Rule34'
    } else if (orig.source === 'danbooru' || orig.source === 'dan') {
      sourceDir = 'danbooru'
      displaySource = 'Danbooru'
    } else if (orig.source) {
      sourceDir = orig.source
      displaySource = orig.source.charAt(0).toUpperCase() + orig.source.slice(1)
    }
    html += '<div class="fo-original-entry" style="border-radius:8px;background:var(--surface);padding:8px;flex-shrink:0">' +
      '<img src="' + origUrl + '" loading="lazy" style="width:100%;max-height:260px;object-fit:contain;display:block;border-radius:6px;background:var(--surface2)" onerror="this.style.display=\'none\'">' +
      '<div style="display:flex;align-items:center;gap:6px;margin-top:6px">' +
      '<span class="tag-chip" style="font-size:10px;text-transform:uppercase;background:var(--accent-glow);color:var(--accent);padding:2px 6px;border-radius:4px;font-weight:600">' + _esc(displaySource) + '</span>' +
      '<span style="font-size:10px;color:var(--text2);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + origUrl + '</span>' +
      '<button class="action-btn action-btn-primary fo-dl-btn" data-md5="' + md5 + '" data-source="' + _esc(sourceDir) + '" data-url="' + origUrl + '" data-tags="' + _esc(orig.tags.join(',')) + '" data-original-source="' + _esc(orig.source) + '" style="flex-shrink:0;font-size:11px;padding:4px 8px">' +
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>' +
      '<span>' + _t('downloadOriginal') + '</span></button>' +
      '</div></div>'
  })
  html += '</div>'

  html += '</div>'
  return html
}

function _appendResults(results: Record<string, FoOriginalGroup>): void {
  const body = document.getElementById('foBody')
  if (!body) return
  let hasNew = false
  Object.entries(results).forEach(function(_ref: [string, FoOriginalGroup]) {
    const md5 = _ref[0], group = _ref[1]
    if (_renderedMd5s[md5]) return
    _renderedMd5s[md5] = true
    if (!_allResults[md5]) _allResults[md5] = group
    hasNew = true
    body.insertAdjacentHTML('beforeend', _buildCardHtml(md5, group))
  })
  if (hasNew) {
    _attachDownloadHandlers()
    if (_autoScroll) {
      const cards = body.querySelectorAll('.fo-card')
      const lastCard = cards[cards.length - 1]
      if (lastCard) {
        setTimeout(function() {
          lastCard.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 300)
      }
    }
  }
  const count = Object.keys(_allResults).length
  const title = document.getElementById('foTitle')
  if (title && count > 0) title.textContent = _t('findOriginalsFound', {n: count})
}

function _pollProgress(taskId: string): void {
  _api('/api/find-originals-progress/' + taskId).then(function(data: Record<string, unknown>) {
    const d = data as unknown as FoProgressData
    const pct = d.total > 0 ? Math.round(d.done / d.total * 100) : 0
    _setProgress(pct, d.done + '/' + d.total)
    if (d.status === 'running') {
      if (d.results) _appendResults(d.results)
      _pollTimer = setTimeout(function() { _pollProgress(taskId) }, 1000)
    } else if (d.status === 'done') {
      if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null }
      _setProgress(100, d.done + '/' + d.total)
      if (d.results) _appendResults(d.results)
      _showCloseButton()
      const count = Object.keys(_allResults).length
      const title = document.getElementById('foTitle')
      if (count === 0) {
        if (title) title.textContent = _t('noOriginalsFound')
      } else {
        if (title) title.textContent = _t('findOriginalsFound', {n: count})
      }
    } else if (d.status === 'cancelled') {
      if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null }
      _setProgress(pct, _t('cancelled'))
      _showCloseButton()
      const title = document.getElementById('foTitle')
      if (title) title.textContent = _t('cancelled')
    } else if (d.status === 'error') {
      if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null }
      _showCloseButton()
      const title = document.getElementById('foTitle')
      if (title) title.textContent = _t('findOriginalsError')
      _setProgress(0, d.error || '')
    }
  }).catch(function(e: Error) {
    if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null }
    _showCloseButton()
    const title = document.getElementById('foTitle')
    if (title) title.textContent = _t('findOriginalsError')
    _setProgress(0, e.message)
  })
}

function _cancelSearch(): void {
  if (!_taskId) return
  const btn = document.getElementById('foCancelBtn') as HTMLButtonElement | null
  if (btn) btn.disabled = true
  _api('/api/find-originals-cancel/' + _taskId, {method:'POST'}).then(function() {
    if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null }
    _showCloseButton()
    const title = document.getElementById('foTitle')
    if (title) title.textContent = _t('cancelled')
    _setProgress(0, _t('cancelled'))
  }).catch(function(e: Error) {
    if (btn) btn.disabled = false
    _toast(e.message, 'error')
  })
}

function _replaceAll(): void {
  const btn = document.getElementById('foReplaceAllBtn') as HTMLButtonElement | null
  if (btn) btn.disabled = true
  const promises: Promise<unknown>[] = []
  Object.keys(_allResults).forEach(function(md5: string) {
    const group = _allResults[md5]
    // Priority: Danbooru > Rule34 (one download per MD5)
    const best = group.originals.find(function(o: FoOriginalFile) { return o.source === 'danbooru' })
      || group.originals[0]
    if (best) {
      promises.push(
        _api('/api/download-original', {method:'POST', body:{
          md5: md5,
          file_url: best.file_url,
          source: best.source,
          tags: best.tags || []
        }}).then(function() {
          _toast(_t('downloadOriginalDone'), 'success')
        }).catch(function(e: Error) {
          _toast(e.message, 'error')
        })
      )
    }
  })
  Promise.all(promises).then(function() {
    if (btn) btn.disabled = false
    _toast(_t('replaceAllDone'), 'success')
  }).catch(function() {
    if (btn) btn.disabled = false
  })
}

function open(): void {
  _renderedMd5s = {}
  _allResults = {}
  _taskId = null
  _autoScroll = true
  if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null }
  _ensureModalStructure()
  const title = document.getElementById('foTitle')
  if (title) title.textContent = _t('findOriginalsRunning')
  _setProgress(0, '')
  const body = document.getElementById('foBody')
  if (body) body.innerHTML = ''
  const actions = document.getElementById('foActions')
  if (actions) {
    actions.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px">' +
      '<button class="btn btn-danger" id="foCancelBtn" onclick="FindOriginals._cancelSearch()">' + _t('cancel') + '</button>' +
      '<button class="btn" id="foAutoScrollBtn" onclick="FindOriginals._toggleAutoScroll()" style="font-size:11px;display:flex;align-items:center;gap:4px">' +
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="7 13 12 18 17 13"/><polyline points="7 6 12 11 17 6"/></svg>' +
      '<span>' + _t('autoScroll') + '</span></button>' +
      '</div>' +
      '<button class="btn action-btn-primary" id="foReplaceAllBtn" disabled>' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>' +
      '<span>' + _t('replaceAll') + '</span></button>'
  }
  _api('/api/find-originals', {method:'POST'}).then(function(data: Record<string, unknown>) {
    _taskId = data.task_id as string
    _pollProgress(data.task_id as string)
  }).catch(function(e: Error) {
    _showCloseButton()
    if (title) title.textContent = _t('findOriginalsError')
    _setProgress(0, e.message)
  })
}

function _attachDownloadHandlers(): void {
  document.querySelectorAll('.fo-dl-btn').forEach(function(btn: Element) {
    btn.addEventListener('click', function(e: Event) {
      const el = e.currentTarget as HTMLButtonElement
      el.disabled = true
      el.innerHTML = '<span class="fetch-spinner" style="width:14px;height:14px"></span>'
      _api('/api/download-original', {method:'POST', body:{
        md5: el.dataset.md5,
        file_url: el.dataset.url,
        source: el.dataset.originalSource || el.dataset.source,
        tags: el.dataset.tags ? el.dataset.tags.split(',') : []
      }}).then(function() {
        const parent = el.closest('.fo-original-row')
        if (parent) {
          (parent as HTMLElement).style.opacity = '0.5'
          const done = parent.querySelector('.fo-dl-done')
          if (!done) {
            const doneEl = document.createElement('div')
            doneEl.className = 'fo-dl-done'
            doneEl.style.cssText = 'display:flex;align-items:center;gap:4px;color:var(--accent);font-size:11px;font-weight:600;margin-left:auto'
            doneEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>' +
              '<span>' + _t('downloadOriginalDone') + '</span>'
            el.parentNode!.appendChild(doneEl)
          }
        }
        el.remove()
        _toast(_t('downloadOriginalDone'), 'success')
      }).catch(function(e: Error) {
        el.disabled = false
        el.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>' +
          '<span>' + _t('downloadOriginal') + '</span>'
        _toast(e.message, 'error')
      })
    })
  })
}

/* ── Public API (exposed on window for inline onclick handlers) ── */
const FindOriginals = {
  open,
  _closeModal,
  _cancelSearch,
  _replaceAll,
  _openLightbox,
  _toggleAutoScroll,
  _t
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
;(window as any).FindOriginals = FindOriginals

export default FindOriginals
