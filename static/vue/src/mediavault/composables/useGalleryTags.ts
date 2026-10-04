/**
 * useGalleryTags — ЕДИНСТВЕННЫЙ владелец ключа `show_gallery_tags`.
 *
 * КОНТРАКТ ДЛЯ ГАЛЕРЕИ:
 *   const showTags = useGalleryTags()          // Ref<boolean>, true = теги видны всегда
 *   <V3Tile :tags-on-hover="!showTags" />      // или useTagsOnHover() — уже инверсия
 *   void setShowGalleryTags(true)              // запись из тулбара (POST /api/settings)
 *
 * Настройка живёт в settings.json, но переключателя в НАСТРОЙКАХ больше нет
 * (пользовательское решение): режим выбирается seg-группой TAGS в тулбаре
 * галереи, поэтому пишет его сам вид. Ключ дублируется здесь константой, а НЕ
 * импортом из settings/: mediavault-чанк не должен тянуть pinia-стор страницы
 * настроек.
 *
 * Чтение — тем же путём, что матрица загрузок (utils/shellAuth.ts
 * useDownloadGates): ОДИН GET /api/settings на SPA, реактивный ref по умолчанию
 * в дефолтном состоянии (default-HOVER первая отрисовка, без «мигания» чипов).
 *
 * ФОЛБЭК ВСЕГДА `false` (дефолт пользователя — теги по наведению): ключ может
 * отсутствовать (старый settings.json, ответ без него, 401, сетевая ошибка), и
 * показывать чипы всем без спроса нельзя. Не-boolean значение (строка/число)
 * тоже трактуется как «неизвестно»: backend уже приводит ключ к bool
 * (services/settings_ops.py), строки — легаси.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { postJson } from '../../shared/api'

/** Ключ в settings.json и в ответе GET /api/settings (см. settings_ops.py). */
export const SHOW_GALLERY_TAGS_KEY = 'show_gallery_tags'

/** Совпадает с бэкенд-дефолтом (config.py _DEFAULT_SETTINGS: 'show_gallery_tags': False). */
export const DEFAULT_SHOW_GALLERY_TAGS = false

const state = ref<boolean>(DEFAULT_SHOW_GALLERY_TAGS)
let loading = false
let epoch = 0

/**
 * Настройка как есть: `true` — теги видны на карточках постоянно,
 * `false` — только по наведению. Реактивна: ответ GET /api/settings обновляет
 * значение на живой странице. Первый вызов запускает единственный запрос.
 */
export function useGalleryTags(): Readonly<Ref<boolean>> {
  if (!loading) {
    loading = true
    const myEpoch = epoch
    void (async (): Promise<void> => {
      try {
        const res = await fetch('/api/settings')
        if (!res.ok) return
        const data = (await res.json()) as Record<string, unknown>
        const raw = data[SHOW_GALLERY_TAGS_KEY]
        if (myEpoch === epoch) {
          state.value = typeof raw === 'boolean' ? raw : DEFAULT_SHOW_GALLERY_TAGS
        }
      } catch {
        // Сеть/парсинг — остаётся дефолт (теги по наведению).
      }
    })()
  }
  return state
}

/**
 * Запись режима из тулбара: тот же путь, что у store.save на странице настроек
 * (postJson → POST /api/settings), плюс оптимистичное обновление — чипы
 * переключаются в ту же секунду, без ожидания ответа. Отказ бэкенда откатывает
 * значение на последнее сохранённое, и об ошибке сообщает вызывающий.
 */
export async function setShowGalleryTags(next: boolean): Promise<void> {
  const previous = state.value
  if (previous === next) return
  state.value = next
  try {
    await postJson('/api/settings', { [SHOW_GALLERY_TAGS_KEY]: next })
  } catch (err) {
    state.value = previous
    throw err
  }
}

/**
 * Инверсия под проп `tagsOnHover` плитки (true = чипы и имя только по наведению).
 * Существует, чтобы вызывающий не писал `!showTags` в шаблоне и не путал
 * направление флага.
 */
export function useTagsOnHover(): ComputedRef<boolean> {
  return computed(() => !useGalleryTags().value)
}

/** Сброс кэша и реактивного состояния (только тесты). */
export function resetGalleryTags(): void {
  loading = false
  epoch += 1
  state.value = DEFAULT_SHOW_GALLERY_TAGS
}