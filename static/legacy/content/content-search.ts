import { _t, api, esc, toast } from './utils.js'

// ── Types ──────────────────────────────────────────────────────

/** Search result from /api/content-mgmt/search */
interface CsSearchResult {
  id: number | string
  title?: string
  preview_url?: string
  large_file_url?: string
  sample_url?: string
  thumbnail?: string
  file_url?: string
  tags?: string | string[]
  tags_by_category?: Record<string, string[]>
  width?: number | null
  height?: number | null
  author?: string
  avatar_url?: string
  created_at?: string
  url?: string
  mid?: number
  pages?: number
  page_urls?: string[]
  file_previews?: CsFilePreview[]
  file_count?: number
  token?: string
  chapters_count?: number
}

/** Result with source tag attached */
interface CsResultWithSource extends CsSearchResult {
  _source: string
}

/** File preview for gallery-type results */
interface CsFilePreview {
  type: string
  preview_url?: string
  url?: string
}

/** Lightbox item built from search result */
interface CsLightboxItem {
  path: string
  _source: string
  name: string
  _displayName: string
  _sourceSite: string
  _sourceUrl: string
  _tagsByCategory: Record<string, string[]>
  width: number | null
  height: number | null
  tags: string
  _gid?: string | number
  _mid?: number | string
  _numPages?: number
  _galleryTitle?: string
  _pageUrls?: string[]
  _pageTypes?: string[]
  _pagePosters?: string[]
  _galleryUrl?: string
  _token?: string
  _galleryFetched?: boolean
  _galleryType?: string
  _author?: string
  _avatarUrl?: string
  _createdAt?: string
}

/** Category item for tag panel */
interface CsCatItem {
  name: string
  color: string
}

/** Lightbox options for content search */
interface CsLbOpts {
  prefix: string
  tagPanel: boolean
  readonly: boolean
  mediaUrlFn: (path: string) => string
  nameFn: (item: CsLightboxItem) => string
  onSaveTags: (path: string, tags: string) => Promise<{ ok: boolean }>
  getCatListFn: () => CsCatItem[]
  getTagCategoryNameFn: (tag: string) => string
  downloadLabelFn: (file: CsLightboxItem) => string
  onDownload: (file: CsLightboxItem) => void
  onRenderMedia: (file: CsLightboxItem, media: HTMLElement, lb: CsLbInstance) => boolean | void
  onOpenSource: (file: CsLightboxItem) => string | null
}

/** Lightbox instance (subset of actual API used by content search) */
interface CsLbInstance {
  _id: (suffix: string) => string
  _el: (suffix: string) => HTMLElement | null
  _sizeLb: (w: number, h: number) => void
  _renderContent: (force: boolean) => void
  _getCatListFn?: () => CsCatItem[]
  _getTagCategoryNameFn?: (tag: string) => string
}

/** API response from /api/content-mgmt/search */
interface CsSearchResponse {
  results?: Record<string, { results: CsSearchResult[]; total: number }>
  cat_colors?: Record<string, string>
  nhentai_warning?: boolean
  error?: string
}

/** NHentai gallery metadata */
interface CsNhMeta {
  title?: string
  page_urls?: string[]
  num_pages?: number
  tag_artist?: string[]
  tag_character?: string[]
  tag_copyright?: string[]
  tag_general?: string[]
  tag_language?: string[]
  tag_category?: string[]
  tags?: Array<string | { name: string }>
  error?: string
}

/** Plugin gallery metadata */
interface CsPluginMeta {
  title?: string
  page_urls?: string[]
  page_types?: string[]
  page_posters?: string[]
  num_pages?: number
  tags?: Array<string | { name: string }>
  gallery_type?: string
  error?: string
}

/** Download task status */
interface CsTaskStatus {
  status: 'running' | 'completed' | 'failed'
  result?: { count: number; comics_id?: number }
  message?: string
  progress?: number
  total?: number
}

/** Plugin source from API */
interface CsPluginSource {
  id: string
  label?: string
  type?: string
}

/** Check manga dir response */
interface CsMangaCheck {
  error?: string
  exists?: boolean
  dir?: string
}

/** SharedGrid instance methods */
interface CsSharedGrid {
  render(items: CsResultWithSource[]): void
  setLoading(on: boolean): void
  setEmpty(on: boolean): void
  clear(): void
}

// ── Module state ───────────────────────────────────────────────

let _ac: AbortController | null = null
let _pageAc: AbortController | null = null
let _autocompleteTimer: ReturnType<typeof setTimeout> | null = null
let _allResults: CsResultWithSource[] = []
let _currentPage = 1
let _apiPage = 1
let _pageSize = 20
const _FETCH_MULTIPLIER = 3
let _hasMore = true

const topBar = document.getElementById('csPaginationTop')
const prevBtnTop = document.getElementById('csPrevPageTop')
const nextBtnTop = document.getElementById('csNextPageTop')
const pageNumbersTopEl = document.getElementById('csPageNumbersTop')
const prevBtnBottom = document.getElementById('csPrevPageBottom')
const nextBtnBottom = document.getElementById('csNextPageBottom')
const pageNumbersBottomEl = document.getElementById('csPageNumbersBottom')

const searchInput = document.getElementById('csInput') as HTMLInputElement | null
const searchBtn = document.getElementById('csSearchBtn')
const grid = document.getElementById('csGrid')
const loading = document.getElementById('csLoading')
const autocomplete = document.getElementById('csAutocomplete')
const prevBtn = document.getElementById('csPrevPageTop')
const nextBtn = document.getElementById('csNextPageTop')
const sizeBtns = document.querySelectorAll('.cs-page-size-btn')
let sourceCbs: NodeListOf<HTMLInputElement> = document.querySelectorAll('.cs-source input')

let _csGrid: CsSharedGrid | null = null
let _csPageStart = 0

var _sourceLabels: Record<string, string> = { r34: 'R34', dan: 'Dan', nhentai: 'NH', eh: 'EH', realbooru: 'Real', gelbooru: 'Gel', e621: 'E621' }
var _sourceSiteLabels: Record<string, string> = { r34: 'Rule34', dan: 'Danbooru', nhentai: 'NHentai', eh: 'E-Hentai', realbooru: 'Realbooru', gelbooru: 'Gelbooru', e621: 'E621' }
var _sourcesTypes: Record<string, string> = {}

function getActiveSites(): string {
  return Array.from(sourceCbs).filter(cb => cb.checked).map(cb => cb.value).join(',')
}

sourceCbs.forEach(function(cb) {
  cb.addEventListener('change', function() {
    var q = searchInput.value.trim()
    if (q) doSearch(q)
  })
})

// Page size buttons
sizeBtns.forEach(function(btn) {
  btn.addEventListener('click', function() {
    sizeBtns.forEach(function(b) { b.classList.remove('active') })
    btn.classList.add('active')
    _pageSize = parseInt(btn.dataset.size)
    if (_allResults.length > 0) {
      _currentPage = 1
      renderPage()
    }
  })
})

// Search handlers
searchBtn.addEventListener('click', function() {
  var q = searchInput.value.trim()
  if (q) doSearch(q)
})

// Autocomplete keyboard navigation state
var _acIndex = -1

searchInput.addEventListener('keydown', function(e) {
  if (e.key === 'Enter') {
    if (_acIndex >= 0) {
      // Enter on highlighted autocomplete item → click it
      var items = autocomplete.querySelectorAll('.cs-autocomplete-item')
      if (items[_acIndex]) {
        items[_acIndex].click()
        return
      }
    }
    hideAutocomplete()
    var q = searchInput.value.trim()
    if (q) doSearch(q)
    return
  }
  if (e.key === 'Escape') {
    searchInput.blur()
    hideAutocomplete()
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    var items = autocomplete.querySelectorAll('.cs-autocomplete-item')
    if (!items.length) return
    if (e.key === 'ArrowDown') {
      _acIndex = (_acIndex + 1) % items.length
    } else {
      _acIndex = _acIndex <= 0 ? items.length - 1 : _acIndex - 1
    }
    items.forEach(function(el, i) {
      el.classList.toggle('cs-autocomplete-highlight', i === _acIndex)
    })
    if (items[_acIndex]) {
      items[_acIndex].scrollIntoView({ block: 'nearest' })
    }
  }
})

