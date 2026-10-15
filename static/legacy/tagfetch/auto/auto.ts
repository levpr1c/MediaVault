// @ts-nocheck — legacy JS converted to TS, uses globals without strict types
// ============================================================
// Автосканирование Tagfetch: SSE-поток с результатами,
// карточки с тегами, сохранение результатов
// ============================================================

interface AutoResult {
  path: string;
  name: string;
  status: string;
  dan_artist?: string[];
  dan_character?: string[];
  dan_copyright?: string[];
  dan_meta?: string[];
  dan_general?: string[];
  r34_tags?: string[];
  tags_by_category?: Record<string, string[]>;
  tag_colors?: Record<string, string>;
  total?: number;
  index?: number;
  type?: string;
  total_all?: number;
  total_filtered?: number;
}

interface TagSection {
  key: string;
  label: string;
  category: string;
}

let _autoResults: AutoResult[] = [];
let _autoAbortController: AbortController | null = null;
let _autoScroll = true;

let _hoverEl: HTMLElement | null = null;
let _previewOverlay: HTMLElement | null = null;

function makeTagChip(tag: string, colors: Record<string, string>): string {
  const color = colors[tag] || '';
  const style = color ? `color:${color};background:${color}22` : '';
  return `<span class="auto-tag" style="${style}">${Shared.esc(tag)}</span>`;
}

function showAutoSave(count: number): void {
  const show = count > 0;
  const ba = document.getElementById('autoActions');
  const bat = document.getElementById('autoActionsTop');
  if (ba) ba.classList.toggle('hidden', !show);
  if (bat) bat.classList.toggle('hidden', !show);
  const bs = document.getElementById('autoSaveStats');
  if (bs) bs.textContent = `${count} files with tags`;
  const bst = document.getElementById('autoSaveStatsTop');
  if (bst) bst.textContent = `${count} files with tags`;
}

function getAutoCardHtml(data: AutoResult): string {
  const ext = (data.name || '').split('.').pop()?.toLowerCase() || '';
  const isVideo = ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext);
  const thumbUrl = `/api/thumbnail?path=${encodeURIComponent(data.path)}${window._cbSuffix()}`;

  const sections: TagSection[] = [
    { key: 'dan_artist', label: '🎨 Artist', category: 'artist' },
    { key: 'dan_character', label: '👤 Character', category: 'character' },
    { key: 'dan_copyright', label: '📚 Series', category: 'copyright' },
    { key: 'dan_meta', label: '# Meta', category: 'meta' },
    { key: 'dan_general', label: '🏷️ General', category: 'general' },
  ];
  let tagHtml = '';
  const seenTags: Record<string, boolean> = {};
  for (const s of sections) {
    const tags = (data as Record<string, unknown>)[s.key] as string[] | undefined;
    if (!tags?.length) continue;
    tagHtml += '<div class="auto-sec-group">';
    tagHtml += `<span class="auto-sec-label">${s.label}</span>`;
    for (const t of tags) {
      seenTags[t] = true;
      tagHtml += makeTagChip(t, data.tag_colors || {});
    }
    tagHtml += '</div>';
  }
  const r34 = data.r34_tags || [];
  const tbc = data.tags_by_category;
  const hasTbc = !!tbc && typeof tbc === 'object' && Object.keys(tbc).length > 0;
  if (hasTbc) {
    const r34Order = ['artist', 'character', 'copyright', 'translator', 'meta', 'general'];
    const r34Labels: Record<string, string> = {
      artist: '🎨 Artist',
      character: '👤 Character',
      copyright: '📚 Series',
      translator: '🌐 Translator',
      meta: '# Meta',
      general: '🏷️ General',
    };
    const shownR34: Record<string, boolean> = {};
    const keys = Object.keys(tbc as Record<string, string[]>).sort((a, b) => {
      const ia = r34Order.indexOf(a);
      const ib = r34Order.indexOf(b);
      return (ia === -1 ? r34Order.length : ia) - (ib === -1 ? r34Order.length : ib);
    });
    for (const k of keys) {
      const group = (tbc as Record<string, string[]>)[k];
      const tags = Array.isArray(group) ? group : [];
      const fresh = tags.filter((t) => !seenTags[t] && !shownR34[t]);
      if (!fresh.length) continue;
      tagHtml += '<div class="auto-sec-group">';
      tagHtml += `<span class="auto-sec-label">Rule34 · ${r34Labels[k] || Shared.esc(k)}</span>`;
      for (const t of fresh) {
        shownR34[t] = true;
        tagHtml += makeTagChip(t, data.tag_colors || {});
      }
      tagHtml += '</div>';
    }
    const leftover = r34.filter((t) => !seenTags[t] && !shownR34[t]);
    if (leftover.length) {
      tagHtml += '<div class="auto-sec-group">';
      tagHtml += '<span class="auto-sec-label">Rule34</span>';
      for (const t of leftover) {
        tagHtml += makeTagChip(t, data.tag_colors || {});
      }
      tagHtml += '</div>';
    }
  } else {
    const uniqueR34 = r34.filter((t) => !seenTags[t]);
    if (uniqueR34.length) {
      tagHtml += '<div class="auto-sec-group">';
      tagHtml += '<span class="auto-sec-label">Rule34</span>';
      for (const t of uniqueR34) {
        tagHtml += makeTagChip(t, data.tag_colors || {});
      }
      tagHtml += '</div>';
    }
  }

  const imgSrc = thumbUrl;
  const imgErr = isVideo
    ? '<span class=placeholder>🎬 video</span>'
    : '<span class=placeholder>🚫</span>';
  const escapedPath = Shared.esc(data.path);
  const videoBadge = isVideo ? '<span class="video-badge">🎬</span>' : '';
  const imgTag = `<img src="${imgSrc}" alt="" loading="lazy" onerror="this.outerHTML='${imgErr}'">`;

  return (
    `<div class="file-card auto-card" data-path="${escapedPath}" data-orient="landscape">` +
    '<div class="file-card-thumb">' +
    imgTag +
    videoBadge +
    '</div>' +
    '<div class="file-card-body">' +
    `<div class="file-card-bg" style="--thumb:url(${thumbUrl})"></div>` +
    '<div class="file-card-content">' +
    `<div class="file-card-tags">${tagHtml}</div>` +
    '</div>' +
    '</div>' +
    '</div>'
  );
}

