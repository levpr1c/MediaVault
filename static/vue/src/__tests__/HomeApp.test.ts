import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { MotionPlugin } from 'motion-v'
import i18n from '../i18n'
import HomeApp from '../portal/HomeApp.vue'
import { store } from '../portal/store'
import type { AuthStatusResponse } from '../portal/store'

/* ═══════════════════════════════════════════════════════════
 * C5: HomeApp tests — portal home page.
 * (a) visibleSections filters by perms (admin/moderator/user).
 * (b) locked state for section without perms.
 * (c) click tile → quick-access panel with visible routes.
 * (d) route pills carry href.
 * (e) click tile again → deselects, shows all-apps panel.
 * (f) visibleGroups in all-apps panel excludes locked sections.
 * (m) PHONE (≤599.98px): the card itself carries its destinations as real
 *     links, gated by the same `visibleRoutes()`, with no description and no
 *     count chip. The DOM tests below fail the moment the links leave the
 *     card; `phone card CSS` reads the real stylesheet for the 44px floor and
 *     the wrapping grid, so deleting the rule fails too.
 * ═══════════════════════════════════════════════════════════ */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

interface MockResponse {
  ok: boolean
  json: () => Promise<unknown>
}

function okJson(data: unknown): MockResponse {
  return { ok: true, json: async () => data }
}

const allPerms: Record<string, boolean> = {
  view: true,
  comics: true,
  search: true,
  settings: true,
  tag: true,
  'comics-edit': true,
  download: true,
  admin: true,
}

const adminAuth: AuthStatusResponse = {
  authenticated: true,
  password_set: true,
  username: 'admin',
  role: 'admin',
  permissions: allPerms,
}

const moderatorAuth: AuthStatusResponse = {
  authenticated: true,
  password_set: true,
  username: 'mod',
  role: 'moderator',
  permissions: {
    view: true,
    comics: true,
    search: true,
    settings: true,
    tag: true,
    'comics-edit': true,
    download: true,
    admin: false,
  },
}

const userAuth: AuthStatusResponse = {
  authenticated: true,
  password_set: true,
  username: 'bob',
  role: 'user',
  permissions: {
    view: true,
    comics: false,
    search: false,
    settings: true,
    tag: false,
    'comics-edit': false,
    download: false,
    admin: false,
  },
}

beforeEach(() => {
  store.role = 'user'
  store.permissions = {}
  store.mediaDirEmpty = false
  i18n.global.locale.value = 'en'
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function mountHome(auth: AuthStatusResponse = adminAuth): ReturnType<typeof mount> {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okJson(auth)))
  return mount(HomeApp, {
    global: {
      plugins: [MotionPlugin, i18n],
    },
  })
}

/** Phone branch: `useMediaQuery` reads `window.matchMedia`, so the viewport is
 *  faked the way every other suite in this repo fakes it — never by width. */