// Autocomplete
searchInput.addEventListener('input', function() {
  clearTimeout(_autocompleteTimer)
  _acIndex = -1
  var q = searchInput.value.trim()
  if (q.length < 2) { hideAutocomplete(); return }
  _autocompleteTimer = setTimeout(function() { fetchAutocomplete(q) }, 150)
})
searchInput.addEventListener('blur', function() { setTimeout(hideAutocomplete, 200) })
searchInput.addEventListener('focus', function() {
  var q = searchInput.value.trim()
  if (q.length >= 2) fetchAutocomplete(q)
})

// Click outside → close autocomplete
document.addEventListener('mousedown', function(e) {
  var wrap = document.querySelector('.cs-input-wrap')
  if (wrap && !wrap.contains(e.target)) {
    hideAutocomplete()
  }
})

function hideAutocomplete(): void {
  _acIndex = -1
  autocomplete.style.display = 'none'
  autocomplete.innerHTML = ''
}

async function fetchAutocomplete(q: string): Promise<void> {
  try {
    var res = await fetch('/api/tags/autocomplete?q=' + encodeURIComponent(q))
    if (!res.ok) return
    var tags = await res.json()
    if (!tags || !tags.length) { hideAutocomplete(); return }
    autocomplete.innerHTML = tags.map(function(t) {
      return '<div class="cs-autocomplete-item" data-tag="' + esc(t) + '">' + esc(t) + '</div>'
    }).join('')
    autocomplete.style.display = 'block'
    autocomplete.querySelectorAll('.cs-autocomplete-item').forEach(function(el) {
      el.addEventListener('mousedown', function(e) {
        e.preventDefault()
        searchInput.value = el.dataset.tag
        hideAutocomplete()
        doSearch(el.dataset.tag)
      })
    })
  } catch(_) { hideAutocomplete() }
}

// Search
async function doSearch(query: string): Promise<void> {
  if (_ac) _ac.abort()
  _ac = new AbortController()
  var signal = _ac.signal
  try { window.Lb.close() } catch(e) {}
  hideAutocomplete()
  _apiPage = 1
  _allResults = []
  _currentPage = 1
  _hasMore = true
  _csGrid.setLoading(true)
  if (topBar) topBar.style.display = 'none'
  var bottomBar = document.getElementById('csPaginationBottom')
  if (bottomBar) bottomBar.style.display = 'none'
  var sites = getActiveSites()
  if (!sites) {
    _csGrid.clear()
    grid.innerHTML = '<div class="admin-loading" style="color:var(--text2)">' + _t('contentSearchSelectSource') + '</div>'
    return
  }
  await fetchPage(query, sites, 1)
  var fetchTarget = _pageSize * _FETCH_MULTIPLIER
  while (_allResults.length > 0 && _allResults.length < fetchTarget) {
    var prevLen = _allResults.length
    await fetchPage(query, sites, _apiPage + 1, true)
    if (_allResults.length <= prevLen) break
  }
  loading.style.display = 'none'
}

var aiFilter = document.getElementById('csAiFilter')
if (aiFilter) {
  aiFilter.addEventListener('change', function() {
    var q = searchInput.value.trim()
    if (q) doSearch(q)
  })
}

