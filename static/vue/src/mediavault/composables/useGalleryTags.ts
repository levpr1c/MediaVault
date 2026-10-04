/**
 * useGalleryTags — реактивное чтение косметического ключа `show_gallery_tags`.
 *
 * КОНТРАКТ ДЛЯ ГАЛЕРЕИ:
 *   const showTags = useGalleryTags()   // Ref<boolean>, true = теги видны всегда
 *   <V3Tile :tags-on-hover="!showTags" />   // или useTagsOnHover() — уже инверсия
 *
 * Настройка живёт в settings.json и меняется на странице настроек (store
 * useSettingsStore → POST /api/settings), а читает её галерея — другой SPA-билд,
 * поэтому ключ дублируется здесь константой, а НЕ импортом из settings/:
 * mediavault-чанк не должен тянуть pinia-стор страницы настроек. Дублирование
 * закреплено тестом (SettingsApp.test.ts, группа «useGalleryTags»).
 *
 * Чтение — тем же путём, что матрица загрузок (utils/shellAuth.ts
 * useDownloadGates): ОДИН GET /api/settings на SPA, реактивный ref по умолчанию
 * в дефолтном состоянии (default-ON первая отрисовка, без «мигания» тегов).
 *
 * ФОЛБЭК ВСЕГДА `true`: ключ может отсутствовать (старый settings.json, ответ без
 * него, 401, сетевая ошибка), и молча спрятать теги у всех нельзя — при
 * неопределённости показываем то же, что показывали раньше. Не-boolean значение
 * (строка/число) тоже трактуется как «неизвестно»: backend уже приводит ключ к
 * bool (services/settings_ops.py), строки — легаси.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'

/** Ключ в settings.json и в ответе GET /api/settings (см. settings_ops.py). */
export const SHOW_GALLERY_TAGS_KEY = 'show_gallery_tags'

/** Совпадает с бэкенд-дефолтом (config.py DEFAULT_SETTINGS: 'show_gallery_tags': True). */
export const DEFAULT_SHOW_GALLERY_TAGS = true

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
        // Сеть/парсинг — остаётся дефолт (теги видны).
      }
    })()
  }
  return state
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