function _ensureCols(grid: HTMLElement): void {
  if (grid.querySelector(':scope > .auto-col')) return;
  const w = grid.offsetWidth || 1200;
  const cols = Math.max(1, Math.floor(w / 420));
  for (let i = 0; i < cols; i++) {
    const col = document.createElement('div');
    col.className = 'auto-col';
    grid.appendChild(col);
  }
}

function addAutoCard(data: AutoResult): void {
  const grid = document.getElementById('autoGrid');
  if (!grid) return;
  _ensureCols(grid);
  const col = grid.children[_autoResults.length % grid.children.length] as HTMLElement;
  if (col) col.insertAdjacentHTML('beforeend', getAutoCardHtml(data));
  if (_autoScroll) {
    const content = grid.closest('.auto-content');
    if (content) content.scrollTop = content.scrollHeight;
  }
  attachAutoHover();
}

function stopPreview(): void {
  if (_previewOverlay) {
    _previewOverlay.remove();
    _previewOverlay = null;
  }
}

function playPreview(card: HTMLElement): void {
  const path = card.dataset.path || '';
  const name = path.split('/').pop() || path;
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const isVid = ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext);
  if (!isVid) return;
  const wrap = card.querySelector('.file-card-thumb');
  if (!wrap) return;
  stopPreview();
  const overlay = document.createElement('div');
  overlay.className = 'auto-hover-preview';
  wrap.appendChild(overlay);
  _previewOverlay = overlay;
  const url = `/api/media?path=${encodeURIComponent(path)}${window._cbSuffix()}`;
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.autoplay = true;
  video.loop = true;
  video.playsInline = true;
  overlay.appendChild(video);
  video.play().catch(() => {});
}

function attachAutoHover(): void {
  const grid = document.getElementById('autoGrid');
  if (!grid || grid.dataset.hoverAttached) return;
  grid.dataset.hoverAttached = '1';
  grid.addEventListener('mouseover', (e) => {
    const target = e.target as HTMLElement;
    const card = target.closest('.auto-card') as HTMLElement | null;
    if (!card || card === _hoverEl) return;
    if (_hoverEl) stopPreview();
    _hoverEl = card;
    playPreview(card);
  });
  grid.addEventListener('mouseout', (e) => {
    const related = e.relatedTarget as HTMLElement | null;
    if (related?.closest?.('.auto-card')) return;
    _hoverEl = null;
    stopPreview();
  });
  grid.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const card = target.closest('.auto-card') as HTMLElement | null;
    if (!card) return;
    const path = card.dataset.path;
    if (!path) return;
    const thumb = card.querySelector('.file-card-thumb');
    if (!thumb?.contains(e.target as Node)) return;
    openAutoLightbox(path);
  });
}