async function fetchPage(rawQuery: string, sites: string, pageNum: number, keepLoading?: boolean, showLoading?: boolean): Promise<void> {
  if (_ac && _ac.signal.aborted) return
  if (showLoading !== false) loading.style.display = 'block'
  try {
    var filterAi = document.getElementById('csAiFilter') && document.getElementById('csAiFilter').checked
    var url = '/api/content-mgmt/search?q=' + encodeURIComponent(rawQuery) + '&sites=' + encodeURIComponent(sites) + '&page=' + pageNum + (filterAi ? '&filter_ai=1' : '')
    var res = await fetch(url, { signal: _ac.signal })
    if (_ac.signal.aborted) return
    if (!res.ok) {
      var errText = await res.text()
      var errMsg
      try { errMsg = JSON.parse(errText).error || 'HTTP ' + res.status } catch(_) { errMsg = errText || 'HTTP ' + res.status }
      _csGrid.clear()
      grid.innerHTML = '<div class="admin-loading" style="color:var(--danger)">' + _t('contentSearchError') + ': ' + esc(errMsg) + '</div>'
      loading.style.display = 'none'
      return
    }
    var data = await res.json()
    if (_ac.signal.aborted) return
    window._csCatColors = data.cat_colors || {}
    if (data.nhentai_warning) {
      var warnEl = document.getElementById('csNhWarning')
      if (!warnEl) {
        warnEl = document.createElement('div')
        warnEl.id = 'csNhWarning'
        warnEl.style.cssText = 'background:var(--warning,#f59e0b);color:#fff;padding:8px 14px;border-radius:8px;margin-bottom:12px;font-size:13px'
        grid.parentNode.appendChild(warnEl)
      }
      warnEl.textContent = _t('contentSearchNhWarning')
      warnEl.style.display = 'block'
    } else {
      var warnEl = document.getElementById('csNhWarning')
      if (warnEl) warnEl.style.display = 'none'
    }
    if (data.error) {
      _csGrid.clear()
      grid.innerHTML = '<div class="admin-loading" style="color:var(--danger)">' + _t('contentSearchError') + ': ' + esc(data.error) + '</div>'
      loading.style.display = 'none'
      return
    }
    var siteMap = { rule34: 'r34', danbooru: 'dan', nhentai: 'nhentai', ehentai: 'eh', realbooru: 'realbooru', gelbooru: 'gelbooru', e621: 'e621' }
    var newItems = []
    for (var siteKey in (data.results || {})) {
      var siteData = data.results[siteKey]
      var shortName = siteMap[siteKey] || siteKey
      var items = siteData.results || []
      items.forEach(function(r) { r._source = shortName; newItems.push(r) })
    }
    if (!newItems.length) {
      _hasMore = false
      if (_allResults.length === 0) {
        _csGrid.setEmpty(true)
        loading.style.display = 'none'
        return
      }
      if (!keepLoading) loading.style.display = 'none'
      return
    }
    _apiPage = pageNum
    var seen = new Set(_allResults.map(function(r) { return r._source + ':' + r.id }))
    var unique = newItems.filter(function(r) {
      var key = r._source + ':' + (r.id || '')
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    _allResults = _allResults.concat(unique)
    var totalPages = Math.max(1, Math.ceil(_allResults.length / _pageSize))
    renderPage()
    // Show total count from each source
    var totalCounts = []
    for (var sk in (data.results || {})) {
      var sd = data.results[sk]
      var st = sd.total || 0
      if (st > 0) {
        var siteLabel = _sourceLabels[sk] || sk
        totalCounts.push(siteLabel + ': ' + st)
      }
    }
    var csTotal = document.getElementById('csTotal')
    if (!csTotal) {
      csTotal = document.createElement('div')
      csTotal.id = 'csTotal'
      grid.parentNode.appendChild(csTotal)
    }
    csTotal.textContent = totalCounts.length ? 'Total: ' + totalCounts.join(' | ') : ''
  } catch(e) {
    if (e.name === 'AbortError' || (_ac && _ac.signal.aborted)) return
    _csGrid.clear()
    grid.innerHTML = '<div class="admin-loading" style="color:var(--danger)">' + esc(e.message) + '</div>'
  }
  if (!keepLoading) loading.style.display = 'none'
}

function renderPage(): void {
  var start = (_currentPage - 1) * _pageSize
  var end = Math.min(start + _pageSize, _allResults.length)
  var pageItems = _allResults.slice(start, end)
  _csPageStart = start
  _csGrid.render(pageItems)
  var totalPages = Math.max(1, Math.ceil(_allResults.length / _pageSize))
  prevBtn.disabled = _currentPage <= 1
  nextBtn.disabled = _currentPage >= totalPages
  if (prevBtnBottom) prevBtnBottom.disabled = prevBtn.disabled
  if (nextBtnBottom) nextBtnBottom.disabled = nextBtn.disabled
  if (topBar) topBar.style.display = 'flex'
  var bottomBar = document.getElementById('csPaginationBottom')
  if (bottomBar) bottomBar.style.display = 'flex'
  renderPageNumbers(totalPages)
}

function renderPageNumbers(totalPages: number): void {
  var html = ''
  var maxVisible = 7
  var start = 1, end = totalPages
  if (totalPages > maxVisible) {
    var half = Math.floor(maxVisible / 2)
    if (_currentPage <= half + 1) { end = maxVisible }
    else if (_currentPage >= totalPages - half) { start = totalPages - maxVisible + 1 }
    else { start = _currentPage - half; end = _currentPage + half }
  }
  if (start > 1) {
    html += '<button class="page-num" data-page="1">1</button>'
    if (start > 2) html += '<span class="page-num-ellipsis">...</span>'
  }
  for (var i = start; i <= end; i++) {
    html += '<button class="page-num' + (i === _currentPage ? ' active' : '') + '" data-page="' + i + '">' + i + '</button>'
  }
  if (end < totalPages) {
    if (end < totalPages - 1) html += '<span class="page-num-ellipsis">...</span>'
    html += '<button class="page-num" data-page="' + totalPages + '">' + totalPages + '</button>'
  }
  if (pageNumbersTopEl) pageNumbersTopEl.innerHTML = html
  if (pageNumbersTopEl) {
    pageNumbersTopEl.querySelectorAll('.page-num').forEach(function(btn) {
      btn.addEventListener('click', function() {
        goToPage(parseInt(btn.dataset.page))
      })
    })
  }
  if (pageNumbersBottomEl) pageNumbersBottomEl.innerHTML = html
  if (pageNumbersBottomEl) {
    pageNumbersBottomEl.querySelectorAll('.page-num').forEach(function(btn) {
      btn.addEventListener('click', function() {
        goToPage(parseInt(btn.dataset.page))
      })
    })
  }
}

async function goToPage(page: number): Promise<void> {
  if (_pageAc) _pageAc.abort()
  var ac = new AbortController()
  _pageAc = ac
  var signal = ac.signal
  var totalPages = Math.max(1, Math.ceil(_allResults.length / _pageSize))
  _currentPage = Math.max(1, Math.min(page, totalPages))
  var fetchTarget = _currentPage * _pageSize + _pageSize * _FETCH_MULTIPLIER / 2
  if (_allResults.length < fetchTarget && _hasMore) {
    var q = searchInput.value.trim()
    var sites = getActiveSites()
    if (q && sites) {
      var needed = fetchTarget - _allResults.length
      var apiPagesNeeded = Math.ceil(needed / 30) + 1
      for (var i = 0; i < apiPagesNeeded; i++) {
        if (_allResults.length >= _currentPage * _pageSize + _pageSize * _FETCH_MULTIPLIER) break
        if (signal.aborted) return
        var prevLen = _allResults.length
        await fetchPage(q, sites, _apiPage + 1, true, false)
        if (_allResults.length <= prevLen) break
      }
    }
  }
  loading.style.display = 'none'
  if (!signal.aborted) renderPage()
}

// Pagination

if (prevBtnTop) {
  prevBtnTop.addEventListener('click', function() {
    goToPage(_currentPage - 1)
  })
}
if (nextBtnTop) {
  nextBtnTop.addEventListener('click', function() {
    goToPage(_currentPage + 1)
  })
}
if (prevBtnBottom) {
  prevBtnBottom.addEventListener('click', function() {
    goToPage(_currentPage - 1)
  })
}
if (nextBtnBottom) {
  nextBtnBottom.addEventListener('click', function() {
    goToPage(_currentPage + 1)
  })
}

function buildPreviewGrid(fps: CsFilePreview[]): string {
  if (!fps || fps.length === 0) return '';
  var fp = fps[0];
  var src = fp.preview_url || fp.url || '';
  return src ? '<img src="' + esc(src) + '" alt="" loading="lazy" class="cs-preview" onerror="this.style.display=\'none\'">' : '';
}

// Card HTML — MV .file-card style with multi-file preview support
function cardHTML(r: CsResultWithSource): string {
  var fps = r.file_previews && r.file_previews.length > 0 ? r.file_previews : null
  var previewHtml = ''
  var fileCount = r.file_count || (fps ? fps.length : 1)
  var hasVideo = fps ? fps.some(function(fp) { return fp.type === 'video' }) : false
  var moreCount = (fps && fps.length > 1 && _sourcesTypes[r._source] === 'gallery') ? fps.length - 1 : 0;
  if (fps && fps.length > 0 && _sourcesTypes[r._source] === 'gallery') {
    previewHtml = buildPreviewGrid(fps)
  } else {
    var imgSrc = r.preview_url || r.large_file_url || r.sample_url || r.thumbnail || r.file_url || ''
    previewHtml = imgSrc ? '<img src="' + esc(imgSrc) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">' : ''
  }
  var tagsStr = Array.isArray(r.tags) ? r.tags.join(', ') : (r.tags || '')
  var sourceLabel = _sourceLabels[r._source] || r._source
  var truncatedTags = tagsStr.length > 80 ? tagsStr.slice(0, 80) + '...' : tagsStr
  var fcBadge = (_sourcesTypes[r._source] !== 'gallery' && fileCount > 1) ? '<span class="fc-badge">' + fileCount + ' files</span>' : ''
  var vidBadge = hasVideo ? '<span class="vid-badge"><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5,3 19,12 5,21"/></svg></span>' : ''
  var moreHtml = moreCount > 0 ? '<div class="cs-more-files">+' + moreCount + ' more files</div>' : ''
  return '<div class="file-card"' + (_sourcesTypes[r._source] === 'gallery' ? ' data-gid="' + esc(r.id) + '"' : '') + '>' +
    '<div class="file-card-thumb">' +
      previewHtml +
      fcBadge +
      vidBadge +
    '</div>' +
    '<div class="file-card-body">' +
    '<div class="file-card-content">' +
    '<div class="file-card-name">#' + esc(String(r.id)) + ' \u00B7 ' + sourceLabel + '</div>' +
    '<div class="file-card-tags">' +
    '<span class="tag-chip" style="font-size:10px;padding:1px 5px;border-radius:4px;background:var(--surface2);color:var(--text2)">' + esc(truncatedTags || 'no tags') + '</span>' +
    '</div>' +
    '</div>' + moreHtml + '</div></div>'
}

// Skeleton
function renderSkeletons(n: number): string {
  var html = ''
  for (var i = 0; i < n; i++) {
    html += '<div class="cs-skeleton"><div class="cs-skeleton-thumb"></div><div class="cs-skeleton-body"><div class="cs-skeleton-line"></div><div class="cs-skeleton-line"></div></div></div>'
  }
  return html
}

// SharedGrid
_csGrid = new SharedGrid(grid, {
  getItemHtml: function(r) { return cardHTML(r) },
  onItemClick: function(item, idx) { showLightbox(_csPageStart + idx) },
  layout: 'masonry',
  loadingHtml: '<div class="shared-grid-loading cs-grid-loading">' + renderSkeletons(12) + '</div>',
  emptyHtml: '<div class="shared-grid-empty">' + _t('mediaDirEmpty') + '</div>'
})

var _csLb: CsLbInstance | null = null;
function _buildCsLbOpts(catList: CsCatItem[], tagToCat: Record<string, string>): CsLbOpts {
  return {
    prefix: 'cs',
    tagPanel: true,
    readonly: true,
    mediaUrlFn: function(path) { return path; },
    nameFn: function(item) { return item._displayName || ''; },
    onSaveTags: function(path, tags) { return Promise.resolve({ok: true}) },
    getCatListFn: function() { return catList; },
    getTagCategoryNameFn: function(tag) { return tagToCat[tag] || ''; },
    downloadLabelFn: function(file) {
      var site = file._sourceSite || 'unknown';
      return '\u2B07 ' + _t('contentSearchDownload').replace('{site}', site);
    },
    onDownload: function(file) {
      var src = file._source || 'unknown';

      function pollTask(taskId, onDone) {
        var iv = setInterval(function() {
          fetch('/api/content-mgmt/search/task/' + taskId)
            .then(function(r) { return r.json(); })
            .then(function(status) {
              if (status.status === 'completed') {
                clearInterval(iv);
                onDone(null, status.result);
              } else if (status.status === 'failed') {
                clearInterval(iv);
                onDone(status.message || _t('downloadFailed'));
              } else if (status.status === 'running' && status.total > 0) {
                toast(_t('downloadRunning').replace('{p}', status.progress || 0).replace('{t}', status.total), 'info');
              }
            }).catch(function() {});
        }, 2000);
      }

      function _doPluginDownload(payload) {
        fetch('/api/content-mgmt/search/download-plugin-async', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(payload)
        }).then(function(r) { return r.json(); }).then(function(data) {
          if (data.error) { toast(data.error, 'error'); return; }
          toast(_t('downloadStarted'), 'info');
          pollTask(data.task_id, function(err, result) {
            if (err) { toast(err, 'error'); return; }
            var msg = _t('downloadCompleted').replace('{count}', (result && result.count) || 0);
            if (result && result.comics_id) {
              msg += ' <a href="/comics/view?id=' + result.comics_id + '" style="color:#fff;text-decoration:underline">' + _t('contentSearchViewComics') + '</a>';
            }
            toast(msg, 'success');
          });
        });
      }

      function _showPluginDownloadModal(payload, imageCount) {
        var existing = document.getElementById('jrDownloadModal');
        if (existing) existing.remove();

        var titleText = _t('download') + ': ' + imageCount + ' images';
        var descText = 'This post has ' + imageCount + ' images. Choose download mode:';

        var overlay = document.createElement('div');
        overlay.id = 'jrDownloadModal';
        overlay.className = 'dl-modal-overlay open';
        overlay.innerHTML =
          '<div class="overlay-bg"></div>' +
          '<div class="dl-modal">' +
            '<div class="dl-modal-header">' +
              '<h2>' + titleText + '</h2>' +
              '<button class="dl-modal-close">&times;</button>' +
            '</div>' +
            '<div class="dl-modal-body">' +
              '<p class="dl-modal-desc">' + descText + '</p>' +
              '<div class="dl-modal-pack-options" style="display:none">' +
                '<label>Pack name (optional)</label>' +
                '<input type="text" class="dl-pack-name" placeholder="e.g. My favourite set" maxlength="200">' +
              '</div>' +
            '</div>' +
            '<div class="dl-modal-footer">' +
              '<button class="dl-btn-individual btn btn-primary">\u2B07 Individual Files</button>' +
              '<button class="dl-btn-pack btn btn-primary">\uD83D\uDCE6 Create Art Pack</button>' +
              '<button class="dl-modal-cancel">Cancel</button>' +
            '</div>' +
          '</div>';
        document.body.appendChild(overlay);

        var packOptions = overlay.querySelector('.dl-modal-pack-options');
        var btnIndividual = overlay.querySelector('.dl-btn-individual');
        var btnPack = overlay.querySelector('.dl-btn-pack');
        var btnCancel = overlay.querySelector('.dl-modal-cancel');
        var btnClose = overlay.querySelector('.dl-modal-close');
        var overlayBg = overlay.querySelector('.overlay-bg');

        function closeModal() { overlay.remove(); }

        overlayBg.addEventListener('click', closeModal);
        btnClose.addEventListener('click', closeModal);
        btnCancel.addEventListener('click', closeModal);

        btnIndividual.addEventListener('click', function() {
          closeModal();
          var indPayload = Object.assign({}, payload, { request_comic: false });
          _doPluginDownload(indPayload);
        });

        btnPack.addEventListener('click', function() {
          if (packOptions.style.display === 'none') {
            packOptions.style.display = '';
            btnPack.classList.add('active');
            return;
          }
          var nameInput = overlay.querySelector('.dl-pack-name');
          var comicTitle = nameInput ? nameInput.value.trim() : '';
          var dlPayload = Object.assign({}, payload, { request_comic: true });
          if (comicTitle) dlPayload.comic_title = comicTitle;
          closeModal();
          _doPluginDownload(dlPayload);
        });
      }

      // NHentai: download ALL pages of the gallery
      if (file._gid && file._mid) {
        var gid = file._gid;
        var payload = {
          source: 'nhentai',
          gid: gid,
          media_id: file._mid,
          num_pages: file._numPages || 1,
          title: file._galleryTitle || '',
          tags: file.tags || '',
        };

        var checkUrl = '/api/content-mgmt/search/check-manga-dir?gid=' + encodeURIComponent(gid) +
          '&media_id=' + encodeURIComponent(file._mid) +
          '&title=' + encodeURIComponent(file._galleryTitle || '');
        fetch(checkUrl).then(function(r) { return r.json(); }).then(function(check) {
          if (check.error) { toast(check.error, 'error'); return; }

          if (check.exists && !confirm(_t('downloadExists') + '\n' + check.dir + '\n\n' + _t('downloadOverwrite'))) {
            toast(_t('downloadCancelled'), 'info');
            return;
          }

          payload.overwrite = check.exists;

          fetch('/api/content-mgmt/search/download-manga-async', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload)
          }).then(function(r) { return r.json(); }).then(function(data) {
            if (data.error) { toast(data.error, 'error'); return; }
            toast(_t('downloadStarted'), 'info');
            pollTask(data.task_id, function(err, result) {
              if (err) { toast(err, 'error'); return; }
              var msg = _t('downloadCompleted').replace('{count}', (result && result.count) || 0);
              if (result && result.comics_id) {
                msg += ' <a href="/comics/view?id=' + result.comics_id + '" style="color:#fff;text-decoration:underline">' + _t('contentSearchViewComics') + '</a>';
              }
              toast(msg, 'success');
            });
          });
        });
        return;
      } else if (_sourcesTypes[file._source] === 'gallery' && file._gid) {
        var payload = {
          source: file._source,
          url: file._galleryUrl || '',
          title: file._galleryTitle || '',
          tags: file.tags || '',
        };

        if (_sourcesTypes[file._source] === 'gallery' && file._pageUrls && file._pageUrls.length > 1) {
          _showPluginDownloadModal(payload, file._pageUrls.length);
          return;
        }

        _doPluginDownload(payload);
        return;
      }

      var payload = {
        url: file.path,
        source: src.toLowerCase(),
        tags: file.tags || '',
        tags_by_category: file._tagsByCategory || {}
      };
      fetch('/api/content-mgmt/search/download-async', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload)
      }).then(function(r) { return r.json(); }).then(function(data) {
        if (data.error) { toast(data.error, 'error'); return; }
        toast(_t('downloadStarted'), 'info');
        pollTask(data.task_id, function(err, result) {
          if (err) { toast(err, 'error'); return; }
          toast(_t('downloadCompleted').replace('{count}', '1'), 'success');
        });
      });
    },
    onRenderMedia: function(file, media, lb) {
      _csLb = lb;
      var oldViewer = document.getElementById(lb._id('MangaViewer'));
      if (oldViewer && oldViewer._kbCleanup) { oldViewer._kbCleanup(); }
      var oldGal = document.getElementById(lb._id('GalleryViewer'));
      if (oldGal && oldGal._kbCleanup) { oldGal._kbCleanup(); }
      if (media._kbCleanup) { media._kbCleanup(); }
      // NHentai multi-page manga viewer
      if (file._gid && file._mid) {
        var doFetchGallery = function(cb) {
          fetch('/api/content-mgmt/search/nhentai-gallery?gid=' + file._gid)
            .then(function(r) { return r.json(); })
            .then(function(meta) {
              if (!meta || meta.error) { cb && cb(); return; }
              file._galleryTitle = meta.title || file._galleryTitle;
              file._displayName = meta.title || file._displayName;
              if (meta.page_urls && meta.page_urls.length) {
                file._pageUrls = meta.page_urls;
                file._numPages = meta.num_pages || meta.page_urls.length;
                var tbc = {};
                if (meta.tag_artist && meta.tag_artist.length) tbc.artist = meta.tag_artist;
                if (meta.tag_character && meta.tag_character.length) tbc.character = meta.tag_character;
                if (meta.tag_copyright && meta.tag_copyright.length) tbc.copyright = meta.tag_copyright;
                if (meta.tag_general && meta.tag_general.length) tbc.general = meta.tag_general;
                if (meta.tag_language && meta.tag_language.length) tbc.language = meta.tag_language;
                if (meta.tag_category && meta.tag_category.length) tbc.category = meta.tag_category;
                file._tagsByCategory = tbc;
                if (meta.tags && meta.tags.length) file.tags = meta.tags.map(function(t) { return typeof t === "string" ? t : t.name; }).join(', ');
                updateNhCategories(lb, tbc);
              }
              cb && cb();
            })
            .catch(function() { cb && cb(); });
        };
        if (!file._pageUrls || file._pageUrls.length === 0) {
          if (file._galleryFetched) { return false; }
          file._galleryFetched = true;
          doFetchGallery(function() {
            var overlay = document.getElementById('csOverlay');
            if (overlay && overlay.classList.contains('open') && file._pageUrls && file._pageUrls.length) lb._renderContent(true);
          });
          return false;
        }
        buildMangaViewer(file, media, lb);
        renderMetadata(lb, file);
        return true;
      } else if (_sourcesTypes[file._source] === 'gallery' && file._gid && file._galleryUrl) {
        var doFetchGallery = function(cb) {
          fetch('/api/content-mgmt/search/plugin-gallery?site=' + encodeURIComponent(file._source) + '&url=' + encodeURIComponent(file._galleryUrl))
            .then(function(r) { return r.json(); })
            .then(function(meta) {
              if (!meta || meta.error) { cb && cb(); return; }
              file._galleryTitle = meta.title || file._galleryTitle;
              file._displayName = meta.title || file._displayName;
              if (meta.page_urls && meta.page_urls.length) {
                file._pageUrls = meta.page_urls;
                file._pageTypes = meta.page_types || [];
                file._pagePosters = meta.page_posters || [];
                file._numPages = meta.num_pages || meta.page_urls.length;
                if (meta.tags && meta.tags.length) file.tags = meta.tags.map(function(t) { return typeof t === 'string' ? t : t.name; }).join(', ');
              }
              file._galleryType = meta.gallery_type || 'manga';
              cb && cb();
            })
            .catch(function() { cb && cb(); });
        };
        if (!file._pageUrls || file._pageUrls.length === 0) {
          if (file._galleryFetched) { return false; }
          file._galleryFetched = true;
          doFetchGallery(function() {
            var overlay = document.getElementById('csOverlay');
            if (overlay && overlay.classList.contains('open') && file._pageUrls && file._pageUrls.length) lb._renderContent(true);
          });
          return false;
        }
        if (_sourcesTypes[file._source] === 'gallery') {
          if (file._pageUrls.length === 1) {
            var pageType = (file._pageTypes || [])[0];
            if (pageType === 'video') {
              var videoEl = document.createElement('video');
              videoEl.src = file._pageUrls[0];
              videoEl.poster = (file._pagePosters || [])[0] || '';
              videoEl.controls = true;
              videoEl.autoplay = true;
              videoEl.preload = 'auto';
              videoEl.style.cssText = 'min-width:0;max-width:100%;height:100%;object-fit:contain;border-radius:2px';
              videoEl.onerror = function() {
                videoEl.style.display = 'none';
                var fb = document.createElement('div');
                fb.textContent = '⚠ Failed to load video';
                fb.style.cssText = 'display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-secondary,#888);font-size:14px';
                media.appendChild(fb);
              };
              media.innerHTML = '';
              media.appendChild(videoEl);
            } else {
              var imgEl = document.createElement('img');
              imgEl.src = file._pageUrls[0];
              imgEl.style.cssText = 'min-width:0;max-width:100%;height:100%;object-fit:contain;border-radius:2px';
              imgEl.loading = 'lazy';
              media.innerHTML = '';
              media.appendChild(imgEl);
            }
            renderMetadata(lb, file);
            return true;
          }
          // Multi-page: choose viewer based on gallery_type
          if (file._galleryType === 'spread') {
            buildGalleryViewer(file, media, lb);
          } else {
            buildMangaViewer(file, media, lb);
          }
        } else {
          buildMangaViewer(file, media, lb);
        }
        renderMetadata(lb, file);
        return true;
      }
      return false;
    },
    onOpenSource: function(file) {
      return file._sourceUrl || null;
    }
  }
}

