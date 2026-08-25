/**
 * Общие утилиты content-mgmt SPA.
 * Не являются общим shared-модулем между mediavault и content-mgmt —
 * это локальные хелперы только для этого под-приложения.
 */

// ── Цвета ────────────────────────────────────────────────────────────────────

/** HEX (#rrggbb) → rgba() строка. Зеркало Shared.hexToRgba (legacy/shared/utils.js). */
export function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace('#', '')
  if (h.length === 3) {
    h = h.split('').map(c => c + c).join('')
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return `rgba(128,128,128,${alpha})`
  const num = parseInt(h, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r},${g},${b},${alpha})`
}

// ── HTML-экранирование ───────────────────────────────────────────────────────

/** Экранирование HTML-спецсимволов для вставки в v-html (паттерн легаси). */
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// ── Уведомления ───────────────────────────────────────────────────────────────

type NotifyType = 'success' | 'error' | 'info' | 'warning'

/**
 * Уведомление через window.Shared.notify (как в legacy) с fallback на console.
 * Паттерн скопирован из мигрированного hooks/useDownload.ts.
 */
export function notify(msg: string, type: NotifyType = 'info'): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shared = (window as any).Shared
    if (shared?.notify) {
      shared.notify(msg, type)
      return
    }
  } catch {
    // ignore
  }
  console.log(`[content-mgmt:${type}] ${msg}`)
}

// ── Теги ─────────────────────────────────────────────────────────────────────

/** "a,b,c" → ['a','b','c'] (trimmed, empty dropped). Используется FilesTab и ComicsTaggerTab. */
export function parseTags(tags: string): string[] {
  return tags.split(',').map(s => s.trim()).filter(Boolean)
}

// ── Ошибки ────────────────────────────────────────────────────────────────────

/** Достаёт текст ошибки из неизвестного значения (try/catch / rejected fetch). */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

/** Парсит body ответа API и возвращает текстовое сообщение ошибки. */
export async function readApiError(resp: Response, fallback: string): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string; message?: string }
    if (data.error) return data.error
    if (data.message) return data.message
  } catch {
    // тело не JSON
  }
  return fallback
}
