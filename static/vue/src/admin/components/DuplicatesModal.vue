<script setup lang="ts">
/**
 * DuplicatesModal — поиск и удаление дубликатов (админка).
 *
 * Группы приходят из `POST /api/find-duplicates` (кладстеринг по phash, кросс-папочный)
 * и рендерятся как СРАВНЕНИЕ: каждый файл — карточка, у которой ФОТО живёт в своей
 * области сверху (фиксированный бокс, `object-fit: contain`), а блок информации
 * отделён от неё линией. Разделение сделано ради пути: в узкой колонке рядом с
 * тегами строка пути рвалась и не читалась.
 *
 * ДЛИННЫЕ МЕТАДАННЫЕ ЖИВУТ В ПАНЕЛИ СБОКУ (owner, 2026-11-28: «можно вот эту инфу
 * сбоку делать»). До этого карточка несла весь список чипов, и карточка с ~20
 * тегами была вдвое выше соседки — группа разъезжалась по высоте, а сравнивать
 * файлы приходилось, прокручивая. Теперь карточка = фото, имя, путь (две строки),
 * размер, размеры кадра и ТИЧЕР тегов (два чипа + `+N`), а панель справа печатает
 * всё: полный путь, полный список чипов, бейдж сэмпла. Панель следует за
 * карточкой, которую читатель навёл или на которую ушёл Tab, и по умолчанию
 * описывает хранителя группы.
 *
 * Путь показывается ОТНОСИТЕЛЬНО корня хранилища, потому что он уже такой:
 * `files.path` пишется как `os.path.relpath(..., media_dir)`, а читается
 * склеиванием с `media_dir` (`_safe_media_path` в `routes/dedup.py`). Так что
 * корень вычитать не нужно — делим по последнему «/» на папку и имя.
 *
 * Хранителя предлагает бэкенд (`DupFile.keeper`): сортировка идёт по
 * `(is_sample, нет_настоящих_тегов, -size)`, затем keeper = «есть теги», если в группе
 * есть хоть один файл без тегов, иначе — первый в этом порядке. Отсюда два края:
 * в группе без единого тега предложенного хранителя НЕТ (предвыбираем первый файл),
 * а в частично-тегированной группе их НЕСКОЛЬКО (все тегированные остаются по умолчанию,
 * потому что удаление здесь теги не сливает — они просто исчезнут).
 *
 * `POST /api/remove-duplicates` принимает один батч `{ paths: string[] }` и уводит файлы
 * в `<media_dir>/.mv-trash/` через `services/trash.py`, поэтому текст говорит «в корзину»,
 * а не «удалить»: файл восстановим со страницы Trash.
 */
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { PhX } from '@phosphor-icons/vue'
import { useNotify } from '../../shared/notify'
import ModalShell from '../../shared/modal/ModalShell.vue'
import { isSfwMasked, revealFile } from '../../shared/sfw'
import SfwPlate from '../../shared/sfw/SfwPlate.vue'

const { t } = useI18n()
const { notify } = useNotify()

interface DupFile {
  /** Dimensions from the payload; 0/0 is normal and means "unknown". */
  width?: number
  height?: number
  path: string
  name: string
  size: number
  type: string
  folder_type: string
  tags: string
  is_sample?: boolean
  keeper?: boolean
}
interface DupGroup {
  key: string
  files: DupFile[]
}

/** Что выбрано в одной группе: путь хранителя + флаги «в корзину» по путям. */
/**
 * Один хранитель на группу, и это ВСЁ состояние выбора.
 *
 * Галочки «в корзину» больше нет (владелец, 2026-11-28: «надо убрать кнопку в
 * корзину, так и так НЕ ВЫБРАННЫЙ ФАЙЛ уходит в корзину»). Список к удалению был
 * ВТОРЫМ источником правды, который мог расходиться с выбором хранителя: снять
 * галочку с хранителя переносило роль, оставить её у двух файлов — тихо
 * оставляло «двух хранителей». Теперь удаляемое ВЫЧИСЛЯЕТСЯ: всё, кроме
 * хранителя, уезжает в корзину, и разойтись этим двум числам негде.
 */
interface DupChoice {
  keeper: string
}

const EMPTY_CHOICE: DupChoice = { keeper: '' }

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function readError(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string }
    return data.error || `HTTP ${resp.status}`
  } catch {
    return `HTTP ${resp.status}`
  }
}