// Lazy-load manga viewer helpers
function buildMangaViewer(file: CsLightboxItem, media: HTMLElement, lb: CsLbInstance): void {
  var CHUNK = 10;
  var totalPages = file._pageUrls.length;
  var totalSpreads = Math.ceil(totalPages / 2);
  var currentSpread = 0;
  var loadedUpTo = 0;

  media.innerHTML =
    '<div class="lb-manga-viewer" id="' + lb._id('MangaViewer') + '">' +
      '<div class="manga-track" id="' + lb._id('MangaTrack') + '"></div>' +
      '<button class="manga-nav manga-prev" id="' + lb._id('MangaPrev') + '"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M15 18l-6-6 6-6"/></svg></button>' +
      '<button class="manga-nav manga-next" id="' + lb._id('MangaNext') + '"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M9 18l6-6-6-6"/></svg></button>' +
      '<span class="manga-counter" id="' + lb._id('MangaCounter') + '">1 / ' + totalSpreads + '</span>' +
    '</div>';

  var viewerEl = document.getElementById(lb._id('MangaViewer'));
  var track = document.getElementById(lb._id('MangaTrack'));
  var prevBtn = document.getElementById(lb._id('MangaPrev'));
  var nextBtn = document.getElementById(lb._id('MangaNext'));
  var counterEl = document.getElementById(lb._id('MangaCounter'));

  viewerEl.style.cssText = 'width:100%;height:100%;position:relative;display:flex;overflow:hidden';
  track.style.cssText = 'display:flex;height:100%;gap:3px;transition:transform .25s cubic-bezier(.4,0,.2,1)';
  prevBtn.style.cssText = 'position:absolute;top:50%;left:8px;transform:translateY(-50%);z-index:10;background:rgba(0,0,0,.5);border:none;color:#fff;width:40px;height:40px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s';
  nextBtn.style.cssText = 'position:absolute;top:50%;right:8px;transform:translateY(-50%);z-index:10;background:rgba(0,0,0,.5);border:none;color:#fff;width:40px;height:40px;border-radius:50%;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .15s';
  counterEl.style.cssText = 'position:absolute;bottom:12px;left:50%;transform:translateX(-50%);z-index:10;background:rgba(0,0,0,.7);color:#fff;padding:4px 14px;border-radius:12px;font-size:13px;font-weight:600;pointer-events:none';

  lb._sizeLb(Math.min(window.innerWidth - 60, 1400), window.innerHeight * 0.92);
  media.style.overflow = 'hidden';

  function createMediaElement(url, type, poster) {
    if (type === 'video') {
      var vid = document.createElement('video');
      vid.src = url;
      vid.poster = poster || '';
      vid.controls = true;
      vid.preload = 'none';
      vid.style.cssText = 'max-height:100%;max-width:calc(50% - 2px);object-fit:contain;border-radius:2px';
      return vid;
    }
    var img = document.createElement('img');
    img.src = url;
    img.style.cssText = 'max-height:100%;max-width:calc(50% - 2px);object-fit:contain;border-radius:2px';
    img.loading = 'lazy';
    return img;
  }

  function loadSpreads() {
    if (loadedUpTo >= totalPages) return;
    var start = loadedUpTo;
    var count = Math.min(CHUNK, totalPages - loadedUpTo);
    for (var i = 0; i < count; i += 2) {
      var spread = document.createElement('div');
      spread.className = 'manga-spread';
      spread.style.cssText = 'flex:0 0 100%;height:100%;display:flex;justify-content:center;align-items:center;gap:3px';
      var idx1 = start + i;
      if (idx1 < totalPages) {
        var el1 = createMediaElement(
          file._pageUrls[idx1],
          file._pageTypes && file._pageTypes[idx1],
          file._pagePosters && file._pagePosters[idx1]
        );
        spread.appendChild(el1);
      }
      var idx2 = start + i + 1;
      if (idx2 < totalPages) {
        var el2 = createMediaElement(
          file._pageUrls[idx2],
          file._pageTypes && file._pageTypes[idx2],
          file._pagePosters && file._pagePosters[idx2]
        );
        spread.appendChild(el2);
      }
      track.appendChild(spread);
    }
    loadedUpTo = start + count;
  }

  function goToSpread(idx) {
    if (idx < 0) idx = 0;
    if (idx >= totalSpreads) idx = totalSpreads - 1;
    if (idx === currentSpread) return;
    currentSpread = idx;
    track.style.transform = 'translateX(-' + (idx * 100) + '%)';
    updateCounter();
    if (loadedUpTo < totalPages && currentSpread >= Math.floor(loadedUpTo / 2) - 2) {
      loadSpreads();
    }
  }

  function updateCounter() {
    var pageStart = currentSpread * 2 + 1;
    var pageEnd = Math.min(pageStart + 1, totalPages);
    var label = pageStart === pageEnd ? pageStart + ' / ' + totalPages : pageStart + '-' + pageEnd + ' / ' + totalPages;
    counterEl.textContent = label;
    var posEl = lb._el('Position');
    if (posEl) posEl.textContent = label;
  }

  loadSpreads();
  updateCounter();

  prevBtn.addEventListener('click', function() { goToSpread(currentSpread - 1); });
  nextBtn.addEventListener('click', function() { goToSpread(currentSpread + 1); });
  prevBtn.addEventListener('mouseenter', function() { this.style.background = 'rgba(0,0,0,.8)'; });
  prevBtn.addEventListener('mouseleave', function() { this.style.background = 'rgba(0,0,0,.5)'; });
  nextBtn.addEventListener('mouseenter', function() { this.style.background = 'rgba(0,0,0,.8)'; });
  nextBtn.addEventListener('mouseleave', function() { this.style.background = 'rgba(0,0,0,.5)'; });

  var kbHandler = function(e) {
    var v = document.getElementById(lb._id('MangaViewer'));
    if (!v) return;
    if (e.key === 'PageUp') { e.preventDefault(); goToSpread(currentSpread - 1); }
    if (e.key === 'PageDown') { e.preventDefault(); goToSpread(currentSpread + 1); }
  };
  document.addEventListener('keydown', kbHandler);
  viewerEl._kbCleanup = function() { document.removeEventListener('keydown', kbHandler); };
}

