/**
 * Typed client for the IQDB "replace the sample with the original" action.
 *
 * The endpoint is deliberately NOT the samples→original one
 * (`POST /api/samples/{id}/replace`, which only knows an md5 in the filename).
 * An IQDB hit is a POST ON A SITE, so the body carries the chosen hit. The
 * server re-resolves the file URL through its own site client and SSRF gate;
 * the client never sends a URL to fetch.
 */
import { postJson } from '../../shared/api'

export type ReplaceStepName = 'trashed' | 'downloaded' | 'classified'

export interface ReplaceStepStatus {
  ok: boolean
  error?: string | null
  [key: string]: unknown
}

export interface ReplaceSampleResult {
  ok: boolean
  error?: string | null
  sample_id?: string
  site?: string
  post_id?: string
  trashed?: boolean
  row_removed?: boolean
  trash_id?: number | null
  downloaded?: boolean
  classified?: boolean
  path?: string
  source_site?: string
  source_id?: string
  tags?: string
  content_rating?: string
  rating_source?: string
  steps?: Partial<Record<ReplaceStepName, ReplaceStepStatus>>
}

export interface ReplaceSamplePayload {
  sample_id: string
  site: string
  post_id: string
  post_url?: string
}

export function replaceIqdbSample(payload: ReplaceSamplePayload): Promise<ReplaceSampleResult> {
  return postJson<ReplaceSampleResult>('/api/content-mgmt/iqdb/replace-sample', payload)
}
