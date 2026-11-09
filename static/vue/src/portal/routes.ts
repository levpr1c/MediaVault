/**
 * Home page route definitions — ported from vision2f shared/routes.ts.
 * i18n keys use `portal.*` namespace (C1 committed).
 * Permission gating via portal store hasPerm().
 */
import type { Component } from 'vue'
import {
  PhImages,
  PhBookOpen,
  PhMagnifyingGlass,
  PhCompass,
  PhSparkle,
  PhTag,
  PhTagSimple,
  PhSquaresFour,
  PhShieldCheck,
  PhGear,
} from '@phosphor-icons/vue'
import { hasPerm, type Perm } from './store'

export type AppKey = 'mediavault' | 'content' | 'admin' | 'settings'

export interface AppRoute {
  id: string
  labelKey: string
  href: string
  icon: Component
  /** Single perm or list — all required. undefined = always visible. */
  perm?: Perm | Perm[]
}

export interface Section {
  id: string
  appKey: AppKey
  nameKey: string
  descKey: string
  icon: Component
  routes: AppRoute[]
}

export const SECTIONS: readonly Section[] = [
  {
    id: 'mediavault',
    appKey: 'mediavault',
    nameKey: 'portal.sections.mediavault',
    descKey: 'portal.subtitle.mediavault',
    icon: PhImages,
    routes: [
      { id: 'gallery', labelKey: 'portal.items.gallery', href: '/mediavault/gallery', icon: PhImages, perm: 'view' },
      { id: 'comics', labelKey: 'portal.items.comics', href: '/mediavault/comics', icon: PhBookOpen, perm: 'comics' },
      { id: 'search', labelKey: 'portal.items.search', href: '/mediavault/search', icon: PhMagnifyingGlass, perm: 'search' },
      /* `/mediavault/new` — поиск v2 по САЙТАМ, вторая поверхность рядом с
         `/search` (локальная библиотека). Право то же, что у серверной оболочки
         (`src/app/routes/pages.py`: `/mediavault/new` под `search`), иконка и
         порядок скопированы с навигации самого SPA (`MediaVaultApp.vue:70`:
         Галерея | Комиксы | Поиск | Новое, `PhCompass`). Пропуск этой строки —
         единственное расхождение портала с тем, что приложение реально
         отдаёт сегодня. */
      { id: 'new', labelKey: 'portal.items.new', href: '/mediavault/new', icon: PhCompass, perm: 'search' },
    ],
  },
  {
    id: 'content',
    appKey: 'content',
    nameKey: 'portal.sections.content',
    descKey: 'portal.subtitle.content',
    icon: PhTag,
    routes: [
      { id: 'tags', labelKey: 'portal.items.tags', href: '/content-mgmt/tags', icon: PhTagSimple, perm: 'tag' },
      { id: 'tag-categories', labelKey: 'portal.items.tagCategories', href: '/content-mgmt/tag-categories', icon: PhSquaresFour, perm: 'tag' },
      { id: 'comics-edit', labelKey: 'portal.items.comicsEdit', href: '/content-mgmt/comics', icon: PhBookOpen, perm: 'comics-edit' },
      { id: 'tagfetch', labelKey: 'portal.items.tagfetch', href: '/content-mgmt/tagfetch', icon: PhSparkle, perm: 'tag' },
    ],
  },
  {
    id: 'admin',
    appKey: 'admin',
    nameKey: 'portal.sections.admin',
    descKey: 'portal.subtitle.admin',
    icon: PhShieldCheck,
    routes: [
      { id: 'admin-panel', labelKey: 'portal.items.admin', href: '/admin', icon: PhShieldCheck, perm: 'admin' },
    ],
  },
  {
    id: 'settings',
    appKey: 'settings',
    nameKey: 'portal.sections.settings',
    descKey: 'portal.subtitle.settings',
    icon: PhGear,
    routes: [
      { id: 'settings', labelKey: 'portal.items.settings', href: '/settings', icon: PhGear },
    ],
  },
]

export function routeVisible(r: AppRoute): boolean {
  if (!r.perm) return true
  const perms = Array.isArray(r.perm) ? r.perm : [r.perm]
  return perms.every((p) => hasPerm(p))
}

export function visibleRoutes(section: Section): AppRoute[] {
  return section.routes.filter(routeVisible)
}

export function sectionVisible(section: Section): boolean {
  return visibleRoutes(section).length > 0
}