function openAutoLightbox(path: string): void {
  if (!window.Lb) return;
  const idx = _autoResults.findIndex((r) => r.path === path);
  if (idx >= 0) {
    window.Lb.open(idx, _autoResults as unknown as LightboxFile[], {
      prefix: 'auto',
      tagPanel: false,
      mediaUrlFn: (p: string) => window.MediaVaultAPI.mediaUrl(p),
    });
  }
}

function toggleAutoScroll(): void {
  _autoScroll = !_autoScroll;
  const btn = document.getElementById('autoScrollBtn');
  if (btn) btn.innerHTML = Shared.t(_autoScroll ? 'tfScrollOn' : 'tfScrollOff');
}

function startAutoScan(): void {
  const btn = document.getElementById('autoScanBtn') as HTMLButtonElement;
  btn.disabled = true;
  btn.innerHTML = '⏳ Scanning…';
  const cancelBtn = document.getElementById('cancelAutoBtn');
  if (cancelBtn) cancelBtn.classList.remove('hidden');
  const scBtn = document.getElementById('saveCancelAutoBtn');
  if (scBtn) scBtn.classList.remove('hidden');
  const bs = document.getElementById('autoStats');
  if (bs) bs.textContent = '0 files scanned';
  _autoResults = [];
  _autoAbortController = new AbortController();

  window.TagfetchAPI.autoScan(null, _autoAbortController.signal).then((response: Response) => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let found = 0;
    let totalScanned = 0;
    let totalSkipped = 0;
    let totalAllFiles = 0;

    function releaseControls(): void {
      btn.disabled = false;
      btn.innerHTML = Shared.t('tfStartAuto');
      if (cancelBtn) cancelBtn.classList.add('hidden');
      const scb = document.getElementById('saveCancelAutoBtn');
      if (scb) scb.classList.add('hidden');
      _autoAbortController = null;
    }

    function read(): void {
      reader.read().then(({ done, value }) => {
        if (done) {
          releaseControls();
          return;
        }
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            let raw = line.trim();
            if (raw.startsWith('data: ')) raw = raw.slice(6);
            const data = JSON.parse(raw) as AutoResult;
            if (data.type === 'info') {
              totalAllFiles = data.total_all || 0;
              const totalFilteredFiles = data.total_filtered || 0;
              if (bs) bs.textContent = `Total ${totalAllFiles} files (${totalFilteredFiles} without comics)`;
            } else if (data.type === 'progress') {
              totalScanned = data.index || totalScanned;
              const total = data.total || 0;
              if (data.status === 'ok') {
                addAutoCard(data);
                _autoResults.push(data);
                found++;
                const tagParts: string[] = [];
                if ((data.dan_artist || []).length) tagParts.push(data.dan_artist!.slice(0, 2).join(', '));
                if ((data.dan_character || []).length) tagParts.push(data.dan_character!.slice(0, 2).join(', '));
                if ((data.dan_copyright || []).length) tagParts.push(data.dan_copyright!.slice(0, 2).join(', '));
                let ntfMsg = tagParts.length ? tagParts.join(' · ') : data.name;
                if (ntfMsg.length > 70) ntfMsg = ntfMsg.slice(0, 67) + '...';
                Shared.notify(ntfMsg, 'success');
                Shared.playChime();
              } else if (data.status === 'skip' || data.status === 'no_tags') {
                totalSkipped++;
              }
              if (bs) bs.textContent = `${totalScanned}/${total} scanned, ${found} found, ${totalSkipped} skipped`;
            } else if (data.type === 'file_error') {
              totalScanned = data.index || totalScanned;
              totalSkipped++;
              const total = data.total || 0;
              if (bs) bs.textContent = `${totalScanned}/${total} scanned, ${found} found, ${totalSkipped} skipped`;
            } else if (data.type === 'done') {
              const doneMsg = `✅ Done — ${found} found, ${totalSkipped} skipped${totalScanned > 0 ? `, ${totalScanned} scanned` : ''}`;
              if (bs) bs.textContent = doneMsg;
              releaseControls();
              if (_autoResults.length) saveAllAutoResults();
            }
          } catch (_e) { /* malformed SSE line — skip */ }
        }
        read();
      }).catch((err: Error) => {
        if (err.name === 'AbortError') {
          /* Abort — saveAndCancelAuto/saveAllAutoResults manage controls */
        } else {
          releaseControls();
          if (bs) bs.textContent = '❌ Scan failed';
        }
      });
    }
    read();
  }).catch((err: Error) => {
    if (err.name !== 'AbortError') {
      if (bs) bs.textContent = '❌ Scan failed';
      const scanBtn = document.getElementById('autoScanBtn') as HTMLButtonElement;
      if (scanBtn) { scanBtn.disabled = false; scanBtn.innerHTML = Shared.t('tfStartAuto'); }
    }
  });
}

