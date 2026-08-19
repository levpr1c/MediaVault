/* ── Shared types for Auto Tagfetch view + sub-components ── */

export interface SseInfoEvent {
  type: 'info'
  total_filtered: number
  total_all: number
  filtered_out: number
  scan_type: string
}

export interface SseProgressEvent {
  type: 'progress'
  index: number
  total: number
  status: 'ok' | 'no_tags' | 'skip'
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
}

export interface SseDoneEvent {
  type: 'done'
  saved: number
  errors: number
  skipped: number
  total: number
}

export type SseEvent = SseInfoEvent | SseProgressEvent | SseDoneEvent

export interface BrowseEntry {
  name: string
  path: string
  rel_path: string
  is_dir: boolean
  mtime: number
}

export interface BrowseResponse {
  path: string
  parent: string | null
  entries: BrowseEntry[]
}

export interface ScanStats {
  saved: number
  errors: number
  skipped: number
  total: number
}

export interface SaveResult {
  path: string
  name: string
  saved: boolean
  tags_count: number
}