const dupModal = ref(false)
const dupLoading = ref(false)
const dupSubmitting = ref(false)
const dupGroups = ref<DupGroup[]>([])
const choices = reactive<Record<string, DupChoice>>({})
const brokenThumbs = reactive<Record<string, boolean>>({})
/**
 * Which card's metadata the side panel of each group shows, keyed by group.
 *
 * The panel is a MASTER–DETAIL view, not a per-card block: the card keeps a
 * picture, a name, a path, two numbers and a tag teaser, and the panel holds the
 * one long list — every chip, the full path — for the card the reader is
 * pointing at or has tabbed into. Empty means "nobody chose yet", and that
 * resolves to the group's KEEPER (see {@link panelPath}), so the panel always
 * describes a file the reader is about to act on rather than an arbitrary one.
 */
const detailed = reactive<Record<string, string>>({})

/** Файлы во всех группах, помеченные к отправке в корзину. */
const pendingPaths = computed(() =>
  dupGroups.value.flatMap((g) => {
    const choice = choices[g.key]
    if (!choice) return []
    return g.files.filter((f) => f.path !== choice.keeper).map((f) => f.path)
  }),
)
const pendingCount = computed(() => pendingPaths.value.length)

function thumbUrl(f: DupFile): string {
  return `/api/thumbnail?path=${encodeURIComponent(f.path)}`
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function tagList(tags: string | null | undefined): string[] {
  if (!tags) return []
  return tags
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
}

/* ── the tag TEASER, and why the card stopped carrying the list ─────────────
   Owner, 2026-11-28, over a screenshot of one group: the second card was twice
   the height of the first because ~20 chips wrapped inside it, and he drew an
   arrow to the empty space beside the group — «можно вот эту инфу сбоку делать».
   So the card keeps a two-chip teaser plus a `+N` counter, and every chip lives
   in the side panel. Two is enough to recognise a file; the full list is one
   hover (or one Tab) away, and it no longer decides the card's height. */
const TEASER_TAGS = 2

function teaserTags(f: DupFile): string[] {
  return tagList(f.tags).slice(0, TEASER_TAGS)
}

function hiddenTagCount(f: DupFile): number {
  return Math.max(0, tagList(f.tags).length - TEASER_TAGS)
}

function isVideo(f: DupFile): boolean {
  return f.type === 'video'
}

/**
 * Путь относительно хранилища, разложенный на папку и имя.
 *
 * `files.path` уже относителен `media_dir` (бэкенд пишет `os.path.relpath`, а при
 * поиске дубликатов склеивает обратно через `_safe_media_path`), поэтому корень
 * хранилища вычитать не надо. Делим по ПОСЛЕДНЕМУ «/»: папка (с завершающим
 * слэшем) идёт дим-текстом и переносится, имя — обычным начертанием. Файл в
 * корне даёт пустую папку. Абсолютный путь, если такой когда-нибудь придёт,
 * делится так же и читается не хуже — просто первая часть будет длиннее.
 */
function pathParts(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf('/')
  if (cut < 0) return { dir: '', name: path }
  return { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }
}

/* ── SFW mode ──────────────────────────────────────────────────────────────
   Both sides of a comparison are masked: the vision of this modal is two
   pictures side by side, and masking only one side would show the same explicit
   photo through its duplicate. The box itself is the reveal — there is no nested
   confirm button, because the box is not a button and the gallery's rule is the
   one that applies here too: first activation reveals, keyboard included.
   A video renders a text placeholder (`/api/thumbnail` has no video path), so
   there is no picture to hide and nothing is masked. */
function showsThumb(f: DupFile): boolean {
  return !isVideo(f) && !brokenThumbs[f.path]
}

function isMasked(f: DupFile): boolean {
  return showsThumb(f) && isSfwMasked(f.path)
}

function revealDup(f: DupFile): void {
  if (!isMasked(f)) return
  revealFile(f.path)
}

function stateOf(g: DupGroup): DupChoice {
  return choices[g.key] ?? EMPTY_CHOICE
}

function keeperOf(g: DupGroup): string {
  return stateOf(g).keeper
}

function isRemoving(g: DupGroup, path: string): boolean {
  const keeper = keeperOf(g)
  return keeper !== '' && path !== keeper
}

function keptCount(g: DupGroup): number {
  return g.files.length - removingCount(g)
}

function removingCount(g: DupGroup): number {
  return g.files.filter((f) => isRemoving(g, f.path)).length
}

/**
 * Начальное состояние группы из ответа бэкенда: предлагаемый хранитель — первый
 * из помеченных `keeper`, а файлы без этой пометки по умолчанию идут в корзину.
 * В группе без тегов бэкенд не помечает никого — тогда хранителем становится
 * первый файл, чтобы «по умолчанию» никогда не означало «удалить всю группу».
 */
function seedChoices(): void {
  for (const key of Object.keys(choices)) delete choices[key]
  for (const key of Object.keys(brokenThumbs)) delete brokenThumbs[key]
  for (const key of Object.keys(detailed)) delete detailed[key]
  for (const g of dupGroups.value) {
    const suggested = g.files.filter((f) => f.keeper)
    const keeper = (suggested[0] ?? g.files[0])?.path ?? ''
    choices[g.key] = { keeper }
  }
}

/**
 * The path the side panel of this group describes: whatever the reader last
 * pointed at or focused, else the keeper.
 *
 * A stored path that no longer belongs to the group is ignored instead of being
 * trusted — the panel then falls back to the keeper, so it can never describe a
 * file that is not on screen (the same failure the deleted checkbox set had when
 * it outlived its group).
 */
function panelPath(g: DupGroup): string {
  const picked = detailed[g.key]
  if (picked && g.files.some((f) => f.path === picked)) return picked
  return keeperOf(g) || g.files[0]?.path || ''
}

/**
 * Group key → the card its panel describes, resolved ONCE per render instead of
 * once per readout in the template. A group whose resolved file is not in the
 * payload gets no entry, so the panel is simply not drawn for it — the panel
 * never describes a file that is not in its group.
 */
const panels = computed<Record<string, DupFile>>(() => {
  const out: Record<string, DupFile> = {}
  for (const g of dupGroups.value) {
    const file = g.files.find((f) => f.path === panelPath(g))
    if (file) out[g.key] = file
  }
  return out
})

/** Point the panel at one card. Called from pointer enter, from focus, and from
 *  the keeper radio, so every way of choosing a file lands in the same state. */
function showInPanel(g: DupGroup, f: DupFile): void {
  detailed[g.key] = f.path
}

function chooseKeeper(g: DupGroup, f: DupFile): void {
  const choice = choices[g.key]
  if (!choice) return
  choice.keeper = f.path
  // Choosing the keeper IS pointing at that card; a panel still describing the
  // previous keeper would contradict the radio the reader just moved.
  showInPanel(g, f)
}

function openFindDuplicates(): void {
  dupModal.value = true
  dupLoading.value = true
  dupGroups.value = []
  void (async () => {
    try {
      const resp = await fetch('/api/find-duplicates', { method: 'POST' })
      if (!resp.ok) throw new Error(await readError(resp))
      const data = (await resp.json()) as { groups?: DupGroup[] }
      dupGroups.value = data.groups ?? []
      seedChoices()
      if (dupGroups.value.length === 0) {
        dupModal.value = false
        notify(t('admin.database.noDuplicates'), 'success')
      }
    } catch (err) {
      dupModal.value = false
      notify(errorText(err), 'error')
    } finally {
      dupLoading.value = false
    }
  })()
}

async function removeSelectedDup(): Promise<void> {
  const paths = pendingPaths.value
  if (paths.length === 0) {
    notify(t('admin.database.noSelection'), 'error')
    return
  }
  dupSubmitting.value = true
  try {
    const resp = await fetch('/api/remove-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths }),
    })
    if (!resp.ok) throw new Error(await readError(resp))
    const data = (await resp.json()) as { removed?: number }
    const removed = data.removed ?? paths.length
    dupModal.value = false
    notify(
      t('admin.database.dupTrashed', { count: removed }),
      removed === paths.length ? 'success' : 'warn',
    )
  } catch (err) {
    notify(errorText(err), 'error')
  } finally {
    dupSubmitting.value = false
  }
}