function cancelAutoScan(): void {
  if (_autoAbortController) {
    _autoAbortController.abort();
    _autoAbortController = null;
  }
}

function saveAndCancelAuto(): void {
  cancelAutoScan();
  document.getElementById('saveCancelAutoBtn')?.classList.add('hidden');
  const cb = document.getElementById('cancelAutoBtn');
  if (cb) cb.classList.add('hidden');
  const bs = document.getElementById('autoStats');
  if (bs) bs.textContent = _autoResults.length ? '⛔ Cancelled, saving…' : '⛔ Cancelled';
  if (_autoResults.length) {
    showAutoSave(_autoResults.length);
    saveAllAutoResults();
  } else {
    const sb = document.getElementById('autoScanBtn') as HTMLButtonElement | null;
    if (sb) { sb.disabled = false; sb.innerHTML = Shared.t('tfStartAuto'); }
    showAutoSave(0);
  }
}

function saveAllAutoResults(): void {
  const btn = document.getElementById('autoSaveAllBtn') as HTMLButtonElement | null;
  const btnTop = document.getElementById('autoSaveAllBtnTop') as HTMLButtonElement | null;
  if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Saving…'; }
  if (btnTop) { btnTop.disabled = true; btnTop.innerHTML = '⏳ Saving…'; }
  let saved = 0;
  const total = _autoResults.length;
  let idx = 0;

  function saveNext(): void {
    if (idx >= _autoResults.length) {
      if (btn) btn.innerHTML = '✅ Done';
      if (btnTop) btnTop.innerHTML = '✅ Done';
      const sb = document.getElementById('autoScanBtn') as HTMLButtonElement | null;
      if (sb) { sb.disabled = false; sb.innerHTML = Shared.t('tfStartAuto'); }
      const as = document.getElementById('autoStats');
      if (as) as.textContent = `✅ Saved ${saved}/${total}`;
      const bs = document.getElementById('autoSaveStats');
      if (bs) bs.textContent = `Saved ${saved}/${total}`;
      const bst = document.getElementById('autoSaveStatsTop');
      if (bst) bst.textContent = `Saved ${saved}/${total}`;
      return;
    }
    const r = _autoResults[idx];
    window.TagfetchAPI.saveFile(r.path, 'both').then((data: { ok?: boolean }) => {
      if (data.ok) {
        saved++;
        const card = document.querySelector(`.auto-card[data-path="${CSS.escape(r.path)}"]`);
        if (card) card.classList.add('saved');
        if (saved % 5 === 0 || idx === _autoResults.length - 1) {
          Shared.notify(`Saved ${saved}/${total}`, 'success');
        }
      }
      idx++;
      const bs = document.getElementById('autoSaveStats');
      if (bs) bs.textContent = `Saving: ${idx}/${total}`;
      const bst = document.getElementById('autoSaveStatsTop');
      if (bst) bst.textContent = `Saving: ${idx}/${total}`;
      setTimeout(saveNext, 300);
    }).catch(() => {
      idx++;
      setTimeout(saveNext, 300);
    });
  }
  saveNext();
}

function reorderAutoGrid(): void {
  Shared.reorderGalleryDOM(document.getElementById('autoGrid'), '.auto-card');
}

// ES module exports
export const TagfetchAuto = {
  startAutoScan,
  cancelAutoScan,
  saveAndCancelAuto,
  saveAllAutoResults,
  toggleAutoScroll,
  reorderAutoGrid,
};

// Assign to window for backward compat with inline onclick handlers in HTML templates
window.TagfetchAuto = TagfetchAuto;

// Global aliases for template onclick handlers
window.startAutoScan = startAutoScan;
window.cancelAutoScan = cancelAutoScan;
window.saveAndCancelAuto = saveAndCancelAuto;
window.saveAllAutoResults = saveAllAutoResults;
window.toggleAutoScroll = toggleAutoScroll;
window.reorderAutoGrid = reorderAutoGrid;
