<template>
  <article
    class="gv3-tile" data-testid="gv3-tile" :data-path="item.path"
    :data-tags="tagsOnHover ? 'hover' : 'always'"
    @click="emit('open', item)" @mouseenter="onHoverIn" @mouseleave="onHoverOut"
  >
    <div class="gv3-ph" :style="boxStyle">
      <img
        v-if="!broken"
        class="gv3-thumb" :src="thumbUrl" :alt="item.name"
        loading="lazy" decoding="async" @error="broken = true"
      />
      <div v-else class="gv3-broken" data-testid="gv3-broken">
        <PhImageBroken :size="24" aria-hidden="true" />
        <span class="gv3-broken-name">{{ item.name }}</span>
      </div>

      <!-- Полный файл монтируется ТОЛЬКО на наведении: иначе 2832 карточки
           в покое грузили бы 2832 оригинала. Превью снизу остаётся до load. -->
      <div v-if="hoverLayer" class="gv3-hover" data-testid="gv3-hover">
        <video
          v-if="isVideo" class="gv3-full" :src="fullUrl" muted loop playsinline
          preload="metadata"
        />
        <img
          v-else class="gv3-full" :class="{ 'gv3-full--ready': fullReady }" :src="fullUrl"
          alt="" aria-hidden="true" @load="fullReady = true"
        />
      </div>

      <span v-if="isVideo" class="gv3-badge gv3-badge-video" data-testid="gv3-badge-video">
        <PhPlay :size="10" weight="fill" aria-hidden="true" />{{ ext.toUpperCase() }}
      </span>
      <span
        v-else-if="isGif" class="gv3-badge gv3-badge-gif" data-testid="gv3-badge-gif"
      >GIF</span>
    </div>

    <!-- Инлайн-opacity, а не v-if: переключатель режима не должен пересоздавать
         DOM. Возврат видимости — CSS `!important`, он бьёт инлайн. -->
    <div class="gv3-meta" :style="metaStyle" data-testid="gv3-meta">
      <span class="gv3-name" data-testid="gv3-name">{{ item.name }}</span>
      <GalleryTagChips v-if="chips.length > 0" :tags="chips" size="sm" />
      <span v-else class="gv3-notags" data-testid="gv3-notags">
        {{ t('mv.gallery.tileNoTags') }}
      </span>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhImageBroken, PhPlay } from '@phosphor-icons/vue'
import type { GalleryItem } from '../../stores/useGallery'
import GalleryTagChips from '../../components/gallery/GalleryTagChips.vue'
import { contentTags } from '../../components/gallery/galleryTags'

/* Плитка варианта D (макет d-portal-cm-airy-glass): скос углов, тень покоя и
 * ЦВЕТОВОЙ переход тени в акцент при наведении. Геометрия приходит не отсюда,
 * а из rows/packRows.ts — здесь только бокс и содержимое.
 *
 * tabindex на корне НЕ ставится намеренно: фокус принадлежит СЕТКЕ-ХОЗЯИНУ
 * (стена выровненных рядов носит roving на .gv3-hit внутри ячейки, старые
 * гриды — на .gv2-card). Зашитый tabindex="0" сделал бы каждую плитку
 * ОТДЕЛЬНОЙ остановкой Tab, то есть на 2832 карточках обход Tab перестал бы
 * доходить до конца — ровно та регрессия, которую стена и чинит.
 * Клавиатурная доступность сохраняется: .gv3-tile:focus-within ловит фокус
 * внутри (хит лежит ниже корня), поэтому тень наведения и возврат тегов
 * по фокусу работают как прежде. */

const props = withDefaults(
  defineProps<{
    item: GalleryItem
    /** Ключ настройки show_gallery_tags: чипы и имя только по наведению. */
    tagsOnHover?: boolean
  }>(),
  { tagsOnHover: false },
)

const emit = defineEmits<{ open: [item: GalleryItem] }>()

const { t } = useI18n()

