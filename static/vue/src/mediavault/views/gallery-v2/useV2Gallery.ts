import { ref, watch } from 'vue'
import { readStoredDensity, storeDensity } from '../../components/gallery/density'
import type { Density } from '../../components/gallery/density'

export function useV2Gallery() {
  const density = ref<Density>(readStoredDensity() ?? 'M')

  watch(density, (d) => {
    storeDensity(d)
  })

  function setDensity(d: Density): void {
    density.value = d
  }

  return { density, setDensity }
}
