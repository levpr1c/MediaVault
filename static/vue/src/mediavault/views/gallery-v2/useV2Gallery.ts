import { ref, watch } from 'vue'
import { readStoredDensity, storeDensity } from '../../components/gallery/density'
import type { Density } from '../../components/gallery/density'
import { readStoredWallSizing, storeWallSizing } from './v2WallSizing'
import type { WallSizing } from './v2WallSizing'

/* View-local preference wrapper (D-STORE). Общий `stores/useGallery.ts` на
 * чтение, поэтому оба префа, которыми владеет ВИД, живут здесь: шаг плотности
 * (S/M/L, legacy-ключ) и модель размера стены (fixed/rows, свой ключ).
 * Идиома у обоих одна и та же: прочитать один раз на старте, писать при каждом
 * изменении, запись гасит хранилище (private mode = работает только live).
 *
 * Пишет их тулбар, а не стор: тулбар эмитит (update:density / update:sizing),
 * а персист — дело оболочки, поэтому кнопка ничего не знает о localStorage. */
export function useV2Gallery() {
  const density = ref<Density>(readStoredDensity() ?? 'M')
  const wallSizing = ref<WallSizing>(readStoredWallSizing())

  watch(density, (d) => {
    storeDensity(d)
  })

  watch(wallSizing, (s) => {
    storeWallSizing(s)
  })

  function setDensity(d: Density): void {
    density.value = d
  }

  /** Модель размера стены: 'fixed' = клетка, 'rows' = выровненные ряды. */
  function setWallSizing(s: WallSizing): void {
    wallSizing.value = s
  }

  return { density, setDensity, wallSizing, setWallSizing }
}