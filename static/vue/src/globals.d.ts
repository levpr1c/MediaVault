/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * TypeScript declarations for legacy JS globals.
 *
 * These globals are injected via <script> tags in base.html / page templates
 * and are used by the legacy Vanilla JS files (static/legacy/).
 *
 * NOTE: `window.Lb` is declared in main.ts (the Vue lightbox module) —
 * do NOT re-declare it here to avoid type conflicts.
 */

import type { LightboxFile } from './components/Lightbox.vue'

declare global {
  // ──────────────────────────────────────────────────────────────
  // Shared — shared/utils.js
  // General-purpose helpers: i18n, DOM utilities, theme, etc.
  // ──────────────────────────────────────────────────────────────
  interface Shared {
    /** HTML-escape a string for safe DOM insertion */
    esc(s: string): string
    /** Show a toast notification (info/success/error/warn) */
    notify(msg: string, type?: 'info' | 'success' | 'error' | 'warn'): void
    /** Toggle dark/light theme */
    toggleTheme(btn?: HTMLElement): void
    /** i18n translation lookup with {param} substitution */
    t(key: string, params?: Record<string, string | number>): string
    /** Get current UI language ('en' | 'ru') */
    getLang(): string
    /** Toggle language en/ru */
    toggleLang(btn?: HTMLElement): void
    /** Apply i18n to all [data-i18n] elements on the page */
    applyI18n(): void
    /** Toggle visual effects (blur/animations) */
    toggleEffects(btn?: HTMLElement): void
    /** Initialize theme toggle button with long-press handler */
    initThemeBtn(): void
    /** Initialize language toggle button with long-press handler */
    initLangBtn(): void
    /** Play a short audio chime via Web Audio API */
    playChime(): void
    /** Convert hex color to rgba string */
    hexToRgba(hex: string, alpha: number): string
    /** Parse a comma-separated tag string into an array */
    parseTags(str: string): string[]
    /** Get the CSS column count of a masonry gallery container */
    getColumnCount(gallery: HTMLElement): number
    /** Reorder gallery children from column-first to row-first layout */
    reorderGalleryDOM(gallery: HTMLElement, itemSelector: string): void
    /** Get the visual (top-left) order of gallery items as path array */
    getVisualOrder(gallery: HTMLElement, itemSelector: string): string[]
    /** Logout (POST /api/logout then redirect) */
    logout(): void
    /** Toggle a dropdown by element id */
    toggleDropdown(id: string): void
    /** Cache buster suffix helper */
    _cbSuffix(): string
  }

  // ──────────────────────────────────────────────────────────────
  // MediaVaultAPI — mediavault/api.js
  // API client for file browsing, thumbnails, tags, categories
  // ──────────────────────────────────────────────────────────────
  interface MediaVaultAPI {
    /** Browse a directory, returns {files, folders} */
    browse(path: string): Promise<any>
    /** Build a media file URL with cache buster */
    mediaUrl(path: string): string
    /** Build a thumbnail URL (AVIF) with cache buster */
    thumbnailUrl(path: string): string
    /** Get file metadata and tags from DB */
    fileinfo(path: string): Promise<any>
    /** Fetch tags from Rule34/Danbooru APIs by file path */
    fetchFile(relPath: string): Promise<any>
    /** Save tags to DB (source: 'r34' | 'dan' | 'both' | tag string) */
    saveFile(path: string, source: string): Promise<any>
    /** Get all categories with colors, members, and tag mapping */
    getCategories(): Promise<{
      cat_colors: Record<string, string>
      cat_map: Record<string, string>
      categories: Array<{ name: string; color: string }>
      members: Record<string, string[]>
    }>
  }

  // ──────────────────────────────────────────────────────────────
  // MediaVaultGallery — shared/gallery/gallery.js
  // Masonry gallery with search, pagination, layouts, bulk tagging
  // ──────────────────────────────────────────────────────────────
  interface MediaVaultGallery {
    /** Initialize gallery (render, filters, layout, event handlers) */
    init(): void
    /** Load/reload gallery data from server */
    loadGallery(): void
    /** Scan folder for new files */
    scanFolder(): void
    /** Apply current search/filter/pagination */
    applyFilter(): void
    /** Jump to a specific page */
    goToPage(page: number): void
    /** Set layout mode ('masonry' | 'grid' | 'list') */
    setLayoutMode(mode: string): void
    /** Set items per page */
    setPageSize(size: number): void
    /** Set thumbnail size class */
    setThumbSize(size: string): void
    /** Set search mode */
    setSearchMode(mode: string): void
    /** Handle search input change */
    onSearchInput(query: string): void
    /** Set search query programmatically (e.g. from tag click) */
    setSearchQuery(tag: string): void
    /** Show search autocomplete dropdown */
    showSearchAutocomplete(): void
    /** Toggle file selection mode */
    toggleSelectMode(): void
    /** Add tag to all selected files */
    addTagToSelected(): void
    /** Get currently filtered gallery data */
    getFilteredData(): LightboxFile[]
    /** Get visual order of gallery items as path array */
    getVisualOrder(): string[]
    /** Refresh a single gallery item's display (path + tags) */
    refreshGalleryItem(path: string, tags: string): void
    /** Get row data by file path */
    rowByPath(path: string): LightboxFile | null
    /** Check if bulk-select mode is active */
    isSelectMode(): boolean
    /** Toggle "fetched only" filter */
    toggleFetchedOnly(): void
    /** Toggle date sort order */
    toggleDateSort(): void
    /** Set active folder filter */
    setFolder(folder: string): void
    /** Toggle folder filter panel */
    toggleFolder(): void
  }

  // ──────────────────────────────────────────────────────────────
  // MediaVaultTags — shared/gallery/tags.js
  // Tag rendering, categories, popular tags, grouped display
  // ──────────────────────────────────────────────────────────────
  interface CatItem {
    name: string
    color: string
  }

  interface MediaVaultTags {
    /** Parse comma-separated tags (delegates to Shared.parseTags) */
    parseTags(str: string): string[]
    /** Convert hex to rgba (delegates to Shared.hexToRgba) */
    hexToRgba(hex: string, alpha: number): string
    /** Render tag chips with category colors (up to maxCount) */
    renderTagChips(tagsStr: string, maxCount: number): string
    /** Render small tag chips for DB display */
    renderDbTags(tagsStr: string, categories?: Record<string, string>): string
    /** Render popular tags widget */
    renderPopularTags(containerId: string): void
    /** Render full popular tags page */
    renderPopularTagsFull(containerId: string): void
    /** Render popular tags from a specific file list */
    renderContextualPopularTags(containerId: string, fileList: LightboxFile[]): void
    /** Render tags grouped by category (artist/copyright/general/...) */
    renderCategorizedTags(
      containerId: string,
      data: LightboxFile[] | Record<string, number>,
    ): void
    /** Get the color for a tag's category (from cache) */
    getTagCategory(tag: string): string | null
    /** Get the category name for a tag (from _tagToCatName map) */
    getTagCategoryName(tag: string): string | null
    /** Get the full list of categories */
    getCatList(): CatItem[]
    /** Invalidate the tag→color cache */
    invalidateCatCache(): void
    /** Set category cache from gallery data */
    setCategoryCache(categories: Record<string, string>): void
    /** Load categories from /api/categories */
    loadCategories(): Promise<void>
  }

  // ──────────────────────────────────────────────────────────────
  // MediaVaultDB — mediavault/db.js
  // Database management: categories, import/export
  // ──────────────────────────────────────────────────────────────
  interface MediaVaultDB {
    /** Get full categories data from API */
    getCategoriesFull(): Promise<any>
    /** Add a tag category */
    addCategory(name: string, color?: string): Promise<any>
    /** Delete a tag category */
    deleteCategory(name: string): Promise<any>
  }

  // ──────────────────────────────────────────────────────────────
  // SiteIcons — shared/icons.js
  // Inline SVG/data-URI icons for supported sites
  // ──────────────────────────────────────────────────────────────
  interface SiteIcons {
    /** Get data URI for a site icon */
    getIconDataURI(site: string): string
    /** Get an <img> tag with the site icon */
    getIconImg(site: string, size?: number): string
    /** Get data URI for a site (alias for getIconDataURI) */
    getIcon(site: string): string
  }

  // ──────────────────────────────────────────────────────────────
  // SharedAPI — shared/api.js
  // Generic HTTP client: GET, POST, Upload
  // ──────────────────────────────────────────────────────────────
  interface SharedAPI {
    /** GET request with optional query params, returns JSON */
    get(url: string, params?: Record<string, string>): Promise<any>
    /** POST request with JSON body, returns JSON */
    post(url: string, body?: Record<string, any>): Promise<any>
    /** Upload file via FormData, returns JSON */
    upload(url: string, file: File): Promise<any>
  }

  // ──────────────────────────────────────────────────────────────
  // MV_LOGGER — shared/logger.js
  // Structured console logging with levels (debug/info/warn/error)
  // ──────────────────────────────────────────────────────────────
  interface MVLogger {
    /** Set minimum log level */
    setLevel(level: 'debug' | 'info' | 'warn' | 'error'): void
    /** Get current log level */
    getLevel(): string
    /** Log debug message */
    debug(msg: string): void
    /** Log info message */
    info(msg: string): void
    /** Log warning message */
    warn(msg: string): void
    /** Log error message */
    error(msg: string): void
  }

  // ──────────────────────────────────────────────────────────────
  // AppConfig — CONFIG from Jinja templates (window.CONFIG)
  // Injected via <script> in base.html / page templates
  // ──────────────────────────────────────────────────────────────
  interface AppConfig {
    /** Current page name (e.g. 'home', 'gallery') */
    page?: string
    /** Media directory path */
    mediaDir?: string
    /** Whether mediaDir exists on disk */
    mediaDirExists?: boolean
    /** Whether mediaDir contains files */
    mediaDirEmpty?: boolean
    /** Cache buster string for thumbnails */
    cacheBuster?: string
    /** Whether current user is admin (set in base.html) */
    isAdmin?: boolean
    /** Current subview for tagfetch (e.g. 'manual', 'auto') */
    subview?: string
  }

  // ──────────────────────────────────────────────────────────────
  // _i18nData — shared/utils.js
  // Global i18n localization data (en + ru)
  // ──────────────────────────────────────────────────────────────
  interface I18nData {
    en: Record<string, string>
    ru: Record<string, string>
  }

  // ──────────────────────────────────────────────────────────────
  // TagfetchAPI — tagfetch/api.js
  // API client for tagfetch: browse, fetch, save, auto-scan
  // ──────────────────────────────────────────────────────────────
  interface TagfetchAPI {
    browse(path: string): Promise<any>
    fileinfo(absPath: string): Promise<any>
    fetchFile(relPath: string): Promise<any>
    autoStatus(paths: string[]): Promise<any>
    checkStatus(paths: string[]): Promise<any>
    saveFile(path: string, source: string): Promise<any>
    clearCache(path: string): Promise<any>
    saveAllFetched(paths: string[], dryRun?: boolean): Promise<any>
    autoScan(paths: string[] | null, signal?: AbortSignal): Promise<Response>
    saveSettings(data: Record<string, unknown>): Promise<any>
    clearThumbCache(): Promise<any>
    clearTagCache(): Promise<any>
    clearDatabase(): Promise<any>
    clearAll(): Promise<any>
    regenerateThumbnails(): Promise<any>
    generateMissingThumbnails(): Promise<any>
    regenerateThumbnailsStatus(): Promise<any>
  }

  // ──────────────────────────────────────────────────────────────
  // FindOriginals — shared/find-originals.ts
  // Find original files from duplicates via external APIs
  // ──────────────────────────────────────────────────────────────
  interface FindOriginalsAPI {
    open(): void
    _closeModal(): void
    _cancelSearch(): void
    _replaceAll(): void
    _openLightbox(md5: string, sampleIdx: number): void
    _toggleAutoScroll(): void
    _t(key: string, params?: Record<string, string | number>): string
  }

  // ──────────────────────────────────────────────────────────────
  // TagfetchAuto — tagfetch/auto/auto.ts
  // Auto-tagfetch with SSE streaming, card rendering, batch save
  // ──────────────────────────────────────────────────────────────
  interface TagfetchAutoAPI {
    startAutoScan(): void
    cancelAutoScan(): void
    saveAndCancelAuto(): void
    saveAllAutoResults(): void
    toggleAutoScroll(): void
    reorderAutoGrid(): void
  }

  // ──────────────────────────────────────────────────────────────
  // Window augmentation
  // ──────────────────────────────────────────────────────────────
  interface Window {
    Shared: Shared
    MediaVaultAPI: MediaVaultAPI
    MediaVaultGallery: MediaVaultGallery
    MediaVaultTags: MediaVaultTags
    MediaVaultDB: MediaVaultDB
    SiteIcons: SiteIcons
    SharedAPI: SharedAPI
    MV_LOGGER: MVLogger
    CONFIG: AppConfig
    _i18nData: I18nData
    _cbSuffix(): string
    /** Category colors for content search (set dynamically) */
    _csCatColors?: Record<string, string>
    /** Whether current user is admin (set in base.html) */
    _isAdmin?: boolean
    /** MV log level override */
    __MV_LOG_LEVEL?: string
    /** MV Gallery lightbox — migrated to TS ES module (legacy/shared/gallery/lightbox.ts) */
    MediaVaultLightbox: {
      open: (idx: number, data?: LightboxFile[]) => void
      close: () => void
      init: () => void
      showBulkAutocomplete: (query: string) => void
    }
    TagfetchAuto: TagfetchAutoAPI
    FindOriginals: FindOriginalsAPI
    startAutoScan: () => void
    cancelAutoScan: () => void
    saveAndCancelAuto: () => void
    saveAllAutoResults: () => void
    toggleAutoScroll: () => void
    reorderAutoGrid: () => void

    TagfetchAPI: TagfetchAPI
  }

  // ──────────────────────────────────────────────────────────────
  // CSS.escape polyfill — shared/utils.js
  // ──────────────────────────────────────────────────────────────
  interface CSS {
    escape(value: string): string
  }
}

export {}

declare module '@vue/runtime-dom' {
  interface HTMLAttributes {
    [key: `data-${string}`]: unknown
    /**
     * The legacy SVG focusability attribute. Declared on HTMLAttributes because
     * Vue types it for SVGAttributes only, yet the gallery toolbar's dividers
     * are `<span>`s carrying `focusable="false"` — without it strictTemplates
     * rejects a valid HTML attribute that does fall through to the DOM.
     */
    focusable?: string
  }
}

/**
 * Template attribute shims: Vue 3.5 types + strictTemplates reject
 * data-* attributes on elements and aria attributes + title on third-party
 * components, although all three are valid HTML that fall through to the
 * DOM at runtime (e2e and cssBlock tests depend on data-*). Scoped strictly
 * by prefix — any other unknown prop still errors.
 *
 * `focusable` joins both blocks for the reason given above, and because
 * @phosphor-icons/vue declares a CLOSED prop set, so a decorative mark cannot
 * opt out of being focusable without it.
 */
declare module '@vue/runtime-core' {
  interface ComponentCustomProps {
    [key: `data-${string}`]: unknown
    [key: `data${string}`]: unknown
    [key: `aria-${string}`]: unknown
    title?: string
    focusable?: string
  }
}