defineExpose({ open: openFindDuplicates })
</script>

<template>
  <ModalShell
    v-if="dupModal"
    overlay-class="db-modal"
    panel-class="db-modal-box db-modal-wide db-modal-xl db-modal-tall"
    @close="dupModal = false"
  >
    <div class="db-modal-header">
      <h3 class="db-modal-title">{{ t('admin.database.findDuplicates') }}</h3>
      <button class="db-modal-close" @click="dupModal = false"><PhX /></button>
    </div>

    <div class="db-modal-body">
      <div v-if="dupLoading" class="db-empty">{{ t('common.loading') }}</div>
      <div v-else-if="dupGroups.length === 0" class="db-empty">{{ t('admin.database.noDuplicates') }}</div>
      <template v-else>
        <p class="dp-hint">{{ t('admin.database.dupHint') }}</p>
        <p class="dp-rule">{{ t('admin.database.dupKeeperRule') }}</p>

        <div class="dp-groups">
          <section
            v-for="g in dupGroups"
            :key="g.key"
            class="dp-group"
            :data-dup-group="g.key"
          >
            <header class="dp-group-head">
              <span class="dp-group-key">{{ g.key }}</span>
              <span class="dp-group-summary">
                {{ t('admin.database.dupGroupSummary', { keep: keptCount(g), trash: removingCount(g) }) }}
              </span>
            </header>

            <div class="dp-group-body">
              <div class="dp-files">
                <article
                  v-for="f in g.files"
                  :key="f.path"
                  class="dp-file"
                  :class="{
                    'dp-file-keeper': keeperOf(g) === f.path,
                    'dp-file-removing': isRemoving(g, f.path),
                    'dp-file-detailed': panelPath(g) === f.path,
                  }"
                  :data-dup-path="f.path"
                  @pointerenter="showInPanel(g, f)"
                  @focusin="showInPanel(g, f)"
                >
                  <div class="dp-photo">
                    <div
                      class="dp-box"
                      :data-sfw-mask="isMasked(f) ? 'true' : 'false'"
                      :role="isMasked(f) ? 'button' : undefined"
                      :tabindex="isMasked(f) ? 0 : undefined"
                      @click="revealDup(f)"
                      @keydown.enter.prevent="revealDup(f)"
                      @keydown.space.prevent="revealDup(f)"
                    >
                      <img
                        v-if="!isVideo(f) && !brokenThumbs[f.path]"
                        :src="thumbUrl(f)"
                        :alt="f.name"
                        loading="lazy"
                        @error="brokenThumbs[f.path] = true"
                      />
                      <span v-else class="dp-placeholder">{{ f.type || '—' }}</span>
                      <span v-if="isMasked(f)" class="dp-sfw">
                        <SfwPlate :interactive="false" />
                      </span>
                    </div>
                  </div>

                  <div class="dp-info">
                    <div class="dp-meta">
                      <span class="dp-name" :title="f.path">{{ f.name }}</span>
                      <!-- Путь относителен хранилища; в карточке он обрезан двумя
                           строками, целиком — в панели справа. Полное значение
                           всегда в `title`; `dir="auto"` + `<bdi>` держат
                           кириллицу и латиницу в правильном порядке. -->
                      <span class="dp-path" :title="f.path" dir="auto">
                        <bdi class="dp-dir">{{ pathParts(f.path).dir }}</bdi><bdi class="dp-base">{{ pathParts(f.path).name }}</bdi>
                      </span>
                      <span class="dp-kv">
                        {{ t('admin.database.dupSize') }}: {{ formatBytes(f.size) }}
                      </span>
                      <span v-if="f.width && f.height" class="dp-kv dp-dims">
                        {{ f.width }}×{{ f.height }}
                      </span>
                      <!-- Тичер: два чипа и «+N», вся простыня — в панели. -->
                      <span class="dp-kv dp-tags">
                        <span class="dp-tags-label">{{ t('admin.database.dupTags') }}:</span>
                        <template v-if="tagList(f.tags).length">
                          <span
                            v-for="tag in teaserTags(f)"
                            :key="tag"
                            class="dp-chip"
                            :data-sfw-mask="isMasked(f) ? 'true' : 'false'"
                          >{{ tag }}</span>
                          <span v-if="hiddenTagCount(f)" class="dp-more">+{{ hiddenTagCount(f) }}</span>
                        </template>
                        <span v-else class="dp-tags-none">{{ t('admin.database.dupNoTags') }}</span>
                      </span>
                    </div>

                    <div class="dp-controls">
                      <label class="dp-radio">
                        <input
                          type="radio"
                          :name="`dp-keeper-${g.key}`"
                          :checked="keeperOf(g) === f.path"
                          @change="chooseKeeper(g, f)"
                        />
                        <span>
                          {{ t('admin.database.dupKeep') }}
                          <span v-if="keeperOf(g) === f.path" class="dp-badge dp-badge-keeper">
                            {{ t('admin.database.dupKeeper') }}
                          </span>
                        </span>
                      </label>
                      <span v-if="f.is_sample" class="dp-badge dp-badge-sample">
                        {{ t('admin.database.dupSample') }}
                      </span>
                    </div>
                  </div>
                </article>
              </div>

              <!-- Панель описания: ВСЕ метаданные ОДНОЙ карточки, сбоку от группы
                   (owner, 2026-11-28: «можно вот эту инфу сбоку делать»). Она
                   следует за карточкой, на которую навели курсор или в которую
                   ушёл Tab, и по умолчанию — за хранителем группы. Имя в шапке
                   панели и полоска на карточке (`dp-file-detailed`) говорят, о
                   каком файле речь. -->
              <aside
                v-if="panels[g.key]"
                class="dp-panel"
                :data-dup-panel="g.key"
                :data-dup-panel-for="panels[g.key].path"
              >
                <div class="dp-panel-head">
                  <span class="dp-panel-name" :title="panels[g.key].path">{{ panels[g.key].name }}</span>
                  <span class="dp-panel-badges">
                    <span v-if="keeperOf(g) === panels[g.key].path" class="dp-badge dp-badge-keeper">
                      {{ t('admin.database.dupKeeper') }}
                    </span>
                    <span v-if="panels[g.key].is_sample" class="dp-badge dp-badge-sample">
                      {{ t('admin.database.dupSample') }}
                    </span>
                  </span>
                </div>

                <span class="dp-path dp-panel-path" :title="panels[g.key].path" dir="auto">
                  <bdi class="dp-dir">{{ pathParts(panels[g.key].path).dir }}</bdi><bdi class="dp-base">{{ pathParts(panels[g.key].path).name }}</bdi>
                </span>

                <span class="dp-kv">
                  {{ t('admin.database.dupSize') }}: {{ formatBytes(panels[g.key].size) }}
                </span>
                <span v-if="panels[g.key].width && panels[g.key].height" class="dp-kv">
                  {{ panels[g.key].width }}×{{ panels[g.key].height }}
                </span>

                <div class="dp-panel-tags">
                  <span class="dp-panel-tags-label">
                    {{ t('admin.database.dupTags') }}: {{ tagList(panels[g.key].tags).length }}
                  </span>
                  <div v-if="tagList(panels[g.key].tags).length" class="dp-tag-row">
                    <span
                      v-for="tag in tagList(panels[g.key].tags)"
                      :key="tag"
                      class="dp-tag"
                      :data-sfw-mask="isMasked(panels[g.key]) ? 'true' : 'false'"
                    >{{ tag }}</span>
                  </div>
                  <span v-else class="dp-tags-none">{{ t('admin.database.dupNoTags') }}</span>
                </div>
              </aside>
            </div>
          </section>
        </div>
      </template>
    </div>

    <div class="db-modal-actions">
      <span class="dp-actions-note">{{ t('admin.database.dupRestoreHint') }}</span>
      <button class="db-btn" @click="dupModal = false">{{ t('common.cancel') }}</button>
      <button
        class="db-btn db-btn-danger"
        :disabled="pendingCount === 0 || dupSubmitting"
        @click="removeSelectedDup"
      >
        {{ t('admin.database.dupConfirm', { count: pendingCount }) }}
      </button>
    </div>
  </ModalShell>