// Spread gallery viewer: 2 files per spread, side by side, full height
function buildGalleryViewer(file: CsLightboxItem, media: HTMLElement, lb: CsLbInstance): void {
  var total = file._pageUrls.length;
  var numSpreads = Math.ceil(total / 2);
  var curSpread = 0;

  media.innerHTML = '';
  media.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden';

  var track = document.createElement('div');
  track.style.cssText = 'display:flex;height:100%;transition:transform .25s cubic-bezier(.4,0,.2,1)';
  media.appendChild(track);

  for (var s = 0; s < numSpreads; s++) {
    var spread = document.createElement('div');
    var start = s * 2;
    var end = Math.min(start + 2, total);
    var cnt = end - start;
    spread.style.cssText = 'flex:0 0 100%;height:100%;display:flex;flex-direction:row;align-items:center;justify-content:center;box-sizing:border-box';
    for (var i = start; i < end; i++) {
      var url = file._pageUrls[i];
      var type = file._pageTypes && file._pageTypes[i];
      var poster = file._pagePosters && file._pagePosters[i];
      var el;
      if (type === 'video') {
        el = document.createElement('video');
        el.src = url;
        el.poster = poster || '';
        el.controls = true;
        el.preload = 'none';
      } else {
        el = document.createElement('img');
        el.src = url;
        el.loading = 'eager';
      }
      el.style.cssText = 'max-height:100%;max-width:calc(50% - 2px);object-fit:contain;flex:none;display:block';
      spread.appendChild(el);
    }
    track.appendChild(spread);
  }

  function fitLb() {
    var spread = track.children[curSpread];
    if (!spread) return;
    var imgs = spread.querySelectorAll('img');
    var sumAspect = 0;
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (img.naturalWidth && img.naturalHeight) {
        sumAspect += img.naturalWidth / img.naturalHeight;
      }
    }
    if (sumAspect > 0) {
      // Calculate proportional width at viewport height, DON'T constrain to maxW
      var boxH = window.innerHeight * 0.9;
      var mediaW = boxH * sumAspect;
      var panelEl = lb._el('Panel');
      var panelW = panelEl ? panelEl.offsetWidth : 0;
      var box = document.querySelector('#' + lb._id('Overlay') + ' .lightbox-content');
      if (box) {
        box.style.width = (mediaW + panelW) + 'px';
        box.style.height = boxH + 'px';
      }
    }
  }

  function layoutCurrentSpread() {
    var spread = track.children[curSpread];
    if (!spread) return;
    var imgs = spread.querySelectorAll('img');
    if (imgs.length === 0) return;
    var availW = spread.clientWidth;
    var availH = spread.clientHeight;
    if (availW <= 0 || availH <= 0) return;
    
    var items = [];
    var sumAspect = 0;
    
    for (var i = 0; i < imgs.length; i++) {
      var el = imgs[i];
      var iw = el.naturalWidth || 100;
      var ih = el.naturalHeight || 100;
      if (iw <= 0 || ih <= 0) return;
      sumAspect += iw / ih;
      items.push({el: el, iw: iw, ih: ih});
    }
    
    if (items.length === 0) return;
    
    // Single image: let CSS handle it with max-width constraint
    if (items.length === 1) {
      items[0].el.style.cssText = 'height:100%;width:auto;object-fit:contain;flex:none;display:block;max-width:100%';
      return;
    }
    
    // Multiple images: use sum of aspect ratios (same as fitLb)
    var needH = Math.min(availH - 2, (availW - 4) / sumAspect);
    
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var w = needH * (item.iw / item.ih);
      item.el.style.width = w + 'px';
      item.el.style.height = needH + 'px';
      item.el.style.flex = 'none';
      item.el.style.maxWidth = 'none';
      item.el.style.maxHeight = 'none';
    }
  }

  function goTo(idx) {
    if (idx < 0) idx = 0;
    if (idx >= numSpreads) idx = numSpreads - 1;
    curSpread = idx;
    track.style.transform = 'translateX(-' + (idx * 100) + '%)';
    if (counter) counter.textContent = (curSpread + 1) + ' / ' + numSpreads;
    // Hide spread until images load, then show + resize once
    var spread = track.children[curSpread];
    if (spread) {
      spread.style.opacity = '0';
      var imgs = spread.querySelectorAll('img');
      var need = imgs.length, done = 0;
      var scheduled = false;
      if (need === 0) { spread.style.opacity = ''; fitLb(); return; }
      var onDone = function() { if (scheduled) return; done++; if (done >= need) { scheduled = true; (function tryLb() { fitLb(); requestAnimationFrame(function(){ layoutCurrentSpread(); var _all = true; for (var _i = 0; _i < imgs.length; _i++) { if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) { _all = false; break; } } if (_all) { spread.style.opacity = ''; } else { requestAnimationFrame(tryLb); } }); })(); } };
      for (var i = 0; i < need; i++) {
        imgs[i].onload = onDone;
        imgs[i].onerror = onDone;
        if (imgs[i].complete) { done++; }
      }
      if (done >= need && !scheduled) { scheduled = true; (function tryLb() { fitLb(); requestAnimationFrame(function(){ layoutCurrentSpread(); var _all = true; for (var _i = 0; _i < imgs.length; _i++) { if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) { _all = false; break; } } if (_all) { spread.style.opacity = ''; } else { requestAnimationFrame(tryLb); } }); })(); }
    }
  }

  // Hide first spread until images load, then show + resize
  (function() {
    var first = track.children[0];
    if (!first) return;
    first.style.opacity = '0';
    var imgs = first.querySelectorAll('img');
    var need = imgs.length, done = 0;
    var scheduled = false;
    if (need === 0) { first.style.opacity = ''; fitLb(); return; }
    var onDone = function() { if (scheduled) return; done++; if (done >= need) { scheduled = true; (function tryLb() { fitLb(); requestAnimationFrame(function(){ layoutCurrentSpread(); var _all = true; for (var _i = 0; _i < imgs.length; _i++) { if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) { _all = false; break; } } if (_all) { first.style.opacity = ''; } else { requestAnimationFrame(tryLb); } }); })(); } };
    for (var i = 0; i < need; i++) {
      imgs[i].onload = onDone;
      imgs[i].onerror = onDone;
      if (imgs[i].complete) { done++; }
    }
    if (done >= need && !scheduled) { scheduled = true; (function tryLb() { fitLb(); requestAnimationFrame(function(){ layoutCurrentSpread(); var _all = true; for (var _i = 0; _i < imgs.length; _i++) { if (imgs[_i] instanceof HTMLImageElement && imgs[_i].complete && !imgs[_i].naturalWidth) { _all = false; break; } } if (_all) { first.style.opacity = ''; } else { requestAnimationFrame(tryLb); } }); })(); }
  })();

  var counter = null;
  if (numSpreads > 1) {
    counter = document.createElement('div');
    counter.textContent = '1 / ' + numSpreads;
    counter.style.cssText = 'position:absolute;bottom:12px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.55);color:#fff;padding:3px 10px;border-radius:10px;font-size:12px;pointer-events:none;z-index:5;font-family:sans-serif';
    media.appendChild(counter);
  }

  // Click zones for spread navigation
  if (numSpreads > 1) {
    var prevZone = document.createElement('div');
    prevZone.style.cssText = 'position:absolute;left:0;top:0;width:33%;height:100%;cursor:w-resize;z-index:2';
    prevZone.addEventListener('click', function(e) { e.stopPropagation(); goTo(curSpread - 1); });
    media.appendChild(prevZone);

    var nextZone = document.createElement('div');
    nextZone.style.cssText = 'position:absolute;right:0;top:0;width:33%;height:100%;cursor:e-resize;z-index:2';
    nextZone.addEventListener('click', function(e) { e.stopPropagation(); goTo(curSpread + 1); });
    media.appendChild(nextZone);
  }

  // Capture-phase keyboard: intercept before lightbox handler
  var kb = function(e) {
    if (e.key === 'PageUp' && curSpread > 0) {
      e.preventDefault();
      e.stopImmediatePropagation();
      goTo(curSpread - 1);
      return;
    }
    if (e.key === 'PageDown' && curSpread < numSpreads - 1) {
      e.preventDefault();
      e.stopImmediatePropagation();
      goTo(curSpread + 1);
      return;
    }
  };
  document.addEventListener('keydown', kb, true);

  var onResize = function() {
    fitLb();
    layoutCurrentSpread();
  };
  window.addEventListener('resize', onResize);

  var _origCleanup = media._kbCleanup || function(){};
  media._kbCleanup = function() {
    _origCleanup();
    document.removeEventListener('keydown', kb, true);
    window.removeEventListener('resize', onResize);
  };
}

