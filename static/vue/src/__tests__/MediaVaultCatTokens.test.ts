import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { cssBlock, kindOf, readCss, sourcesUnder, stripComments, tokenIn } from './tokenSources'

/* ═══════════════════════════════════════════════════════════════
 * Пять `--cat-*` слоя токенов mediavault: СУЩЕСТВОВАНИЕ в обоих блоках
 * + состояние их production-потребителя. Отщеплено от
 * `MediaVaultTokens.test.ts` по B20: тот файл стоял на 258 строках при потолке
 * проекта 250, и единственным честным запасом была именно эта связка — пять
 * токенов плюс один потребитель, с общей историей и общей двусторонней проверкой.
 *
 * ГЛАВНОЕ ОТЛИЧИЕ ОТ ПРЕЖНЕЙ ВЕРСИИ, 2026-10-11. Этот файл утверждал, что
 * `views/gallery/useGalleryMetaStrip.ts` строит `var(--cat-${category}, ${hex})`.
 * Потребитель удалён вместе с той галереей, и порт его НЕ заменил — см. запись
 * долга ниже. Заголовки describe/it поэтому ПЕРЕИМЕНОВАНЫ (прежняя формулировка
 * «first production consumer» описывала файл, которого нет); остальные имена
 * сохранены дословно, включая «(existence; the consumer is registered below)» —
 * потребитель действительно ниже, в этом же файле.
 *
 * Заодно устранено ДУБЛИРОВАНИЕ: `MediaVaultTokens.test.ts` сохранил свой
 * describe после расщепления, поэтому оба файла читали один и тот же мёртвый
 * путь и оба падали одинаково. Один тест — один владелец.
 *
 * Читатели — общие, из `tokenSources.ts`; ни одна строка логики не продублирована.
 * ═══════════════════════════════════════════════════════════════ */

const SRC_DIR = join(process.cwd(), 'src')
const styleCss = readCss(join(process.cwd(), 'src/mediavault', 'style.css'))

/* Разбор двух блоков — тот же, что в `MediaVaultTokens`; порядок важен для каскада
 * (специфичность 0,1,0 у обоих → решает source order), но проверяет его
 * `MediaVaultLightContrast`, не этот сьюит. */
const dark = stripComments(cssBlock(styleCss, ':root'))
const light = stripComments(cssBlock(styleCss, '[data-theme="light"]'))

const CATEGORIES = ['cat-artist', 'cat-copyright', 'cat-general', 'cat-character', 'cat-meta']

/* ══ ЗАПИСАННЫЙ ДОЛГ: У ПОТРЕБИТЕЛЯ БОЛЬШЕ НЕТ ══
   Задача 23 ввела `catVar()` в `views/gallery/useGalleryMetaStrip.ts` — единственного
   production-читателя этих пяти токенов. Он умер вместе с той галереей; порт
   2026-10-11 принёс `ui/GalleryTile.vue`, который красит чип ИНЛАЙНО через
   `--gv-meta-colour` (`GalleryTile.vue:294`, значение — из плоской карты
   `tag -> #rrggbb`), и не читает ни один `--cat-*`.

   `grep -rn 'var(--cat-' src --include=*.vue --include=*.css --include=*.ts`
   вне `__tests__` даёт сегодня ДВА совпадения, и оба — комментарии в
   `mediavault/style.css:96,176`. То есть светлые значения всех пяти снова мёртвый
   код — ровно тот дефект, который задача 23 закрывала. ВОССТАНОВЛЕНИЕ не здесь:
   файл принадлежит `views/gallery/ui/`, а эта задача — тестовый слой.

   Два теста ниже записывают текущее состояние ДВУСТОРОННЕ: потребителя нет
   (`'none'` у всех пяти), и литерал на категорию запрещан в любом будущем
   потребителе. Возвращение потребителя валит первый — и это правильно: тогда
   запись надо переписать, а не молча признать зелёной. */
const RETIRED_SITE = join('mediavault', 'views', 'gallery', 'useGalleryMetaStrip.ts')
const CAT_CONSUMED = ['cat-artist', 'cat-copyright', 'cat-character']
/** `general`/`meta` запрещены на карточке (`useTagCategories.ts:69`) — потребителей нет. */
const CAT_NOT_CONSUMED = ['cat-general', 'cat-meta']

/* Тот же обход production-кода, что у инварианта само-ссылки, и по той же причине:
   `__tests__` исключены, `.css` читается без комментариев. */
const SOURCE = sourcesUnder(SRC_DIR)

describe('mediavault protected tokens: existence in :root', () => {
  it('keeps all five --cat-* in both blocks (existence; the consumer is registered below)', () => {
    for (const name of CATEGORIES) {
      expect(tokenIn(dark, name), `:root --${name}`).not.toBeNull()
      expect(tokenIn(light, name), `light --${name}`).not.toBeNull()
    }
  })
})

describe('mediavault --cat-*: the production consumer (Todo 23, retired by the port)', () => {
  it('RECORDED DEBT: nothing reads --cat-* any more', () => {
    // Не «потребитель сменился», а «потребителя нет»: `useGalleryMetaStrip.ts`
    // удалён, а порт его не заменил. Если чтение вернётся, этот тест сразу станет
    // ложно-зелёным — поэтому он УДЕРЖИВАЕТ список в актуальном состоянии.
    for (const name of CATEGORIES) {
      expect(kindOf(SOURCE, name), `--${name} must have no production reader — see the recorded debt above`).toBe('none')
    }
    expect(existsSync(join(SRC_DIR, RETIRED_SITE)), `${RETIRED_SITE} must stay deleted`).toBe(false)
  })

  it('coverage is BIDIRECTIONAL: every declared --cat-* is accounted for', () => {
    const declared = CATEGORIES.filter((n) => tokenIn(dark, n) !== null)

    expect([...CAT_CONSUMED, ...CAT_NOT_CONSUMED].sort()).toEqual(declared.sort())
    // Consumed categories must keep BOTH theme values: a light override that
    // nobody reads is exactly the dead code this task set out to revive.
    for (const n of CAT_CONSUMED) expect(tokenIn(light, n), `light --${n}`).not.toBeNull()
  })

  it('a future consumer must build the name by TEMPLATE, never one literal per category', () => {
    // Форма `var(--cat-${category}, ${hex})` — токен первым, hex фолбэком — и есть
    // весь смысл задачи 23: литерал на каждую категорию сделал бы имя вторым
    // списком приоритетов. Потребителя нет, поэтому проверка отрицательная и
    // остаётся исполнимой: как только вернётся любой `var(--cat-…`, этот тест
    // всё равно поймает литералную форму.
    const literals = SOURCE.filter(([, text]) =>
      /var\(--cat-(artist|copyright|character|general|meta)\s*,/.test(text),
    ).map(([path]) => path)

    expect(literals, `--cat-* must be built by template, never written out per category: ${literals.join(', ')}`)
      .toEqual([])
  })
})
