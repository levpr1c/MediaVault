/**
 * Shared types for tagfetch auto-scan and file browsing.
 * Single source of truth — import from here, never redefine inline.
 */

// ── Scan SSE events ──────────────────────────────────────────────────────────
// Mirror the real wire frames emitted by src/app/services/tagfetch_scan.py
// (flat, snake_case). ScanStats below is DERIVED client state consumed by
// AutoScanProgress.vue — its shape must not change.

export interface ScanStats {
  total: number
  saved: number
  skipped: number
  errors: number
  totalAll: number
  index: number
}

export interface SseInfoEvent {
  type: 'info'
  total_filtered: number
  total_all: number
  filtered_out: number
  scan_type: string
}

export type SseProgressStatus = 'ok' | 'no_tags' | 'skip'

export interface SseProgressEvent {
  type: 'progress'
  index: number
  total: number
  status: SseProgressStatus
  reason?: string
  path?: string
  name?: string
  found?: number
  width?: number
  height?: number
  tag_colors?: Record<string, string>
  dan_artist?: string[]
  dan_character?: string[]
  dan_copyright?: string[]
  dan_meta?: string[]
  dan_general?: string[]
  r34_tags?: string[]
  /** Record<tagName, wireType> where wireType is tag|artist|character|copyright|metadata. */
  r34_tag_info?: Record<string, string>
}

export interface SseDoneEvent {
  type: 'done'
  saved: number
  errors: number
  skipped: number
  total: number
}

/** T7 frozen contract: per-file failure inside an otherwise healthy stream. */
export interface SseFileErrorEvent {
  type: 'file_error'
  index: number
  total: number
  path: string
  name: string
  error: string
}

export type SseEvent = SseInfoEvent | SseProgressEvent | SseDoneEvent | SseFileErrorEvent

// ── File browser ─────────────────────────────────────────────────────────────

export interface BrowseEntry {
  name: string
  is_dir: boolean
  rel_path: string
  size?: number
  /** Last-modified epoch seconds; /api/browse returns it (media.py). */
  mtime?: number
}

export interface BrowseResponse {
  entries: BrowseEntry[]
  current_path: string
  parent_path: string | null
}

// ── Save result ──────────────────────────────────────────────────────────────

export interface SaveResult {
  path: string
  name: string
  saved: boolean
  tags_count: number
}

/** Envelope returned by /api/save_all_fetched (route declares response_model=SaveAllResult). */
export interface SaveAllResponse {
  results: SaveResult[]
  saved: number
  total: number
}

/** Envelope returned by GET /api/auto_scanned_paths. */
export interface AutoScannedPathsResponse {
  paths: string[]
}

// ── Auto-scan result item ────────────────────────────────────────────────────

export interface AutoResultItem {
  filename: string
  rel_path: string
  file_path: string
  status: 'ok' | 'no_tags' | 'skip' | 'not_found' | 'db'
  statusReason?: string
  thumbUrl?: string
  is_video?: boolean
  width?: number
  height?: number
  tags?: string
  tags_by_category?: Record<string, string[]>
  source_site?: string
  artist?: string
  series?: string
}
