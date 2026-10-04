import { computed } from 'vue'
import { useGallery } from '../../stores/useGallery'
import type { GalleryItem } from '../../stores/useGallery'
import { readShellAuth } from '../../utils/shellAuth'
import { canServerDownload, deviceDownloadEnabled, useDownloadGates } from '../../utils/shellAuth'

/* W5-7 матрица скачивания (группа тулбара): роль из dataset #app (единственный
 * источник), пресет + serverRoles из одного закэшированного GET /api/settings.
 *
 * «На устройство» — последовательные якоря /api/media по загруженным записям.
 * «На сервер» доступна только для удалённых записей (файлы хранилища уже
 * лежат на сервере) — кнопка остаётся disabled, видимость по роли. */

type GalleryStore = ReturnType<typeof useGallery>

/** Пауза между якорями: браузер иначе режет пачку в один download. */
const DEVICE_DOWNLOAD_STAGGER_MS = 400

export function useV2Downloads(gallery: GalleryStore) {
  const shell = readShellAuth()
  const gates = useDownloadGates()

  const dlDeviceVisible = computed<boolean>(() =>
    deviceDownloadEnabled(shell.role, gates.value.devicePreset),
  )
  const dlServerVisible = computed<boolean>(() =>
    canServerDownload(shell.role, shell.permissions, gates.value.serverRoles),
  )
  const dlHintVisible = computed<boolean>(
    () => !dlDeviceVisible.value && !dlServerVisible.value,
  )
  const dlServerActionable = computed<boolean>(() =>
    gallery.items.some((it) => /^https?:\/\//i.test(it.path)),
  )

  function downloadLoadedToDevice(): void {
    gallery.items.forEach((it, i) => {
      window.setTimeout(() => {
        const a = document.createElement('a')
        a.href = '/api/media?path=' + encodeURIComponent(it.path)
        a.download = (it.name || 'download').split('/').pop() || 'download'
        a.rel = 'noopener'
        document.body.appendChild(a)
        a.click()
        a.remove()
      }, i * DEVICE_DOWNLOAD_STAGGER_MS)
    })
  }

  function downloadLoadedToServer(): void {
    for (const it of gallery.items as GalleryItem[]) {
      if (!/^https?:\/\//i.test(it.path)) continue
      fetch('/api/content-mgmt/search/download-async', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: it.path, source: '', tags: it.tags || '' }),
      }).catch(() => undefined)
    }
  }

  return {
    dlDeviceVisible,
    dlServerVisible,
    dlHintVisible,
    dlServerActionable,
    downloadLoadedToDevice,
    downloadLoadedToServer,
  }
}