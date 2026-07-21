// ============================================================
// MV Gallery Lightbox — uses shared Lightbox with tag panel
// Lazy-initializes window.Lb (set by Vue module after load)
// ============================================================

import type { LightboxFile, CatItem } from '../../../vue/src/components/Lightbox.vue'

/** Open the MV lightbox at a given index with optional gallery data */
function open(idx: number, data?: LightboxFile[]): void {
  window.Lb.open(idx, data, {
    prefix: 'lb',
    tagPanel: true,
    mediaUrlFn: (path: string): string => window.MediaVaultAPI.mediaUrl(path),
    nameFn: (f: LightboxFile): string => f.name ?? '',
    onSaveTags: (path: string, tags: string): Promise<{ ok?: boolean }> =>
      window.MediaVaultAPI.saveFile(path, tags),
    getVisualOrderFn: (): string[] => window.MediaVaultGallery.getVisualOrder(),
    getFilteredDataFn: (): LightboxFile[] =>
      window.MediaVaultGallery.getFilteredData() as LightboxFile[],
    getCatListFn: (): CatItem[] => window.MediaVaultTags.getCatList(),
    getTagCategoryNameFn: (tag: string): string =>
      window.MediaVaultTags.getTagCategoryName(tag) ?? '',
    hexToRgba: (hex: string, a: number): string =>
      window.MediaVaultTags.hexToRgba(hex, a),
    galleryRefreshFn: (path: string, tags: string): void =>
      window.MediaVaultGallery.refreshGalleryItem(path, tags),
    gallerySetSearchFn: (tag: string): void =>
      window.MediaVaultGallery.setSearchQuery(tag),
    galleryApplyFilterFn: (): void =>
      window.MediaVaultGallery.applyFilter(),
  })
}

/** Close the lightbox */
function close(): void {
  window.Lb.close()
}

/** No-op init — for backward compat with scripts that call init() */
function init(): void {
  /* no-op */
}

// ─── Bulk Tag Autocomplete (kept here for historical reasons) ───

function _showBulkAutocomplete(query: string): void {
  const container = document.getElementById('bulkAutocomplete')
  if (!container) return

  if (!query || !query.trim()) {
    const allData = window.MediaVaultGallery.getFilteredData()
    const tagCounts: Record<string, number> = {}
    for (let i = 0; i < allData.length; i++) {
      const tags = window.MediaVaultTags.parseTags(allData[i].tags ?? '')
      for (let j = 0; j < tags.length; j++) {
        tagCounts[tags[j]] = (tagCounts[tags[j]] || 0) + 1
      }
    }
    const sorted = Object.keys(tagCounts).sort((a, b) => tagCounts[b] - tagCounts[a]).slice(0, 10)
    if (sorted.length === 0) { container.innerHTML = ''; return }
    container.innerHTML = '<div style="background:var(--surface);border:1px solid var(--border);border-radius:4px;max-height:160px;overflow-y:auto">' +
      sorted.map((tag) => {
        const cat = window.MediaVaultTags.getTagCategory(tag)
        const style = cat ? `color:${cat};border-left:3px solid ${cat};padding-left:9px;background:${window.MediaVaultTags.hexToRgba(cat, 0.08)}` : ''
        return `<div class="ac-item" data-tag="${window.Shared.esc(tag)}" style="${style}">${window.Shared.esc(tag)} <span style="color:var(--text2);font-size:11px">(${tagCounts[tag]})</span></div>`
      }).join('') + '</div>'
    container.querySelectorAll<HTMLElement>('.ac-item').forEach((el) => {
      el.addEventListener('mousedown', (e: MouseEvent) => {
        e.preventDefault()
        const input = document.getElementById('bulkTagInput') as HTMLInputElement | null
        if (input) {
          input.value = el.dataset.tag ?? ''
          container.innerHTML = ''
          input.focus()
        }
      })
    })
    return
  }

  const q = query.trim().toLowerCase()
  const matches: string[] = []
  const allData = window.MediaVaultGallery.getFilteredData()
  const tagCounts: Record<string, number> = {}
  for (let i = 0; i < allData.length; i++) {
    const tags = window.MediaVaultTags.parseTags(allData[i].tags ?? '')
    for (let j = 0; j < tags.length; j++) {
      tagCounts[tags[j]] = (tagCounts[tags[j]] || 0) + 1
      if (tags[j].toLowerCase().indexOf(q) !== -1 && matches.indexOf(tags[j]) === -1) {
        matches.push(tags[j])
      }
    }
  }
  matches.sort((a, b) => (tagCounts[b] || 0) - (tagCounts[a] || 0))
  const topMatches = matches.slice(0, 8)
  if (topMatches.length === 0) { container.innerHTML = ''; return }
  container.innerHTML = '<div style="background:var(--surface);border:1px solid var(--border);border-radius:4px;max-height:160px;overflow-y:auto">' +
    topMatches.map((tag) => {
      const cat = window.MediaVaultTags.getTagCategory(tag)
      const style = cat ? `color:${cat};border-left:3px solid ${cat};padding-left:9px;background:${window.MediaVaultTags.hexToRgba(cat, 0.08)}` : ''
      return `<div class="ac-item" data-tag="${window.Shared.esc(tag)}" style="${style}">${window.Shared.esc(tag)} <span style="color:var(--text2);font-size:11px">(${tagCounts[tag] || 0})</span></div>`
    }).join('') + '</div>'
  container.querySelectorAll<HTMLElement>('.ac-item').forEach((el) => {
    el.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault()
      const input = document.getElementById('bulkTagInput') as HTMLInputElement | null
      if (input) {
        input.value = el.dataset.tag ?? ''
        container.innerHTML = ''
        input.focus()
      }
    })
  })
}

function showBulkAutocomplete(query: string): void {
  _showBulkAutocomplete(query)
}

// ── Exported API ──

export const MediaVaultLightbox = { open, close, init, showBulkAutocomplete }

// ── Backward compat: legacy scripts access window.MediaVaultLightbox ──
;(window as unknown as Record<string, unknown>).MediaVaultLightbox = MediaVaultLightbox