</template>

<style scoped>
/* Single-use: dp-* живёт только здесь. Общие db-modal/db-btn/db-empty — в admin/style.css. */
.dp-hint,
.dp-rule {
  margin: 0;
  color: var(--text2);
  font-size: 12px;
  line-height: 1.45;
}

.dp-hint {
  font-size: 13px;
}

.dp-rule {
  padding: 8px 10px;
  border-radius: var(--radius);
  background: var(--surface2);
}

.dp-groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dp-group {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
}

.dp-group-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.dp-group-key {
  font-size: 12px;
  color: var(--text2);
  font-weight: 600;
  font-family: monospace;
}

.dp-group-summary {
  font-size: 12px;
  color: var(--text2);
  white-space: nowrap;
}

/* Группа — это КАРТОЧКИ + ПАНЕЛЬ ОПИСАНИЯ. Панель живёт в отдельной колонке,
   поэтому длинный список тегов больше не растягивает ни одну карточку: раньше
   карточка с ~20 чипами была вдвое выше соседки и вся группа разъезжалась по
   высоте (owner, 2026-11-28). */
.dp-group-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  align-items: start;
  gap: 12px;
}

/* `auto-fill`, а не `auto-fit`: группа из двух файлов не растягивает две карточки
   на всю ширину модалки — размер карточки одинаков в любой группе, поэтому фото
   в одном ряду сравнимы. `align-items: stretch` (по умолчанию) держит карточки
   ряда одной высоты даже при разной длине имени и пути. */
