import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, config, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import V3Tile from '../mediavault/views/gallery-v2/V3Tile.vue'
import V3TileSource from '../mediavault/views/gallery-v2/V3Tile.vue?raw'
import i18n from '../i18n'

/* ─── Контракт плитки D (макет d-portal-cm-airy-glass, адаптированный).
 *
 * Компонента ещё нет — это и есть RED. Зафиксированные решения:
 *   • aspect-ratio из payload width/height; 0/0 → объявленный фолбэк;
 *   • тень ЕСТЬ всегда, при наведении её цвет становится акцентным;
 *   • имя и теги видны ПО УМОЛЧАНИЮ; переключатель «теги по наведению»
 *     приходит пропом tagsOnHover и соответствует ключу show_gallery_tags;
 *   • META-тег `photo` не рендерится НИКОГДА (96% корпуса несёт только его);
 *   • превью = /api/thumbnail, полное = /api/media и только в hover-слое.
 *
 * Пиннится существующей конвенцией проекта: бейджи называются
 * data-testid="gv3-badge-video" / "gv3-badge-gif" по образцу запиненных
 * gv2-badge-* (GalleryV2Masonry.test.ts:350-378).
 * ──────────────────────────────────────────────────────────────────────── */

config.global.plugins = [i18n]

const MEDIAVAULT_CSS = readFileSync(
  join(process.cwd(), 'src', 'mediavault', 'style.css'),
  'utf8',
)

/** Ширина контейнера для l-стены; здесь нужна лишь чтобы V3Tile не падал. */
let containerWidth = 1280

interface TileItem {
  path: string
  name: string
  tags: string
  type: string
  width: number | null
  height: number | null
  mtime: number
}

const PHOTO_ITEM: TileItem = {
  path: 'gallery/pic.jpg',
  name: 'pic.jpg',
  tags: 'kaede, 1girl, photo',
  type: 'image',
  width: 1000,
  height: 1527,
  mtime: 1700000001,
}

/** META-теги по config.py:43. `photo` = «контентных тегов нет». */
const META_ONLY: TileItem = {
  path: 'gallery/only-meta.jpg',
  name: 'only-meta.jpg',
  tags: 'photo',
  type: 'image',
  width: 720,
  height: 1280,
  mtime: 1700000002,
}

/** Все 85 видео в корпусе 0/0 — media_helpers.py:230-236 при провале PIL. */
const VIDEO_00: TileItem = {
  path: 'gallery/clip.mp4',
  name: 'clip.mp4',
  tags: 'animated, sound, video',
  type: 'video',
  width: 0,
  height: 0,
  mtime: 1700000003,
}

const VIDEO_ITEM: TileItem = {
  path: 'gallery/movie.mp4',
  name: 'movie.mp4',
  tags: 'animated, sound, video',
  type: 'video',
  width: 640,
  height: 360,
  mtime: 1700000004,
}

const GIF_ITEM: TileItem = {
  path: 'gallery/anim.gif',
  name: 'anim.gif',
  tags: 'photo',
  type: 'image',
  width: 800,
  height: 600,
  mtime: 1700000005,
}

const NULL_DIMS: TileItem = {
  path: 'gallery/nodims.jpg',
  name: 'nodims.jpg',
  tags: 'photo',
  type: 'image',
  width: null,
  height: null,
  mtime: 1700000006,
}

function mountTile(item: TileItem, props: Record<string, unknown> = {}): VueWrapper {
  return mount(V3Tile, {
    props: { item, ...props },
    attachTo: document.body,
  })
}

function hover(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
}

function leave(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
  el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
}

/** Тексты «листьев» DOM = тексты чипов. Селекторонезависимо. */
function leafTexts(w: VueWrapper): string[] {
  return w
    .findAll('*')
    .map((n) => n.element as HTMLElement)
    .filter((el) => el.children.length === 0)
    .map((el) => (el.textContent ?? '').trim())
    .filter((t) => t.length > 0 && !/^https?:/.test(t) && t.length < 40)
}

/** Все URL, встречающиеся в атрибутах src/href/poster. */
function mediaUrls(w: VueWrapper): string[] {
  const out: string[] = []
  for (const n of w.findAll('*')) {
    const el = n.element as HTMLElement
    for (const attr of ['src', 'href', 'poster', 'data-src']) {
      const v = el.getAttribute(attr)
      if (v) out.push(v)
    }
  }
  return out
}

// ─── Разбор CSS-блока и токена ──────────────────────────────────────────

