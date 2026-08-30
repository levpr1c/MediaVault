/**
 * Shared types for tagfetch auto-scan and file browsing.
 * Single source of truth — import from here, never redefine inline.
 */

// ── Scan SSE events ──────────────────────────────────────────────────────────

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
  stats: ScanStats
}

export interface SseProgressEvent {
  type: 'progress'
  filename: string
  stats: ScanStats
}

export interface SseDoneEvent {
  type: 'done'
  stats: ScanStats
}

export type SseEvent = SseInfoEvent | SseProgressEvent | SseDoneEvent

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
  filename: string
  saved: boolean
  error?: string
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