/* `contentTags` отсекает META-набор, и в первую очередь `photo`: в живом
 * корпусе 2728 из 2832 строк несут только его, то есть чип `photo` на карточке
 * — это «контентных тегов нет», а не тег. */
const chips = computed<string[]>(() => contentTags(props.item.tags || ''))

const ext = computed<string>(() =>
  (props.item.name || '').split('.').pop()?.toLowerCase() ?? '',
)

/* Формат по расширению, item.type — запасной (gallery.js:383-385). */
const VIDEO_EXTS: readonly string[] = ['mp4', 'webm', 'mov', 'avi', 'mkv']
const isVideo = computed<boolean>(
  () =>
    VIDEO_EXTS.includes(ext.value) ||
    (props.item.type || '').toLowerCase().includes('video'),
)
const isGif = computed<boolean>(
  () => ext.value === 'gif' || (props.item.type || '').toLowerCase() === 'gif',
)

/* Превью = /api/thumbnail для ЛЮБОГО типа; /api/media — оригинал, и он живёт
 * только в hover-слое (FlowTile.vue:84-89). */
const thumbUrl = computed<string>(
  () => '/api/thumbnail?path=' + encodeURIComponent(props.item.path),
)
const fullUrl = computed<string>(
  () => '/api/media?path=' + encodeURIComponent(props.item.path),
)

/* Пропорции берём из payload. Когда их нет (NULL и все 85 видео корпуса),
 * `aspect-ratio` невалиден, поэтому задаём конечную высоту — иначе видео-строка
 * схлопнется и порвёт раскладку. */
const boxStyle = computed((): Record<string, string> => {
  const w = props.item.width
  const h = props.item.height
  // aspect-ratio из payload здесь больше НЕ задаётся: он конфликтовал с
  // размером бокса, который вычислил пакер, и плитка показывала картинку
  // natural-размера пустым низом. Бокс задаёт packRows/packGrid, а разница
  // пропорций снимается object-fit: cover. 0/2x0 (норма для видео) — фолбэк.
  if (w && h && w > 0 && h > 0) return {}
  return { 'min-height': '120px' }
})

const metaStyle = computed((): Record<string, string> =>
  props.tagsOnHover ? { opacity: '0' } : {},
)

const broken = ref(false)
const hoverLayer = ref(false)
const fullReady = ref(false)

function onHoverIn(): void {
  hoverLayer.value = true
}
function onHoverOut(): void {
  hoverLayer.value = false
  fullReady.value = false
}
</script>

