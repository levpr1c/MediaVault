import { ref } from 'vue'
import { readStoredDensity, storeDensity } from '../../components/gallery/density'
import type { Density } from '../../components/gallery/density'

/**
 * v4-local UI state — everything the shared gallery store must NOT own.
 *
 * The store (`stores/useGallery.ts`) is READ-ONLY for this view: it holds
 * the server truth (items/page/perPage/query/folders/sort) and nothing
 * else. Preview density, sidebar visibility, the command palette and the
 * roving focus index are view preferences, so they live here.
 *
 * Density persists through the SHARED `mediavault_thumb_size` key
 * (`components/gallery/density.ts`) — the same numeric width string legacy
 * and gallery-v2 write — so a density picked in v4 is already in force in
 * the other generations. v4 never forks the key.
 */
export function useGv4State() {
  const density = ref<Density>(readStoredDensity() ?? 'M')
  const sidebarVisible = ref<boolean>(true)
  const paletteOpen = ref<boolean>(false)
  const focusIdx = ref<number>(-1)

  function setDensity(next: Density): void {
    if (next === density.value) return
    density.value = next
    storeDensity(next)
  }

  function toggleSidebar(): void {
    sidebarVisible.value = !sidebarVisible.value
  }

  function togglePalette(): void {
    paletteOpen.value = !paletteOpen.value
  }

  return {
    density,
    setDensity,
    sidebarVisible,
    toggleSidebar,
    paletteOpen,
    togglePalette,
    focusIdx,
  }
}