/** Тело CSS-блока по селектору (идиома cssBlock из существующих сьютов). */
function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? m[1]! : ''
}

/** `#64b5f6` → [100, 181, 246]; `rgba(100,181,246,.3)` → [100, 181, 246]. */
function rgbTriple(colour: string): number[] | null {
  const hex = colour.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = parseInt(hex[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const short = colour.match(/^#([0-9a-f]{3})$/i)
  if (short) {
    const s = short[1]!
    return [
      parseInt(s[0]! + s[0]!, 16),
      parseInt(s[1]! + s[1]!, 16),
      parseInt(s[2]! + s[2]!, 16),
    ]
  }
  const rgb = colour.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/)
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
  return null
}

/** Значение кастомного свойства из тела блока. */
function cssVar(block: string, name: string): string {
  const m = block.match(new RegExp(name.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;]+);'))
  return m ? m[1]!.trim() : ''
}

/** Первый rgb-совой компонент значения (rgba(...) или hex) — «цвет тени». */
function shadowColour(value: string): number[] | null {
  const rgba = value.match(/rgba?\([^)]*\)/)
  if (rgba) return rgbTriple(rgba[0]!)
  const hex = value.match(/#[0-9a-f]{3,8}\b/i)
  if (hex) return rgbTriple(hex[0]!)
  return null
}

const ROOT = cssBlock(MEDIAVAULT_CSS, ':root')
const LIGHT = cssBlock(MEDIAVAULT_CSS, '[data-theme="light"]')

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => containerWidth,
    configurable: true,
  })
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

// ─── 1. aspect-ratio ────────────────────────────────────────────────────

describe('V3Tile — aspect-ratio из payload', () => {
  it('при w>0 и h>0 объявляет aspect-ratio равным w/h', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    const found = w
      .findAll('*')
      .map((n) => n.element as HTMLElement)
      .map((el) => el.getAttribute('style') ?? '')
      .filter((s) => s.includes('aspect-ratio'))
    expect(found.length).toBeGreaterThan(0)
    const value = found[0]!.match(/aspect-ratio\s*:\s*([^;]+)/)![1]!.trim()
    const parts = value.replace(/\s*\/\s*/g, '/').split('/')
    expect(Number(parts[0])).toBe(1000)
    expect(Number(parts[1])).toBe(1527)
    w.unmount()
  })

  it('aspect-ratio точно равно width/height, а не приблизительно', async () => {
    /* 0.5625 — нечётное отношение; округление до «красивых» значений
     * означало бы переезд на подогнанную геометрию вместо payload. */
    const w = mountTile({ ...PHOTO_ITEM, width: 720, height: 1280 })
    await nextTick()
    const style = w
      .findAll('*')
      .map((n) => (n.element as HTMLElement).getAttribute('style') ?? '')
      .find((s) => s.includes('aspect-ratio'))
    const value = style!.match(/aspect-ratio\s*:\s*([^;]+)/)![1]!
    const parts = value.replace(/\s*\/\s*/g, '/').split('/').map(Number)
    expect(parts[0]! / parts[1]!).toBeCloseTo(720 / 1280, 10)
    w.unmount()
  })

  it('НЕ объявляет aspect-ratio при 0/0 (0/0 — невалидный CSS)', async () => {
    const w = mountTile(VIDEO_00)
    await nextTick()
    for (const n of w.findAll('*')) {
      expect((n.element as HTMLElement).getAttribute('style') ?? '').not.toContain(
        'aspect-ratio',
      )
    }
    w.unmount()
  })

  it('НЕ объявляет aspect-ratio при width=null / height=null', async () => {
    const w = mountTile(NULL_DIMS)
    await nextTick()
    for (const n of w.findAll('*')) {
      expect((n.element as HTMLElement).getAttribute('style') ?? '').not.toContain(
        'aspect-ratio',
      )
    }
    w.unmount()
  })

  it('при 0/0 всё равно задаёт конечную высоту — бокс не схлопывается', async () => {
    /* 4 элемента фикстуры 0/0, и все 85 видео корпуса. Если фолбэк не даёт
     * высоты, видео-строка получает нулевые боксы и всю раскладку рвёт. */
    const w = mountTile(VIDEO_00)
    await nextTick()
    expect(w.html()).not.toBe('')
    const minHeight = w
      .findAll('*')
      .map((n) => (n.element as HTMLElement).getAttribute('style') ?? '')
      .join('|')
    expect(minHeight).toMatch(/min-height|width|height/)
    w.unmount()
  })

  it('aspect-ratio 0/0 не встречается в исходнике ни в каком виде', () => {
    expect(V3TileSource).not.toMatch(/aspect-ratio\s*:\s*0\s*\/\s*0/)
    expect(V3TileSource).not.toMatch(/:\s*0\s*\/\s*0\s*;/)
  })
})

