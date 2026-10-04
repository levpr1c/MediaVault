import { computed, ref } from 'vue'
import type { ComputedRef } from 'vue'

/* show_gallery_tags — переключатель «теги по наведению».
 *
 * Ключ живёт в settings.json на бэкенде (src/app/config.py:184, дефолт True;
 * settings_ops.py:111-112 пишет его из пользовательских настроек). ФРОНТОВЫЙ
 * СТОРОНА ЕЩЁ НЕ ДОБАВЛЕНА, поэтому читаем защитно и по правилу «отсутствие
 * ключа = дефолт бэкенда»: undefined → true → чипы видны. Иначе первая сборка
 * после бэкенда молча спрятала бы теги у всех.
 *
 * Идиома кэша — та же, что у useDownloadGates/shellAuth.ts: один
 * GET /api/settings на SPA, полёт дедуплицируется, ошибка → null (то есть
 * дефолт «видны»), никаких записей. */

interface GallerySettings {
  show_gallery_tags?: boolean
}

const settings = ref<GallerySettings | null>(null)
let flight: Promise<GallerySettings | null> | null = null

/** Один GET /api/settings на SPA; любой сбой -> null (дефолт «теги видны»). */
export function loadGallerySettings(): Promise<GallerySettings | null> {
  if (flight !== null) return flight
  const promise = (async (): Promise<GallerySettings | null> => {
    try {
      const res = await fetch('/api/settings')
      if (!res.ok) return null
      const data = (await res.json()) as GallerySettings | null
      return data !== null && typeof data === 'object' ? data : null
    } catch {
      return null
    } finally {
      flight = null
    }
  })()
  flight = promise
  return promise
}

/** Сброс кэша (только тесты). */
export function resetGallerySettingsCache(): void {
  flight = null
  settings.value = null
}

/** Теги видны по умолчанию: отсутствие/мусор ключа даёт true. */
export function useV2TagMode(): ComputedRef<boolean> {
  void loadGallerySettings().then((s) => {
    settings.value = s
  })
  return computed(() => settings.value?.show_gallery_tags ?? true)
}