function stubViewport(isPhone: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) => ({
      matches: isPhone && query.includes('599.98'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  )
}

async function mountPhoneHome(auth: AuthStatusResponse = adminAuth): Promise<ReturnType<typeof mount>> {
  stubViewport(true)
  const wrapper = mountHome(auth)
  await flushPromises()
  await nextTick()
  return wrapper
}

describe('HomeApp', () => {
  it('(a1) renders all 4 section tiles for admin', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    const tiles = wrapper.findAll('.v2c-tile')
    expect(tiles).toHaveLength(4)
  })

  it('(a2) admin sees no locked tiles (all perms granted)', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    const locked = wrapper.findAll('.v2c-tile--locked')
    expect(locked).toHaveLength(0)
  })

  it('(a3) moderator: admin section locked, others visible', async () => {
    const wrapper = mountHome(moderatorAuth)
    await flushPromises()

    const tiles = wrapper.findAll('.v2c-tile')
    expect(tiles).toHaveLength(4)

    // mediavault visible
    expect(tiles[0].classes()).not.toContain('v2c-tile--locked')
    // content visible
    expect(tiles[1].classes()).not.toContain('v2c-tile--locked')
    // admin LOCKED (no admin perm)
    expect(tiles[2].classes()).toContain('v2c-tile--locked')
    // settings visible (no perm required)
    expect(tiles[3].classes()).not.toContain('v2c-tile--locked')
  })

  it('(a4) user with view perm: mediavault + settings visible, content + admin locked', async () => {
    const wrapper = mountHome(userAuth)
    await flushPromises()

    const tiles = wrapper.findAll('.v2c-tile')
    expect(tiles).toHaveLength(4)

    // mediavault: gallery route has perm='view' → visible
    expect(tiles[0].classes()).not.toContain('v2c-tile--locked')
    // content: all routes need tag/comics-edit → locked
    expect(tiles[1].classes()).toContain('v2c-tile--locked')
    // admin: needs admin → locked
    expect(tiles[2].classes()).toContain('v2c-tile--locked')
    // settings: no perm → visible
    expect(tiles[3].classes()).not.toContain('v2c-tile--locked')
  })

  it('(b1) locked tile shows lock icon and "No access" text', async () => {
    const wrapper = mountHome(moderatorAuth)
    await flushPromises()

    const locked = wrapper.findAll('.v2c-tile--locked')
    expect(locked).toHaveLength(1)
    expect(locked[0].find('.v2c-lock').exists()).toBe(true)
    expect(locked[0].find('.v2c-lock').text()).toContain('No access')
  })

  it('(b2) locked tile count chip shows 0 available routes', async () => {
    const wrapper = mountHome(moderatorAuth)
    await flushPromises()

    // admin section (index 2) is locked
    const adminTile = wrapper.findAll('.v2c-tile')[2]
    expect(adminTile.classes()).toContain('v2c-tile--locked')
    expect(adminTile.find('.v2c-chip').text()).toContain('0 available')
  })

  it('(c1) clicking tile opens quick-access panel for that section', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    // Default: all-apps panel shown (headless — no "All apps" heading)
    expect(wrapper.find('.v2c-groups').exists()).toBe(true)
    expect(wrapper.find('.v2c-panel-head').exists()).toBe(false)

    // Click mediavault tile (index 0)
    await wrapper.findAll('.v2c-tile')[0].trigger('click')
    await nextTick()

    // Quick-access panel should appear
    const panelHead = wrapper.find('.v2c-panel-head')
    expect(panelHead.exists()).toBe(true)
    expect(panelHead.text()).toContain('Quick access')
    expect(panelHead.text()).toContain('MediaVault')
  })

  it('(c2) quick-access panel shows correct routes for selected section', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    // Click content section (index 1)
    await wrapper.findAll('.v2c-tile')[1].trigger('click')
    await nextTick()

    const pills = wrapper.findAll('.v2c-pill')
    const labels = pills.map(p => p.find('.v2c-pill-label').text())
    expect(labels).toContain('Tags')
    expect(labels).toContain('Tag categories')
    expect(labels).toContain('Comics editor')
    expect(labels).toContain('Tag fetch')
  })

  it('(c3) clicking locked admin section shows management panel with visible sibling routes', async () => {
    const wrapper = mountHome(moderatorAuth)
    await flushPromises()

    await wrapper.findAll('.v2c-tile')[2].trigger('click')
    await nextTick()

    const panelHead = wrapper.find('.v2c-panel-head')
    expect(panelHead.exists()).toBe(true)
    expect(panelHead.text()).toContain('Quick access')
    expect(panelHead.text()).toContain('Admin & Settings')
    const pills = wrapper.findAll('.v2c-pill')
    expect(pills).toHaveLength(1)
    expect(pills[0].attributes('href')).toBe('/settings')
  })

  it('(d1) route pills carry href attribute', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    // Click mediavault tile
    await wrapper.findAll('.v2c-tile')[0].trigger('click')
    await nextTick()

    const pills = wrapper.findAll('.v2c-pill')
    const hrefs = pills.map(p => p.attributes('href'))
    expect(hrefs).toContain('/mediavault/gallery')
    expect(hrefs).toContain('/mediavault/comics')
    expect(hrefs).toContain('/mediavault/search')
  })

  it('(d2) settings tile opens management panel with admin + settings routes', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    await wrapper.findAll('.v2c-tile')[3].trigger('click')
    await nextTick()

    const pills = wrapper.findAll('.v2c-pill')
    expect(pills).toHaveLength(2)
    const hrefs = pills.map(p => p.attributes('href'))
    expect(hrefs).toContain('/settings')
    expect(hrefs).toContain('/admin')
  })

  it('(e1) clicking same tile again deselects and shows all-apps panel', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    // Select mediavault
    await wrapper.findAll('.v2c-tile')[0].trigger('click')
    await nextTick()
    expect(wrapper.findAll('.v2c-pill').length).toBeGreaterThan(0)

    // Deselect
    await wrapper.findAll('.v2c-tile')[0].trigger('click')
    await nextTick()

    // All-apps panel shown (headless)
    expect(wrapper.find('.v2c-groups').exists()).toBe(true)
    expect(wrapper.find('.v2c-panel-head').exists()).toBe(false)
  })

  it('(e2) clicking different tile switches quick-access to new section', async () => {
    const wrapper = mountHome(adminAuth)
    await flushPromises()

    // Select mediavault
    await wrapper.findAll('.v2c-tile')[0].trigger('click')
    await nextTick()
    expect(wrapper.find('.v2c-panel-head').text()).toContain('MediaVault')

    // Switch to admin
    await wrapper.findAll('.v2c-tile')[2].trigger('click')
    await nextTick()
    expect(wrapper.find('.v2c-panel-head').text()).toContain('Admin')
  })

  it('(f1) all-apps panel excludes locked sections, merges admin+settings', async () => {
    const wrapper = mountHome(moderatorAuth)
    await flushPromises()

    const groups = wrapper.findAll('.v2c-group')
    expect(groups).toHaveLength(3)
    const groupLabels = groups.map(g => g.find('.v2c-group-label').text())
    expect(groupLabels).toContain('MediaVault')
    expect(groupLabels).toContain('Content Management')
    expect(groupLabels).toContain('Admin & Settings')
    expect(groupLabels).not.toContain('Admin')
  })

  it('(f2) user with view+settings: mediavault + management in all-apps', async () => {
    const wrapper = mountHome(userAuth)
    await flushPromises()

    const groups = wrapper.findAll('.v2c-group')
    expect(groups).toHaveLength(2)
    const labels = groups.map(g => g.find('.v2c-group-label').text())
    expect(labels).toContain('MediaVault')
    expect(labels).toContain('Admin & Settings')
    expect(labels).not.toContain('Content Management')
    expect(labels).not.toContain('Admin')
  })

  it('(g) brand bar renders "MediaVault" wordmark', async () => {
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.v2c-wordmark').text()).toContain('MediaVault')
  })

  it('(h) renders portal badge', async () => {
    const wrapper = mountHome()
    await flushPromises()

    expect(wrapper.find('.v2c-portal-badge').text()).toContain('MediaVault')
  })
})