function updateNhCategories(lb: CsLbInstance, tbc: Record<string, string[]>): void {
  var curCatList = lb._getCatListFn ? lb._getCatListFn() : [];
  var newCats = {};
  curCatList.forEach(function(c) { newCats[c.name] = true; });
  var fallbackColors = {artist:'#ff4444',character:'#44cc44',copyright:'#4488ff',general:'#cccccc',meta:'#999999',language:'#aa66cc',category:'#ffaa00',uncategorized:'#666666'};
  var hasNew = false;
  for (var cat in tbc) {
    if (!newCats[cat]) { newCats[cat] = true; hasNew = true; }
  }
  if (hasNew) {
    var fc = window._csCatColors || {};
    var updatedCatList = Object.keys(newCats).map(function(n) {
      return {name: n, color: (fc[n] || fallbackColors[n] || '#888')};
    });
    lb._getCatListFn = function() { return updatedCatList; };
    var mergedTagToCat = {};
    _allResults.forEach(function(r) {
      var rbc = r.tags_by_category || {};
      for (var rc in rbc) rbc[rc].forEach(function(t) { mergedTagToCat[t] = rc; });
    });
    for (var cat2 in tbc) tbc[cat2].forEach(function(t) { mergedTagToCat[t] = cat2; });
    lb._getTagCategoryNameFn = function(tag) { return mergedTagToCat[tag] || ''; };
  }
}