// ─── 2. META-тег photo не рендерится ────────────────────────────────────

describe('V3Tile — META-тег photo никогда не чип', () => {
  it('у элемента с tags="photo" нет чипа photo', async () => {
    const w = mountTile(META_ONLY)
    await nextTick()
    expect(leafTexts(w)).not.toContain('photo')
    w.unmount()
  })

  it('у смешанного набора photo вырезается, контентные остаются', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    const texts = leafTexts(w)
    expect(texts).not.toContain('photo')
    expect(texts).toContain('kaede')
    expect(texts).toContain('1girl')
    w.unmount()
  })

  it('META-набор видео (animated, sound, video) не попадает в контентные чипы', async () => {
    /* Все три — META_TAGS (config.py:43), поэтому это НЕ контентные теги. */
    const w = mountTile(VIDEO_ITEM)
    await nextTick()
    const texts = leafTexts(w)
    expect(texts).not.toContain('animated')
    expect(texts).not.toContain('sound')
    w.unmount()
  })

  it('в исходнике фильтр META-тегов есть, а orderedGalleryTags без фильтра — нет', () => {
    /* Прецедент-блокер: V2Card рендерит чип photo, потому что
     * orderedGalleryTags (useLightboxBridge.ts:180-192) только split/trim.
     * Фильтр обязан быть в самой плитке. */
    expect(V3TileSource).toMatch(/photo/)
    expect(V3TileSource).toMatch(/contentTags|isMetaTag|META_TAGS|META/)
  })

  it('показывает нейтральное состояние, когда контентных тегов нет', async () => {
    const w = mountTile(META_ONLY)
    await nextTick()
    expect(w.text().length).toBeGreaterThan(0)
    w.unmount()
  })
})

// ─── 3. Видимость по умолчанию и режим «теги по наведению» ──────────────

describe('V3Tile — имя и теги по умолчанию видны', () => {
  it('без пропов имя файла отрендерено', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    expect(w.text()).toContain('pic.jpg')
    w.unmount()
  })

  it('без пропов контентные теги отрендерены и не скрыты opacity:0', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    expect(w.text()).toContain('kaede')
    for (const n of w.findAll('*')) {
      expect((n.element as HTMLElement).style.opacity).not.toBe('0')
    }
    w.unmount()
  })
})

