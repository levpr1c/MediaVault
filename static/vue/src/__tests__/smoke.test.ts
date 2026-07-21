import { describe, it, expect } from 'vitest'
import Lightbox from '../components/Lightbox.vue'

describe('Lightbox smoke', () => {
  it('exports a Vue component', () => {
    expect(Lightbox).toBeDefined()
    expect(typeof Lightbox).toBe('object')
  })
})