<style scoped>
.gv3-tile {
  /* Скос углов макета D; --gv3-chamfer локальный — в общий токен-слой
     mediavault/style.css не выносится, он нужен только плитке. */
  --gv3-chamfer: 10px;
  --gv3-clip: polygon(0 var(--gv3-chamfer), var(--gv3-chamfer) 0, 100% 0,
    100% calc(100% - var(--gv3-chamfer)), calc(100% - var(--gv3-chamfer)) 100%, 0 100%);
  display: flex;
  flex-direction: column;
  /* Плитка обязана занять всю высоту ячейки: ячейку sizing задаёт пакер, и без
     этого плитка схлопывалась до содержимого, оставляя пустое место снизу. */
  height: 100%;
  /* Якорь для мета-строки, которая в режиме «по наведению» лежит поверх кадра. */
  position: relative;
  min-width: 0;
  overflow: hidden;
  overflow-anchor: none;
  clip-path: var(--gv3-clip);
  background: var(--v2c-surface, #1a1c26);
  border: 1px solid var(--glass-border, rgba(255, 255, 255, 0.12));
  box-shadow: var(--gv3-shadow-rest, 0 12px 40px rgba(0, 0, 0, 0.5));
  cursor: pointer;
  transition: box-shadow 0.16s ease;
}
.gv3-tile:hover,
.gv3-tile:focus-within {
  box-shadow: var(--gv3-shadow-hover, 0 12px 40px rgba(100, 181, 246, 0.35));
}
/* Кольцо фокуса отдельно не рисуем: акцентный `0 0 0 1px` уже входит в
   --gv3-shadow-hover, который и срабатывает на :focus-within. */
.gv3-ph {
  position: relative;
  display: block;
  width: 100%;
  /* Зона превью забирает всю высоту плитки минус мета-строка. Раньше здесь
     стояло соотношение сторон из payload, и оно ПЕРЕБИВАЛО размер бокса, который
     задал пакер: при fixed-клетке 275x393 картинка 360x217 занимала 271x163,
     и две трети клетки оставались пустыми. Размер бокса решает пакер
     (rows/packRows, rows/packGrid), плитка его только исполняет. */
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  background: var(--v2c-surface-container, #1e2030);
}
.gv3-thumb {
  display: block;
  width: 100%;
  /* Высотаauto здесь была визуальным дефектом: бокс картинки выводился из
     natural aspect, и object-fit: cover на боксе неверного размера не
     срабатывал — cover работает только когда бокс ЗАДАПАН. */
  height: 100%;
  /* Превью режется по 21:9 вне [0.4286, 2.3333] (config.py:148), поэтому
     отданный кадр может отличаться от пропорций payload — cover обязателен. */
  object-fit: cover;
}
.gv3-hover { position: absolute; inset: 0; }
.gv3-full {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  background: #0a0a14;
}
.gv3-full--ready { opacity: 1; }
.gv3-broken {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 120px;
  color: var(--v2c-on-surface-variant, #9395a6);
}
.gv3-broken-name {
  max-width: 80%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}
.gv3-badge {
  position: absolute;
  z-index: 2;
  top: 8px;
  right: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 4px;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.gv3-badge-video { background: rgba(25, 118, 210, 0.9); }
.gv3-badge-gif { background: rgba(123, 97, 255, 0.9); }
.gv3-meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}
.gv3-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--v2c-on-surface-variant, #9395a6);
}
.gv3-notags {
  font-size: 11px;
  color: var(--v2c-on-surface-variant, #9395a6);
  opacity: 0.7;
}
.gv3-tile[data-tags='hover'] .gv3-meta {
  opacity: 0;
  transition: opacity 0.16s ease;
}
.gv3-tile[data-tags='hover']:hover .gv3-meta,
.gv3-tile[data-tags='hover']:focus-within .gv3-meta {
  opacity: 1 !important;
}
/* Режим «по наведению»: мета-строка не должна резервировать высоту.
   Замер: .gv3-meta = 67px при opacity 0, поэтому фото получало 322 из 391 —
   в светлой теме это белая полоса во всю ширину клетки. Выходим из потока и
   кладём мета поверх кадра; по наведению она проявляется (правило выше).
   Только при hover: hover — на тач-устройствах мета видна всегда, и если бы
   она лежала поверх фото, то навсегда закрыла бы нижний край кадра. */
@media (hover: hover) {
  .gv3-tile[data-tags='hover'] .gv3-meta {
    position: absolute;
    inset: auto 0 0 0;
    z-index: 3;
    padding: 24px 12px 10px;
    background: linear-gradient(to top, rgb(0 0 0 / 0.75), rgb(0 0 0 / 0));
  }
  .gv3-tile[data-tags='hover'] .gv3-name { color: #fff; }
  /* .gv3-notags — последний потомок, то есть стоит на самом тёмном краю
     скрима. Его собственный тёмно-серый (rgb(98,98,127) при opacity 0.7) на
     почти чёрном не читался — это видно только на скриншоте. */
  .gv3-tile[data-tags='hover'] .gv3-notags { color: rgb(255 255 255 / 0.75); }
}
/* Без курсора наведения чипы недостижимы: показываем всегда. */
@media (hover: none) {
  .gv3-tile[data-tags='hover'] .gv3-meta { opacity: 1 !important; }
}
@media (prefers-reduced-motion: reduce) {
  .gv3-tile,
  .gv3-tile[data-tags='hover'] .gv3-meta { transition: none; }
}
</style>