.dp-files {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(232px, 1fr));
  gap: 12px;
}

.dp-file {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  overflow: hidden;
}

.dp-file-keeper {
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  background: var(--accent-glow);
}

.dp-file-removing {
  border-color: color-mix(in srgb, var(--danger) 45%, transparent);
}

/* Which card the panel is describing. A hairline bar on the edge FACING the
   panel, so the two read as one object without competing with the keeper's
   accent border or the removing red. */
.dp-file-detailed {
  box-shadow: inset -3px 0 0 var(--accent);
}

/* ФОТО — своя область: только картинка и её площадка, ничего из инфы.
   Прозрачный фон, чтобы подсветка хранителя/корзины читалась по всей карточке. */
.dp-photo {
  flex: 0 0 auto;
  padding: 8px;
}

.dp-info {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  gap: 8px;
  min-width: 0;
  padding: 8px 12px 12px;
  border-top: 1px solid var(--border);
}

/* Фиксированный бокс, картинка вписывается в него: панели не разъезжаются по высоте. */
.dp-box {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 220px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface2);
  position: relative;
}

.dp-box img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  transition: filter 160ms ease;
}

/* SFW: the picture, not the box. `filter` keeps the box, so the row's height is
   unchanged and only the content is hidden. */
.dp-box[data-sfw-mask='true'] img {
  filter: blur(18px) saturate(0.75);
}

