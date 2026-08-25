/**
 * Shared types for the tag manager tab components (FilesTab /
 * ComicsTaggerTab) and their shell (TagManagerView).
 */

/** One tag category with resolved color + member tags. */
export interface CategoryVm {
  name: string
  color: string
  members: string[]
}
