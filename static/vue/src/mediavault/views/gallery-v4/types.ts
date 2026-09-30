import type { GallerySort } from '../../stores/useGallery'
import type { Density } from '../../components/gallery/density'

/** v4-local folder filter ids — single-select, mirrors the legacy tree. */
export type Gv4FolderId = 'all' | 'gallery' | 'comics' | 'downloads'

/** One sidebar tag facet: the tag and how many LOADED items carry it. */
export interface Gv4TagFacet {
  tag: string
  count: number
}

/** A tag chip split into its Danbooru `category:tag` halves. */
export interface Gv4Tag {
  tag: string
  cat: string
}

/** Everything Gv4Toolbar renders — all four are owner-held, not store state. */
export interface Gv4Controls {
  density: Density
  sort: GallerySort
  folder: Gv4FolderId
  perPage: number
}
