/**
 * Общие утилиты content-mgmt SPA.
 * P6: hexToRgba/esc/parseTags живут в static/vue/src/shared/ — здесь реэкспорт.
 * Остальное — локальные хелперы только для этого под-приложения.
 */

export { hexToRgba } from '../shared/color'
export { esc, parseTags } from '../shared/tags'

// ── Цвета ────────────────────────────────────────────────────────────────────

/** HEX (#rrggbb) → rgba() строка. Зеркало Shared.hexToRgba (legacy/shared/utils.js). */

// ── HTML-экранирование ───────────────────────────────────────────────────────

/** Экранирование HTML-спецсимволов для вставки в v-html (паттерн легаси). */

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
