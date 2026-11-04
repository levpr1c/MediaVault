/**
 * galleryV2 i18n — TOMBSTONE, not a catalogue.
 *
 * This file used to pin 37 `mv.galleryV2.*` keys by name, because that generation
 * of the gallery was on disk and the keys were the contract between it and the
 * locales. The generation is gone (`static/vue/AGENTS.md`: `views/gallery-v2/` was
 * discarded) and its last consumer was this suite, so the 37 keys were removed from
 * BOTH locale files in the same pass. Pinning a namespace nothing renders is how a
 * dead group survives two refactors: the pin keeps it "used".
 *
 * What is left is the only assertion that still has a subject: the namespace must
 * not come back. A new key under `mv.galleryV2` would be dead on arrival — the live
 * gallery reads `mv.gallery.*` and the settings card-style group reads
 * `settings.galleryCardStyle.*` — so it fails here instead of shipping as an orphan.
 */
import { describe, it, expect } from 'vitest'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'

type Tree = Record<string, unknown>

/** Dotted leaf paths, stopping at anything that is not a plain object. */
function leaves(tree: Tree, prefix = '', out: string[] = []): string[] {
  for (const [name, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${name}` : name
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      leaves(value as Tree, path, out)
    } else {
      out.push(path)
    }
  }
  return out
}

describe('mv.galleryV2 — deleted with its generation', () => {
  it('has no mv.galleryV2 leaf in en.json', () => {
    const dead = leaves(en as Tree).filter((key) => key.startsWith('mv.galleryV2.'))
    expect(dead, 'mv.galleryV2 keys are dead: the gallery-v2 generation was discarded').toEqual([])
  })

  it('has no mv.galleryV2 leaf in ru.json', () => {
    const dead = leaves(ru as Tree).filter((key) => key.startsWith('mv.galleryV2.'))
    expect(dead, 'mv.galleryV2 keys are dead: the gallery-v2 generation was discarded').toEqual([])
  })
})
