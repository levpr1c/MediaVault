import { onBeforeUnmount, onMounted, ref } from 'vue'

/* Pinned-only chrome + full-hide (D-HIDE): переключатель закрепления
 * УДАЛЁН, поэтому панели навсегда пристыкованы, и layout всегда несёт scope
 * стены. Скрытие сайдбара — единственная ОСТАВШАЯСЯ фича этого ключа: один
 * JSON-объект `{sidebarHidden}`, который пишут и вид, и страница настроек, и
 * который перечитывается на storage-событии, поэтому открытая галерея
 * переключается без перезагрузки. Классы ложатся на обёртки шелла, дети
 * остаются без состояния (toolbar эмитит show для повторного открытия,
 * sidebar эмитит hide, персист пишет вид).
 *
 * Чтение БЕЗ ПОБОЧНЫХ ЭФФЕКТОВ: никогда не пишет и не мигрирует, поэтому не
 * может пинг-понгнуться со stale-вкладкой настроек, всё ещё держащей
 * удалённые поля в памяти. Отсутствующая / нечитаемая / legacy-выгрузка
 * схлопываются в одно и то же пристыкованное состояние; legacy-поля здесь
 * ИГНОРИРУЮТСЯ и вычищаются следующей записью. */

export const V2_CHROME_KEY = 'mediavault_v2_chrome'

export interface V2ChromeState {
  sidebarHidden: boolean
}

const V2_CHROME_DEFAULT: V2ChromeState = { sidebarHidden: false }

function readV2Chrome(): V2ChromeState {
  try {
    const raw = localStorage.getItem(V2_CHROME_KEY)
    if (!raw) return { ...V2_CHROME_DEFAULT }
    const data = JSON.parse(raw) as Partial<V2ChromeState>
    return { sidebarHidden: data.sidebarHidden === true }
  } catch {
    return { ...V2_CHROME_DEFAULT }
  }
}

/** Sidebar hide/show + кросс-табовый sync. Единственный владелец ключа. */
export function useV2Chrome() {
  const sidebarHidden = ref<boolean>(readV2Chrome().sidebarHidden)

  /* Пишем объект целиком, а не мержим: именно так удалённые поля вычищаются
   * с диска при следующем hide/show. */
  function persist(): void {
    try {
      localStorage.setItem(V2_CHROME_KEY, JSON.stringify({ sidebarHidden: sidebarHidden.value }))
    } catch {
      // Private mode — chrome всё равно применяется live.
    }
  }

  function hideSidebar(): void {
    sidebarHidden.value = true
    persist()
  }

  function showSidebar(): void {
    sidebarHidden.value = false
    persist()
  }

  /* Страница настроек пишет тот же ключ, пока галерея может остаться
   * открытой — перечитываем на storage-событии, без перемонтирования. */
  function onChromeStorage(e: StorageEvent): void {
    if (e.key !== null && e.key !== V2_CHROME_KEY) return
    sidebarHidden.value = readV2Chrome().sidebarHidden
  }

  onMounted(() => window.addEventListener('storage', onChromeStorage))
  onBeforeUnmount(() => window.removeEventListener('storage', onChromeStorage))

  return { sidebarHidden, hideSidebar, showSidebar }
}