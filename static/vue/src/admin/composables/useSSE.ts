import { onBeforeUnmount } from 'vue'

/**
 * SSE-хелпер для админ-панели.
 *
 * Поддерживает два режима:
 *  - `connect(url, handlers)` — EventSource (GET SSE): /api/scan-progress,
 *    /api/regenerate_thumbnails/stream. Same-origin куки идут по умолчанию.
 *  - `connectPost(url, body, handlers)` — fetch + ReadableStream (POST SSE),
 *    если бэкенд когда-нибудь отдаст POST-SSE. AbortController для отмены.
 *
 * Авто-reconnect ОТКЛЮЧЁН: при ошибке соединения EventSource закрывается и
 * вызывается onError — вью показывает состояние "connection lost".
 * Очистка на unmount: EventSource.close() + AbortController.abort().
 */

export interface SSEHandlers {
  onMessage?: (data: unknown) => void
  onError?: (err: unknown) => void
}

function parseDataLine(line: string): unknown {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return undefined
  const payload = trimmed.slice(5).trim()
  if (!payload) return undefined
  return JSON.parse(payload) as unknown
}

export function useSSE() {
  let es: EventSource | null = null
  let controller: AbortController | null = null

  function close(): void {
    if (es) {
      es.close()
      es = null
    }
    if (controller) {
      controller.abort()
      controller = null
    }
  }

  function connect(url: string, handlers: SSEHandlers): void {
    close()
    es = new EventSource(url)
    es.onmessage = (e: MessageEvent<string>) => {
      try {
        handlers.onMessage?.(JSON.parse(e.data) as unknown)
      } catch {
        handlers.onError?.(new Error('invalid SSE payload'))
      }
    }
    es.onerror = () => {
      // auto-reconnect OFF: закрываем и сообщаем о потере соединения
      close()
      handlers.onError?.(new Error('connection lost'))
    }
  }

  function connectPost(url: string, body: unknown, handlers: SSEHandlers): void {
    close()
    controller = new AbortController()
    void (async () => {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
        if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`)
        const reader = resp.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split('\n\n')
          buffer = parts.pop() ?? ''
          for (const part of parts) {
            const dataLine = part.split('\n').find((l) => l.startsWith('data:'))
            if (!dataLine) continue
            try {
              const data = parseDataLine(dataLine)
              if (data !== undefined) handlers.onMessage?.(data)
            } catch {
              // малформенное событие — сообщаем и продолжаем чтение потока
              handlers.onError?.(new Error('malformed SSE event'))
            }
          }
        }
      } catch (err) {
        if (controller?.signal.aborted) return
        handlers.onError?.(err)
      }
    })()
  }

  onBeforeUnmount(close)

  return { connect, connectPost, close }
}
