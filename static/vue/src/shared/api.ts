/**
 * Shared fetch plumbing for all Vite bundles (P6).
 * Canonical home for JSON-over-fetch helpers. Import from here —
 * do not reimplement fetchJson/mutateJson per store.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export type ApiErrorClass = new (status: number, message: string) => Error

export async function errorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string; message?: string }
    return data.error || data.message || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

export async function requestJson<T>(
  url: string,
  init?: RequestInit,
  ErrorCls: ApiErrorClass = ApiError,
): Promise<T> {
  const resp = await fetch(url, init)
  if (!resp.ok) throw new ErrorCls(resp.status, await errorMessage(resp))
  return (await resp.json()) as T
}

export function postJson<T>(url: string, body: unknown, ErrorCls: ApiErrorClass = ApiError): Promise<T> {
  return requestJson<T>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    ErrorCls,
  )
}

export function postMultipart<T>(
  url: string,
  file: File,
  field = 'file',
  ErrorCls: ApiErrorClass = ApiError,
): Promise<T> {
  const form = new FormData()
  form.append(field, file)
  return requestJson<T>(url, { method: 'POST', body: form }, ErrorCls)
}

export async function mutateJson(
  url: string,
  init?: RequestInit,
  ErrorCls: ApiErrorClass = ApiError,
): Promise<void> {
  const resp = await fetch(url, init)
  if (!resp.ok) throw new ErrorCls(resp.status, await errorMessage(resp))
}