function _enrichItemWithMetadata(item: CsLightboxItem, r: CsResultWithSource): void {
  // Extract author, avatar_url, created_at from result based on source
  var author = r.author || '';
  var avatar = r.avatar_url || '';
  var date = r.created_at || '';

  // For gallery plugins: author and avatar_url come directly from the search result
  // For Danbooru: author comes from tag_artist parsing (already done in C.1 backend)
  // For Rule34/NHentai: author comes from tag parsing (already done in C.1 backend)

  if (author) item._author = author;
  if (avatar) item._avatarUrl = avatar;
  if (date) item._createdAt = date;
}

function showLightbox(index: number): void {
  var tagToCat = {};
  var catNames = {};
  var catColors = {};
  _allResults.forEach(function(r) {
    var tbc = r.tags_by_category || {};
    for (var cat in tbc) {
      catNames[cat] = true;
      tbc[cat].forEach(function(t) { tagToCat[t] = cat; });
    }
  });
  if (window._csCatColors) {
    for (var c in window._csCatColors) { catColors[c] = window._csCatColors[c]; }
  }
  var fallbackColors = {artist:'#ff4444',character:'#44cc44',copyright:'#4488ff',general:'#cccccc',meta:'#999999',uncategorized:'#666666'};
  var catList = Object.keys(catNames).map(function(n) {
    return {name: n, color: catColors[n] || fallbackColors[n] || '#888'};
  });

    var items = _allResults.map(function(r) {
    var path
    if (r._source === 'nhentai') {
      path = r.file_url || r.thumbnail || 'https://t.nhentai.net/galleries/' + r.mid + '/thumb.jpg'
    } else if (r._source === 'eh') {
      path = r.thumbnail || r.preview_url || ''
    } else {
      path = r.file_url || r.sample_url || r.preview_url || r.thumbnail || ''
    }
    if (!path && _sourcesTypes[r._source] === 'gallery') {
      path = r.url || ' '
    }
    // B.1b: proxy raw CDN URLs for gallery plugins to avoid watermarks
    if (_sourcesTypes[r._source] === 'gallery' && path && path.startsWith('http') && !path.startsWith('/api/')) {
      path = '/api/plugins/' + r._source + '/proxy?url=' + encodeURIComponent(path);
    }
    var srcSite = _sourceSiteLabels[r._source] || r._source
    var srcUrl = r._sourceUrl || r.url || ''
    if (r._source === 'nhentai') srcUrl = 'https://nhentai.net/g/' + r.id + '/'
    else if (r._source === 'dan') srcUrl = 'https://danbooru.donmai.us/posts/' + r.id
    else if (r._source === 'r34') srcUrl = 'https://rule34.xxx/index.php?page=post&s=view&id=' + r.id
    else if (r._source === 'eh') srcUrl = 'https://e-hentai.org/g/' + r.id + '/' + (r.token || '') + '/'
    else if (r._source === 'realbooru') srcUrl = 'https://realbooru.com/index.php?page=post&s=view&id=' + r.id
    else if (r._source === 'gelbooru') srcUrl = 'https://gelbooru.com/index.php?page=post&s=view&id=' + r.id
    else if (r._source === 'e621') srcUrl = 'https://e621.net/posts/' + r.id
    else if (r.url) srcUrl = r.url
    var item = {
      path: path,
      _source: r._source,
      name: r.title || (r._source.toUpperCase() + ' #' + r.id),
      _displayName: r.title || (r._source.toUpperCase() + ' #' + r.id),
      _sourceSite: srcSite,
      _sourceUrl: srcUrl,
      _tagsByCategory: r.tags_by_category || {},
      width: r.width || null,
      height: r.height || null,
      tags: Array.isArray(r.tags) ? r.tags.join(', ') : (r.tags || '')
    }
    if (r._source === 'nhentai') {
      item._gid = r.id;
      item._mid = r.mid;
      item._numPages = r.pages || 1;
      item._galleryTitle = r.title || '';
      item._pageUrls = r.page_urls || [];
    } else if (_sourcesTypes[r._source] === 'gallery') {
      item._gid = r.id;
      item._galleryUrl = r.url || '';
      item._numPages = r.chapters_count || 1;
      item._galleryTitle = r.title || '';
      item._pageUrls = r.page_urls || [];
    } else if (r._source === 'eh') {
      item._gid = r.id;
      item._token = r.token || '';
      item._numPages = r.pages || 1;
      item._galleryTitle = r.title || '';
    }
    _enrichItemWithMetadata(item, r);
    return item
  })
  window.Lb.open(index, items, _buildCsLbOpts(catList, tagToCat));
  setTimeout(function() {
    if (items[index] && _csLb) renderMetadata(_csLb, items[index]);
  }, 0);
}

