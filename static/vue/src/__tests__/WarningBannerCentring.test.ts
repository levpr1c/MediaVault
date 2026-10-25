import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* ═══════════════════════════════════════════════════════════════════════════
 * Гард центрирования баннера пустого каталога (`portal/WarningBanner.vue`).
 *
 * ЗАЧЕМ. В HOME-FREEZE баннер центрируется через `left: 50%` +
 * `transform: translateX(-50%)`, но компонент — `motion.div`, и motion-v, как
 * только пружина досчитала, пишет inline-стиль `transform: none`. Inline
 * перебивает таблицу стилей, `translateX(-50%)` исчезает, и на середину
 * вьюпорта встаёт левый КРАЙ баннера.
 *
 * Замерено в Firefox на реальном бандле (templates/home.html + собранные
 * portal.js/portal.css, mv_home_config.media_dir_empty: true), 2026-10-16:
 *
 *     viewport   banner.left   смещение центра баннера
 *     1440       720 (½)       +215.5px
 *      900       450 (½)       +215.5px
 *      390       195 (½)       +179px
 *      320       160 (½)       +144px
 *
 * Поэтому приложение центрирует баннер ПОЗИЦИОНИРОВАНИЕМ — `left: 0; right: 0;
 * margin-inline: auto` при заданной `width: max-content`, — а этот способ
 * transform не трогает вообще, и inline-стиль motion-v его сломать не может.
 *
 * ЧЕГО ЭТОТ ГАРД НЕ ДЕЛАЕТ. happy-dom не считает layout, поэтому ни вёрстку,
 * ни реальное положение баннера он не проверяет и проверять не может. Он
 * защищает ровно один инвариант: ЭФФЕКТИВНОЕ правило `.v2c-banner` в исходнике
 * центрирует полями, а не трансформом. Геометрию стережёт браузерный промер,
 * а не этот файл — не выдавать зелёный vitest за доказательство вёрстки.
 * ═══════════════════════════════════════════════════════════════════════════ */

const CSS = readFileSync(join(import.meta.dirname, '..', 'portal', 'style.css'), 'utf8')

/** Комментарии вырезаны целиком: проза этого проекта цитирует код, включая `{`/`}`. */
const CLEAN = CSS.replace(/\/\*[\s\S]*?\*\//g, '')

/** Тела правил с селектором ровно `.v2c-banner` (не `-text` / `-dot` / `::after`), по порядку исходника. */
function bannerRules(): string[] {
  return [...CLEAN.matchAll(/\.v2c-banner\s*\{([^}]*)\}/g)].map((m) => m[1] ?? '')
}

/** Последнее объявление свойства среди этих правил — то, что победит в каскаде при равной специфичности. */
function effective(property: string): string | null {
  let value: string | null = null
  for (const rule of bannerRules()) {
    const m = new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;]+)`).exec(rule)
    if (m?.[1]) value = m[1].replace(/\s+/g, ' ').trim()
  }
  return value
}

describe('WarningBanner — центрирование', () => {
  it('селектор найден: иначе гард утверждал бы ничто', () => {
    expect(bannerRules().length).toBeGreaterThan(0)
  })

  it('центрируется полями, а не трансформом', () => {
    expect(effective('left')).toBe('0')
    expect(effective('right')).toBe('0')
    expect(effective('margin-inline')).toBe('auto')
  })

  it('ширина остаётся max-content, иначе left/right растянули бы баннер во всю строку', () => {
    expect(effective('width')).toBe('max-content')
  })

  it('оверрайд лежит ПОСЛЕ HOME-FREEZE-END, а не внутри замороженного региона', () => {
    const freezeEnd = CSS.indexOf('/*! HOME-FREEZE-END */')
    expect(freezeEnd).toBeGreaterThan(0)
    expect(CSS.lastIndexOf('.v2c-banner {')).toBeGreaterThan(freezeEnd)
  })
})
