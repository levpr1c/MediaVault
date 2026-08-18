import { reactive } from 'vue'

export type NotifyType = 'success' | 'error' | 'warn' | 'info'

export interface NotifyOptions {
  /** Auto-dismiss duration in ms. 4000 for success/info, 6000 for error/warn. */
  duration?: number
  title?: string
}

export interface Toast {
  id: number
  message: string
  type: NotifyType
  title?: string
  duration: number
  createdAt: number
}

const toasts = reactive<Toast[]>([])
let seq = 0

export function useNotify(): { toasts: Toast[]; notify: (msg: string, type?: NotifyType, opts?: NotifyOptions) => number; dismiss: (id: number) => void } {
  function notify(message: string, type: NotifyType = 'info', opts?: NotifyOptions): number {
    const id = ++seq
    const duration = opts?.duration ?? (type === 'error' || type === 'warn' ? 6000 : 4000)
    toasts.push({ id, message, type, title: opts?.title, duration, createdAt: Date.now() })
    setTimeout(() => dismiss(id), duration)
    return id
  }

  function dismiss(id: number): void {
    const idx = toasts.findIndex(t => t.id === id)
    if (idx !== -1) toasts.splice(idx, 1)
  }

  return { toasts, notify, dismiss }
}