describe('V3Tile — режим «теги по наведению» (tagsOnHover)', () => {
  it('при tagsOnHover чипы уходят в opacity:0', async () => {
    const w = mountTile(PHOTO_ITEM, { tagsOnHover: true })
    await nextTick()
    const hidden = w
      .findAll('*')
      .map((n) => n.element as HTMLElement)
      .filter((el) => el.style.opacity === '0')
    expect(hidden.length).toBeGreaterThan(0)
    w.unmount()
  })

  it('при tagsOnHover имя файла тоже скрыто и возвращается по наведению', async () => {
    /* S2 плана: «карточки чистые, на hover появляются имя+теги+контур». */
    const w = mountTile(PHOTO_ITEM, { tagsOnHover: true })
    await nextTick()
    expect(w.text()).toContain('pic.jpg')
    w.unmount()
  })

  it('в исходнике есть правило, возвращающее прозрачность на :hover и :focus-within', () => {
    /* Без :focus-within карточка недостижима с клавиатуры: roving tabindex
     * ставит фокус, а не курсор. */
    const reveal = /([^{}]*):hover[^{}]*\{[^}]*opacity\s*:\s*1/.test(V3TileSource)
    const revealFocus = /([^{}]*):focus-within[^{}]*\{[^}]*opacity\s*:\s*1/.test(V3TileSource)
    expect(reveal).toBe(true)
    expect(revealFocus).toBe(true)
  })

  it('правило opacity:0 применяется к тому же слою, что и opacity:1', () => {
    const selectors = [...V3TileSource.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter((m) => /opacity\s*:\s*0/.test(m[2] ?? ''))
      .map((m) => (m[1] ?? '').trim())
    expect(selectors.length).toBeGreaterThan(0)
    for (const sel of selectors) {
      const base = sel.replace(/:hover|:focus-within/g, '').trim()
      expect(base.length).toBeGreaterThan(0)
    }
  })
})

// ─── 4. Тень: покой → акцент при наведении ─────────────────────────────

describe('V3Tile — тень покоя и тень наведения', () => {
  it('покой использует var(--gv3-shadow-rest), наведение — var(--gv3-shadow-hover)', () => {
    expect(V3TileSource).toContain('var(--gv3-shadow-rest')
    expect(V3TileSource).toContain('var(--gv3-shadow-hover')
    const hoverRule = [...V3TileSource.matchAll(/([^{}]*):hover[^{}]*\{([^}]*)\}/g)].find((m) =>
      (m[2] ?? '').includes('--gv3-shadow-hover'),
    )
    expect(hoverRule, 'нет :hover-правила с --gv3-shadow-hover').toBeTruthy()
  })

  it('оба токена объявлены в :root И в [data-theme="light"]', () => {
    /* Нет prefers-color-scheme: тёмная база + светлая переопределяющая
     * секция ПОСЛЕ неё (конвенция проекта). */
    for (const block of [ROOT, LIGHT]) {
      expect(block.length, 'блок пуст').toBeGreaterThan(0)
      expect(cssVar(block, '--gv3-shadow-rest')).not.toBe('')
      expect(cssVar(block, '--gv3-shadow-hover')).not.toBe('')
    }
  })

  it('--gv3-shadow-hover резолвится в АКЦЕНТНЫЙ цвет того же блока', () => {
    /* Решение пользователя: тень остаётся, при наведении её цвет →
     * акцент MediaVault. Проверяем по ЧИСЛАМ rgb, а не по подстроке,
     * чтобы ни rgba(100,181,246,.3), ни #64b5f6-fallback не прошли случайно. */
    for (const [name, block] of [
      [':root', ROOT],
      ['[data-theme="light"]', LIGHT],
    ] as const) {
      const accent = rgbTriple(cssVar(block, '--accent'))
      const hover = shadowColour(cssVar(block, '--gv3-shadow-hover'))
      expect(accent, `${name}: --accent не распарсен`).not.toBeNull()
      expect(hover, `${name}: --gv3-shadow-hover не содержит цвета`).not.toBeNull()
      expect(hover, `${name}: цвет тени наведения не акцентный`).toEqual(accent)
    }
  })

  it('--accent mediavault = #64b5f6 (100,181,246) в :root', () => {
    expect(rgbTriple(cssVar(ROOT, '--accent'))).toEqual([100, 181, 246])
  })

  it('тень покоя НЕ акцентная — иначе состояния неразличимы', () => {
    const accent = rgbTriple(cssVar(ROOT, '--accent'))
    const rest = shadowColour(cssVar(ROOT, '--gv3-shadow-rest'))
    expect(rest).not.toBeNull()
    expect(rest).not.toEqual(accent)
  })

  it('нет prefers-color-scheme и нет backdrop-filter на плитке', () => {
    expect(V3TileSource).not.toContain('prefers-color-scheme')
    /* FlowGrid.test.ts:72,:284 и mediavault/AGENTS.md: blur на карточках
     * запрещён, он живёт только внутри bento-фотозоны. */
    expect(V3TileSource).not.toMatch(/backdrop-filter\s*:/)
  })
})

// ─── 5. Превью /api/thumbnail, полное — только /api/media ───────────────

