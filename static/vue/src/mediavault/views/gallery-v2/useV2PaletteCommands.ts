import { nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGallery } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'
import type { V2PaletteState } from './v2PaletteState'
import type { V2PaletteRow } from './useV2PaletteRows'

/* Применение выбранной строки палитры. Разведение по префиксу id — это и есть
 * словарь команд: id кодирует и семейство (v2-density-/v2-perpage-/v2-sort-/
 * v2-layout-), и значение, поэтому activate() не нуждается в отдельной
 * таблице соответствий. */

type GalleryStore = ReturnType<typeof useGallery>

export function useV2PaletteCommands(
  gallery: GalleryStore,
  state: V2PaletteState,
  close: () => void,
  onDensity: (density: Density) => void,
) {
  const { t } = useI18n()

  function applied(title: string): void {
    state.status.value = t('mv.gallery.paletteV2Applied', { t: title })
  }

  function applySearch(): void {
    gallery.setQuery(state.filter.value.trim())
    void gallery.fetchPage()
    close()
  }

  function applyPage(): void {
    const n = Number.parseInt(state.pageRaw.value.trim(), 10)
    const max = Math.max(1, gallery.pages)
    if (!Number.isFinite(n) || n < 1 || n > max) {
      state.status.value = t('mv.gallery.paletteV2PageInvalid', { n: max })
      return
    }
    state.mode.value = 'list'
    gallery.setPage(n)
    void gallery.fetchPage()
    close()
  }

  function applyDensity(row: V2PaletteRow): void {
    const d = row.id.slice('v2-density-'.length).toUpperCase() as Density
    onDensity(d)
    state.status.value = t('mv.gallery.paletteDensitySaved', { d })
  }

  function activate(row: V2PaletteRow | undefined): void {
    if (!row || row.disabled) return
    if (row.id === 'v2-search') {
      applySearch()
    } else if (row.id === 'v2-goto-page') {
      state.mode.value = 'page'
      state.pageRaw.value = ''
      state.status.value = ''
      void nextTick(() => state.pageInput.value?.focus())
    } else if (row.id === 'v2-clear-query') {
      gallery.setQuery('')
      void gallery.fetchPage()
      applied(row.title)
    } else if (row.id.startsWith('v2-density-')) {
      applyDensity(row)
    } else if (row.id.startsWith('v2-perpage-')) {
      const raw = row.id.slice('v2-perpage-'.length)
      gallery.setPerPage(raw === 'all' ? 200 : Number.parseInt(raw, 10))
      void gallery.fetchPage()
      applied(row.title)
    } else if (row.id.startsWith('v2-sort-')) {
      gallery.setSort(row.id.slice('v2-sort-'.length))
      void gallery.fetchPage()
      applied(row.title)
    } else if (row.id.startsWith('v2-layout-')) {
      gallery.setLayout(row.id.slice('v2-layout-'.length))
      void gallery.fetchPage()
      applied(row.title)
    }
  }

  return { applyPage, activate }
}