function renderMetadata(lb: CsLbInstance, file: CsLightboxItem): void {
  // Defer to survive _renderPanel() which replaces panel.innerHTML after _renderMedia
  setTimeout(function() {
    var panel = lb._el('Panel');
    var header = panel && panel.querySelector('.lb-header');
    if (!header) return;

    var existing = header.querySelector('.lb-meta-card');
    if (existing) existing.remove();

    var author = file._author;
    var avatarUrl = file._avatarUrl;
    var date = file._createdAt;

    if (!author && !date) return;

    var html = '<div class="lb-meta-card">';
    if (avatarUrl) {
      html += '<img class="lb-meta-avatar" src="' + avatarUrl.replace(/"/g, '&quot;') + '" alt="" loading="lazy">';
    }
    if (author) {
      html += '<div><div class="lb-meta-author">' + esc(author) + '</div>';
      if (date) {
        var d = new Date(date);
        if (!isNaN(d.getTime())) {
          html += '<div class="lb-meta-date">' + d.toLocaleDateString(undefined, {year:'numeric',month:'short',day:'numeric'}) + '</div>';
        } else {
          html += '<div class="lb-meta-date">' + esc(date) + '</div>';
        }
      }
      html += '</div>';
    } else if (date) {
      var d2 = new Date(date);
      if (!isNaN(d2.getTime())) {
        html += '<div class="lb-meta-date">' + d2.toLocaleDateString(undefined, {year:'numeric',month:'short',day:'numeric'}) + '</div>';
      } else {
        html += '<div class="lb-meta-date">' + esc(date) + '</div>';
      }
    }
    html += '</div>';

    var title = header.querySelector('h3');
    if (title) {
      title.insertAdjacentHTML('afterend', html);
    } else {
      header.insertAdjacentHTML('beforeend', html);
    }
  }, 0);
}

// Fetch plugin search sources and add checkboxes dynamically
fetch('/api/content-mgmt/plugin-sources').then(function(r) { return r.json() }).then(function(data) {
  var container = document.getElementById('csPluginSources');
  if (!container || !data.sources || !data.sources.length) return;
  data.sources.forEach(function(ps) {
    var label = document.createElement('label');
    label.className = 'cs-source';
    label.dataset.site = ps.id;
    label.innerHTML = '<input type="checkbox" value="' + esc(ps.id) + '">' +
      '<span class="cs-source-mrk"></span>' +
      '<span class="cs-source-lbl">' + esc(ps.label || ps.id) + '</span>';
    container.appendChild(label);
    var cb = label.querySelector('input');
    cb.addEventListener('change', function() {
      var q = searchInput.value.trim();
      if (q) doSearch(q);
    });
    _sourceLabels[ps.id] = (ps.label || ps.id).slice(0, 10);
    _sourceSiteLabels[ps.id] = ps.label || ps.id;
    _sourcesTypes[ps.id] = ps.type || 'single';
  });
  sourceCbs = document.querySelectorAll('.cs-source input');
}).catch(function(e) { MV_LOGGER.warn('[content-search] plugin sources fetch failed: ' + e); });

// Init: read URL params
var params = new URLSearchParams(window.location.search)
var siteParam = params.get('site')
var qParam = params.get('q')
if (siteParam === 'nhentai' || siteParam === 'eh') {
  sourceCbs.forEach(function(cb) { cb.checked = false })
  if (siteParam === 'eh') {
    document.querySelector('.cs-source[data-site="eh"] input').checked = true
  } else {
    document.querySelector('.cs-source[data-site="nhentai"] input').checked = true
  }
} else if (siteParam === 'all') {
  sourceCbs.forEach(function(cb) { cb.checked = true })
} else if (siteParam === 'r34,dan') {
  sourceCbs.forEach(function(cb) { cb.checked = false })
  document.querySelector('.cs-source[data-site="r34"] input').checked = true
  document.querySelector('.cs-source[data-site="dan"] input').checked = true
}
if (qParam) {
  searchInput.value = qParam
  doSearch(qParam)
}

// Register with MobileSearch — guarded, errors here shouldn't block drawer IIFE
try {
  MobileSearch.register('content-search', {
    onSearch: function(val) {
      searchInput.value = val
      if (val.trim()) doSearch(val.trim())
    },
    onClear: function() {
      if (_ac) _ac.abort()
      searchInput.value = ''
      _allResults = []
      _csGrid.clear()
      grid.innerHTML = ''
      loading.style.display = 'none'
      if (topBar) topBar.style.display = 'none'
      var bottomBar = document.getElementById('csPaginationBottom')
      if (bottomBar) bottomBar.style.display = 'none'
    },
    getInitialValue: function() {
      return searchInput.value
    }
  })
} catch(e) {
  MV_LOGGER.warn('[content-search] MobileSearch.register failed: ' + e)
}

// Mobile drawer: populate source checkboxes + AI filter toggle
(function() {
  var drawerSources = document.getElementById('drawerSources')
  if (!drawerSources) return
  // Label + source checkboxes
  drawerSources.innerHTML = '<span class="mv-drawer-label" data-i18n="contentSearchSource">Source</span>'
  var sourceLabels = document.querySelectorAll('.cs-source')
  sourceCbs.forEach(function(cb, i) {
    if (i >= sourceLabels.length) return
    var label = sourceLabels[i]
    var text = label.querySelector('.cs-source-lbl')
    var clone = document.createElement('label')
    clone.className = 'mv-drawer-cb'
    clone.innerHTML =
      '<input type="checkbox" value="' + cb.value + '"' + (cb.checked ? ' checked' : '') + '>' +
      '<span>' + (text ? text.textContent : cb.value) + '</span>'
    clone.querySelector('input').addEventListener('change', function() {
      cb.checked = this.checked
      var q = searchInput.value.trim()
      if (q) doSearch(q)
    })
    // Sync desktop → drawer
    cb.addEventListener('change', function() {
      var di = clone.querySelector('input')
      if (di) di.checked = this.checked
    })
    drawerSources.appendChild(clone)
  })
  // AI filter toggle — keep toggle visual in drawer
  var aiToggle = document.querySelector('.cs-ai-toggle')
  if (aiToggle) {
    var aiClone = aiToggle.cloneNode(true)
    aiClone.className = 'cs-ai-toggle mv-drawer-toggle'
    var drawerInput = aiClone.querySelector('input')
    drawerInput.removeAttribute('id')
    var origAi = document.getElementById('csAiFilter')
    if (origAi) drawerInput.checked = origAi.checked
    drawerInput.addEventListener('change', function() {
      if (origAi) origAi.checked = this.checked
      var q = searchInput.value.trim()
      if (q) {
        if (typeof doSearch === 'function') doSearch(q)
      }
    })
    if (origAi) {
      origAi.addEventListener('change', function() {
        drawerInput.checked = this.checked
      })
    }
    drawerSources.appendChild(aiClone)
  }
})()