/* ═══════════════════════════════════════════════════════════════
 * (m) PHONE — the card exposes its destinations, not a count.
 *
 * Measured cause (2026-11-28): on a 390px viewport all four cards rendered
 * `desc` + «4 доступно» and nothing tappable; the only links lived in the
 * panel below. The card now renders `<a href>` per destination.
 * ═══════════════════════════════════════════════════════════════ */

describe('HomeApp on a phone', () => {
  it('(m1) renders the four section cards as non-button containers', async () => {
    const wrapper = await mountPhoneHome(adminAuth)

    const cards = wrapper.findAll('.v2c-tile--phone')
    expect(cards).toHaveLength(4)
    for (const card of cards) {
      expect(card.element.tagName).toBe('DIV')
      // A link inside a <button> never activates — the whole point of the split.
      expect(card.findAll('button')).toHaveLength(0)
    }
    expect(wrapper.findAll('button a')).toHaveLength(0)
  })

  it('(m2) MediaVault card carries all four destinations as real links', async () => {
    const wrapper = await mountPhoneHome(adminAuth)

    const links = wrapper.findAll('.v2c-tile--phone')[0].findAll('a.v2c-route')
    expect(links.map((l) => l.attributes('href'))).toEqual([
      '/mediavault/gallery',
      '/mediavault/comics',
      '/mediavault/search',
      '/mediavault/new',
    ])
    expect(links.map((l) => l.find('.v2c-route-label').text())).toEqual([
      'Gallery',
      'Comics',
      'Search',
      "What's new",
    ])
  })

  it('(m3) Content Management card carries its four destinations', async () => {
    const wrapper = await mountPhoneHome(adminAuth)

    const links = wrapper.findAll('.v2c-tile--phone')[1].findAll('a.v2c-route')
    expect(links.map((l) => l.attributes('href'))).toEqual([
      '/content-mgmt/tags',
      '/content-mgmt/tag-categories',
      '/content-mgmt/comics',
      '/content-mgmt/tagfetch',
    ])
  })

  it('(m4) description and "N available" chip are gone on the phone', async () => {
    const wrapper = await mountPhoneHome(adminAuth)

    expect(wrapper.findAll('.v2c-tile--phone .v2c-desc')).toHaveLength(0)
    expect(wrapper.findAll('.v2c-tile--phone .v2c-chip')).toHaveLength(0)
  })

  it('(m5) a route the user cannot open is not rendered as a link', async () => {
    const wrapper = await mountPhoneHome(userAuth)

    const cards = wrapper.findAll('.v2c-tile--phone')
    // view-only: gallery survives, comics/search/new do not.
    expect(cards[0].findAll('a.v2c-route').map((l) => l.attributes('href'))).toEqual([
      '/mediavault/gallery',
    ])
    // content needs tag / comics-edit → the card stays locked, no links at all.
    expect(cards[1].findAll('a.v2c-route')).toHaveLength(0)
    expect(cards[1].find('.v2c-routes').exists()).toBe(false)
    expect(cards[1].find('.v2c-lock').text()).toContain('No access')
    // admin needs the admin perm.
    expect(cards[2].findAll('a.v2c-route')).toHaveLength(0)
    // settings needs none.
    expect(cards[3].findAll('a.v2c-route').map((l) => l.attributes('href'))).toEqual(['/settings'])

    const rendered = wrapper.findAll('a').map((l) => l.attributes('href'))
    expect(rendered).not.toContain('/mediavault/comics')
    expect(rendered).not.toContain('/mediavault/search')
    expect(rendered).not.toContain('/content-mgmt/tags')
    expect(rendered).not.toContain('/admin')
  })

  it('(m6) moderator keeps every link except the admin panel', async () => {
    const wrapper = await mountPhoneHome(moderatorAuth)

    const rendered = wrapper.findAll('a.v2c-route').map((l) => l.attributes('href'))
    expect(rendered).toContain('/mediavault/gallery')
    expect(rendered).toContain('/content-mgmt/tagfetch')
    expect(rendered).toContain('/settings')
    expect(rendered).not.toContain('/admin')
  })

  it('(m7) desktop keeps the old card: button, description, chip, no links', async () => {
    stubViewport(false)
    const wrapper = mountHome(adminAuth)
    await flushPromises()
    await nextTick()

    expect(wrapper.findAll('.v2c-tile--phone')).toHaveLength(0)
    const tiles = wrapper.findAll('.v2c-tile')
    expect(tiles).toHaveLength(4)
    expect(tiles[0].element.tagName).toBe('BUTTON')
    expect(tiles[0].find('.v2c-desc').exists()).toBe(true)
    expect(tiles[0].find('.v2c-chip').text()).toContain('4 available')
    expect(tiles[0].findAll('a')).toHaveLength(0)
  })
})

/* ═══════════════════════════════════════════════════════════════
 * (m-CSS) The stylesheet half. happy-dom has no layout engine, so these read
 * the real file: a 44px touch floor and a wrapping grid cannot be proven by
 * rendering here, only by the declarations that produce them.
 * ═══════════════════════════════════════════════════════════════ */

describe('phone card CSS', () => {
  const CSS = readFileSync(join('src', 'portal', 'style.css'), 'utf8')

  function block(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = CSS.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
    expect(m, `style.css must define ${selector}`).toBeTruthy()
    return m![1]!
  }

  it('(m8) every destination link is at least 44px tall', () => {
    expect(block('.v2c-route')).toMatch(/min-height:\s*44px/)
  })

  it('(m9) the grid wraps instead of scrolling sideways', () => {
    const routes = block('.v2c-routes')
    expect(routes).toMatch(/grid-template-columns:\s*repeat\(auto-fit/)
    expect(routes).not.toMatch(/overflow-x/)
  })

  it('(m10) the desktop quick-access panel is hidden on phones only', () => {
    expect(CSS).toMatch(/@media \(max-width: 599\.98px\)\s*\{\s*\.v2c-panel\s*\{\s*display:\s*none/)
  })
})

