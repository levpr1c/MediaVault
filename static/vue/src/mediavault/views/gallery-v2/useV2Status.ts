import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGallery } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { WallSizing } from './v2WallSizing'
import type { Ref } from 'vue'

/* Формула статусной строки (D12). Текст только — кнопок здесь нет.
 *
 * Диапазон X–Y из Z: постраничные режимы читают правду URL
 * (page/perPage/total), All читает загруженный префикс (1–items.length), чтобы
 * частичные чанки по 200 честно показывали, что видно на самом деле.
 *
 * {layout} показывает МОДЕЛЬ, а не имя ветки стора: у стены их две (fixed /
 * rows), и слово «masonry» в статусе вводило бы в заблуждение ровно в том
 * режиме, который пользователь только что выбрал. Ветка bento модели размера не
 * имеет и остаётся именем ветки. */

type GalleryStore = ReturnType<typeof useGallery>

export function useV2Status(
  gallery: GalleryStore,
  density: Readonly<Ref<Density>>,
  isAllMode: Readonly<Ref<boolean>>,
  wallSizing: Readonly<Ref<WallSizing>>,
) {
  const { t } = useI18n()

  /* Буква плотности для статуса: тот же ref, что у сегмента тулбара и у обоих
   * гридов (у выровненных рядов плотность — это высота ряда). */
  function previewSize(): string {
    return density.value
  }

  function folderLabel(): string {
    if (gallery.folders.length === 0 || gallery.folders.includes('all'))
      return t('mv.galleryV2.folderAll')
    return gallery.folders.join(',')
  }

  const rangeFirst = computed<number>(() => {
    if (gallery.total === 0) return 0
    if (isAllMode.value) return 1
    return (gallery.page - 1) * gallery.perPage + 1
  })

  const rangeLast = computed<number>(() => {
    if (isAllMode.value) return gallery.items.length
    return Math.min(gallery.page * gallery.perPage, gallery.total)
  })

  const statusText = computed<string>(() =>
    t('mv.galleryV2.status', {
      shown: `${rangeFirst.value}–${rangeLast.value}`,
      total: gallery.total,
      layout: gallery.layout === 'bento' ? 'bento' : wallSizing.value,
      size: previewSize(),
      folder: folderLabel(),
      sort: gallery.sort,
      tag: '',
      query: gallery.query ? t('mv.galleryV2.statusQuery', { query: gallery.query }) : '',
    }),
  )

  return { statusText }
}