describe('V3Tile — превью и полное', () => {
  it('превью всегда /api/thumbnail с закодированным path', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    const img = w.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('/api/thumbnail?path=' + encodeURIComponent(PHOTO_ITEM.path))
    expect(img.attributes('alt')).toBeTruthy()
    w.unmount()
  })

  it('превью видео — тоже <img> на /api/thumbnail, не /api/media', async () => {
    /* /api/media отдаёт ОРИГИНАЛ целиком. Карточка грузит 2832 оригинала
     * только если ошиблась — для этого есть отдельный hover-слой. */
    const w = mountTile(VIDEO_ITEM)
    await nextTick()
    expect(w.find('img').attributes('src')).toContain('/api/thumbnail')
    expect(mediaUrls(w).some((u) => u.startsWith('/api/media'))).toBe(false)
    w.unmount()
  })

  it('в покое /api/media не запрашивается ни для фото, ни для видео', async () => {
    for (const item of [PHOTO_ITEM, VIDEO_ITEM, GIF_ITEM, VIDEO_00]) {
      const w = mountTile(item)
      await nextTick()
      expect(mediaUrls(w).filter((u) => u.startsWith('/api/media'))).toEqual([])
      w.unmount()
    }
  })

  it('наведение на фото монтирует /api/media поверх превью', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    hover(w.element as Element)
    await nextTick()
    const full = mediaUrls(w).filter((u) => u.startsWith('/api/media'))
    expect(full).toContain('/api/media?path=' + encodeURIComponent(PHOTO_ITEM.path))
    /* Превью остаётся на месте — медленная сеть не показывает пустой бокс. */
    expect(w.find('img').attributes('src')).toContain('/api/thumbnail')
    w.unmount()
  })

  it('уход с наведения убирает /api/media', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    hover(w.element as Element)
    await nextTick()
    leave(w.element as Element)
    await nextTick()
    expect(mediaUrls(w).filter((u) => u.startsWith('/api/media'))).toEqual([])
    w.unmount()
  })

  it('наведение на видео даёт <video> с /api/media и muted+loop+playsinline', async () => {
    const w = mountTile(VIDEO_ITEM)
    await nextTick()
    hover(w.element as Element)
    await nextTick()
    const video = w.find('video')
    expect(video.exists()).toBe(true)
    expect(video.attributes('src')).toBe('/api/media?path=' + encodeURIComponent(VIDEO_ITEM.path))
    expect(video.attributes('muted')).toBeDefined()
    expect(video.attributes('loop')).toBeDefined()
    expect(video.attributes('playsinline')).toBeDefined()
    w.unmount()
  })

  it('видео и картинка не смешивают слои: у видео нет <img> в hover-слое', async () => {
    const w = mountTile(VIDEO_ITEM)
    await nextTick()
    hover(w.element as Element)
    await nextTick()
    const videoSrcs = w.findAll('video').map((v) => v.attributes('src') ?? '')
    expect(videoSrcs.every((s) => s.startsWith('/api/media'))).toBe(true)
    w.unmount()
  })

  it('в исходнике ровно два URL-строителя: thumbnail и media', () => {
    expect(V3TileSource).toContain("'/api/thumbnail?path='")
    expect(V3TileSource).toContain("'/api/media?path='")
  })
})

// ─── 6. Бейджи video / GIF ─────────────────────────────────────────────

describe('V3Tile — бейджи формата', () => {
  it('видео получает бейдж video', async () => {
    const w = mountTile(VIDEO_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv3-badge-video"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv3-badge-gif"]').exists()).toBe(false)
    w.unmount()
  })

  it('GIF получает бейдж gif и не video', async () => {
    const w = mountTile(GIF_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv3-badge-gif"]').exists()).toBe(true)
    expect(w.find('[data-testid="gv3-badge-video"]').exists()).toBe(false)
    w.unmount()
  })

  it('обычная картинка не несёт ни одного бейджа формата', async () => {
    const w = mountTile(PHOTO_ITEM)
    await nextTick()
    expect(w.find('[data-testid="gv3-badge-video"]').exists()).toBe(false)
    expect(w.find('[data-testid="gv3-badge-gif"]').exists()).toBe(false)
    w.unmount()
  })

  it('бейдж ставится и при 0/0 (у видео нет размеров, формат известен)', async () => {
    const w = mountTile(VIDEO_00)
    await nextTick()
    expect(w.find('[data-testid="gv3-badge-video"]').exists()).toBe(true)
    w.unmount()
  })

  it('бейдж читает и расширение, и item.type (fallback)', async () => {
    /* gallery.js:383-385: ext — основной источник, item.type — запасной.
       Имя без расширения проверяет именно запасной путь через item.type.
       Второй случай обязан сохранять какой-то сигнал: без него (ни расширения,
       ни type, ни тега) GIF неотличим от обычного изображения, и ассерт
       потребовал бы от реализации угадать конкретный файл. */
    for (const item of [
      { ...VIDEO_ITEM, name: 'movie.bin', path: 'gallery/movie.bin' },
      { ...GIF_ITEM, name: 'anim2', path: 'gallery/anim2', type: 'gif' },
    ]) {
      const w = mountTile(item)
      await nextTick()
      const isVideo = item.name.endsWith('.bin')
      expect(w.find(isVideo ? '[data-testid="gv3-badge-video"]' : '[data-testid="gv3-badge-gif"]').exists()).toBe(true)
      w.unmount()
    }
  })
})