.dp-box[data-sfw-mask='true'] {
  cursor: pointer;
}

.dp-box:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.dp-sfw {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px;
  pointer-events: none;
}

/* Tags are blurred with `filter`, not removed: the metrics survive, so the row
   cannot reflow, and `user-select` stops a masked label being copied out. */
.dp-chip[data-sfw-mask='true'] {
  filter: blur(6px);
  user-select: none;
}

/* The panel's chips carry their own class, not `.dp-chip`: `SfwAdmin` counts
   `.dp-chip` as one teaser chip per card, and sharing the class with the full
   list would count every tag twice. The treatment is deliberately identical.
   Two rules and not one selector list, because `cssBlock()` matches a selector
   only when the literal `{` follows it. */
.dp-tag[data-sfw-mask='true'] {
  filter: blur(6px);
  user-select: none;
}

.dp-placeholder {
  color: var(--text2);
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.4px;
}

.dp-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text2);
  min-width: 0;
}

.dp-name {
  color: var(--text);
  font-weight: 600;
  word-break: break-all;
}

/* Путь: папка дим-текстом и с переносами, имя — обычным. `direction: rtl` здесь
   больше нет: оно обрезало НАЧАЛО пути и переставляло знаки в кириллических
   именах. Полная строка — в `title`; `<bdi>` изолирует два сегмента друг от
   друга, поэтому смешанная кириллица/латиница не переупорядочивается. */
.dp-path {
  display: block;
  font-family: monospace;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text2);
  overflow-wrap: anywhere;
}

.dp-dir {
  color: var(--text2);
}

.dp-base {
  color: var(--text);
  font-weight: 600;
}

/* In the CARD both the name and the path are clamped to two lines: a nested
   folder or a long filename must not make one card taller than its twin in the
   same row — that inequality is what the panel exists to remove. The full string
   is always in `title`, and the panel prints it unclamped. */
.dp-file .dp-name,
.dp-file .dp-path {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.dp-kv {
  line-height: 1.4;
}

/* One line, always: the teaser can be two chips or none, and it never wraps —
   that is the whole point of moving the list into the panel. */
.dp-tags {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.dp-tags-label {
  flex: 0 0 auto;
}

.dp-tags-none {
  flex: 0 0 auto;
}

.dp-chip {
  display: inline-block;
  flex: 0 0 auto;
  max-width: 104px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-glow);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* How many chips the card is NOT showing. Dashed, so it reads as a counter and
   not as one more tag. */
.dp-more {
  flex: 0 0 auto;
  padding: 1px 6px;
  border: 1px dashed var(--border);
  border-radius: 999px;
  color: var(--text2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

/* ── ПАНЕЛЬ ОПИСАНИЯ ───────────────────────────────────────────────────────
   Сбоку от карточек, `sticky` внутри тела модалки: когда группа всё-таки
   длиннее экрана (четыре карточки в два ряда), панель остаётся на виду, пока
   карточки прокручиваются. `align-self: start` обязателен, иначе sticky не
   работает — элемент растянут на всю высоту ряда. */
.dp-panel {
  position: sticky;
  top: 0;
  z-index: 1;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  /* DEFINITE height, not `max-`. A panel that grew with the tag count re-laid out
     every group below it whenever the pointer moved between two cards (measured:
     the 102-tag file made its group 244px taller than the 1-tag one). 420px is
     the height a card has — photo plate 236 + the info block — so the panel is
     exactly as tall as the cards it describes, the group's height stops
     depending on one file's tag list, and a long list scrolls inside the panel.
     `100dvh - 240px` is the escape hatch for a short window: header, actions and
     the body's padding come off the top, so the panel never pushes the group past
     the body's scrollport. */
  height: min(420px, calc(100dvh - 240px));
  padding: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  font-size: 12px;
  color: var(--text2);
}

/* Name on its own line, badges under it: squeezing a long filename beside a
   «Keeper» pill is what broke `.jpg` across two lines. */
.dp-panel-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
}

/* The name is the echo: the panel prints it FIRST and bold, so which card it
   describes is never a guess. */
.dp-panel-name {
  min-width: 0;
  color: var(--text);
  font-weight: 700;
  font-size: 13px;
  word-break: break-all;
}

.dp-panel-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

/* Unclamped here: this is the readout that exists BECAUSE the card has to clip. */
.dp-panel-path {
  display: block;
}

.dp-panel-tags {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.dp-panel-tags-label {
  color: var(--text2);
  font-variant-numeric: tabular-nums;
}

.dp-tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.dp-tag {
  display: inline-block;
  max-width: 100%;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-glow);
  color: var(--text);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.dp-controls {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: auto;
  font-size: 12px;
  color: var(--text);
}

.dp-radio {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  cursor: pointer;
  line-height: 1.35;
}

.dp-radio input {
  margin: 2px 0 0;
  flex-shrink: 0;
  accent-color: var(--accent);
}

.dp-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.dp-badge-keeper {
  background: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent);
}

.dp-badge-sample {
  align-self: flex-start;
  background: color-mix(in srgb, var(--warning) 20%, transparent);
  color: var(--warning);
}

.dp-actions-note {
  margin-right: auto;
  align-self: center;
  font-size: 11px;
  color: var(--text2);
  line-height: 1.3;
  max-width: 46%;
}

/* ── Тесный экран (модалка 358px при вьюпорте 390) ──────────────────────────
   Панель НЕ становится колонкой: она уезжает ПОД карточки одним блоком и
   продолжает следовать за той же выбранной карточкой. Так выбран вариант
   «ниже», а не «раскрывать карточку по тапу», потому что раскрытие по тапу
   возвращает ровно ту болезнь, которую мы лечим: одна карточка скачет по высоте
   и расталкивает соседку, которую читатель в этот момент сравнивает. Блок под
   карточками высоту соседей не трогает вообще, а выбор в нём тот же — состояние
   одно, меняется только место. */
@media (max-width: 620px) {
  .dp-group-body {
    grid-template-columns: minmax(0, 1fr);
  }

  .dp-files {
    grid-template-columns: minmax(0, 1fr);
  }

  /* `sticky` в одноколоночной раскладке бессмысленно (панель уже не в колонке
     рядом) и вредно: она наезжала бы на карточки снизу. Высота тоже становится
     свободной: под карточками нет второй колонки, с которой надо совпадать. */
  .dp-panel {
    position: static;
    height: auto;
    max-height: none;
    overflow: visible;
  }

  .dp-box {
    height: 180px;
  }

  .dp-actions-note {
    display: none;
  }
}
</style>
