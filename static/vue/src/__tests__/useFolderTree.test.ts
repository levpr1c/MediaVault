import { describe, it, expect } from 'vitest'
import { useFolderTree, type FolderTreeNode } from '../content-mgmt/composables/useFolderTree'

/* ═══════════════════════════════════════════════════════════════
 * useFolderTree — чекбокс-дерево папок: построение, рекурсивный
 * toggle, indeterminate-состояния, select-all, setChecked по пути.
 * Фикстура: 2 корня, 4 листа.
 * ═══════════════════════════════════════════════════════════════ */

function leaf(name: string, relPath: string): FolderTreeNode {
  return { name, rel_path: relPath, checked: false, indeterminate: false }
}

/** media/{gallery, comics/{a,b}} + downloads → 4 листа. */
function fixture(): FolderTreeNode[] {
  return [
    {
      name: 'media',
      rel_path: 'media',
      checked: false,
      indeterminate: false,
      children: [
        leaf('gallery', 'media/gallery'),
        {
          name: 'comics',
          rel_path: 'media/comics',
          checked: false,
          indeterminate: false,
          children: [
            leaf('series-a', 'media/comics/series-a'),
            leaf('series-b', 'media/comics/series-b'),
          ],
        },
      ],
    },
    leaf('downloads', 'downloads'),
  ]
}

function findNode(roots: FolderTreeNode[], relPath: string): FolderTreeNode {
  const stack = [...roots]
  while (stack.length) {
    const node = stack.pop()!
    if (node.rel_path === relPath) return node
    if (node.children) stack.push(...node.children)
  }
  throw new Error(`node ${relPath} not found`)
}

describe('useFolderTree — построение и счётчики', () => {
  it('setRoots принимает дерево; счётчики до выбора: 4 листа, 0 отмечено', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    expect(tree.roots.value).toHaveLength(2)
    expect(tree.totalPaths.value).toBe(4)
    expect(tree.totalChecked.value).toBe(0)
    expect(tree.checkedPaths.value).toEqual([])
    expect(tree.allChecked.value).toBe(false)
    expect(tree.someChecked.value).toBe(false)
  })

  it('пустое дерево: totalPaths=0, allChecked=false, someChecked=false', () => {
    const tree = useFolderTree()

    expect(tree.totalPaths.value).toBe(0)
    expect(tree.allChecked.value).toBe(false)
    expect(tree.someChecked.value).toBe(false)
  })
})

describe('useFolderTree — выбор узлов', () => {
  it('toggleNode листа: путь попадает в checkedPaths, родитель → indeterminate', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    tree.toggleNode(findNode(tree.roots.value, 'media/gallery'))

    expect(tree.checkedPaths.value).toEqual(['media/gallery'])
    const media = findNode(tree.roots.value, 'media')
    expect(media.indeterminate).toBe(true)
    expect(media.checked).toBe(false)
    expect(tree.someChecked.value).toBe(true)
    expect(tree.allChecked.value).toBe(false)
  })

  it('toggleNode корня каскадом отмечает всё поддерево; второй toggle снимает', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())
    const comics = findNode(tree.roots.value, 'media/comics')

    tree.toggleNode(comics)
    expect(tree.checkedPaths.value.sort()).toEqual(['media/comics/series-a', 'media/comics/series-b'])
    expect(comics.checked).toBe(true)
    expect(comics.indeterminate).toBe(false)

    // media теперь indeterminate (gallery не отмечен).
    expect(findNode(tree.roots.value, 'media').indeterminate).toBe(true)

    tree.toggleNode(comics)
    expect(tree.checkedPaths.value).toEqual([])
    expect(comics.indeterminate).toBe(false)
  })

  it('toggleNode на полностью отмеченном дереве даёт allChecked=true', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    tree.toggleNode(findNode(tree.roots.value, 'media'))
    tree.toggleNode(findNode(tree.roots.value, 'downloads'))

    expect(tree.allChecked.value).toBe(true)
    expect(tree.checkedPaths.value.sort()).toEqual([
      'downloads',
      'media/comics/series-a',
      'media/comics/series-b',
      'media/gallery',
    ])
  })

  it('toggleAll: пусто → все; все → пусто', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    tree.toggleAll()
    expect(tree.allChecked.value).toBe(true)
    expect(tree.totalChecked.value).toBe(4)

    tree.toggleAll()
    expect(tree.totalChecked.value).toBe(0)
    expect(tree.someChecked.value).toBe(false)
  })

  it('setChecked по пути включает только поддерево пути', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    tree.setChecked('media/comics', true)

    expect(tree.checkedPaths.value.sort()).toEqual(['media/comics/series-a', 'media/comics/series-b'])
    expect(findNode(tree.roots.value, 'media').indeterminate).toBe(true)
    expect(findNode(tree.roots.value, 'downloads').checked).toBe(false)
  })

  it('setChecked по несуществующему пути — no-op без исключений', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    expect(() => tree.setChecked('no/such/path', true)).not.toThrow()
    expect(tree.checkedPaths.value).toEqual([])
  })

  it('дерево из одного листа: toggle сразу даёт allChecked', () => {
    const tree = useFolderTree()
    tree.setRoots([leaf('only', 'only')])

    tree.toggleNode(tree.roots.value[0])

    expect(tree.allChecked.value).toBe(true)
    expect(tree.checkedPaths.value).toEqual(['only'])
  })

  it('indeterminate не считается отмеченным путём (checkedPaths собирает только листья)', () => {
    const tree = useFolderTree()
    tree.setRoots(fixture())

    tree.setChecked('media/comics', true)

    // Родитель media indeterminate, но в списке только реальные листья.
    expect(tree.checkedPaths.value).not.toContain('media')
    expect(tree.checkedPaths.value.every((p) => !p.includes('media/comics') || p.split('/').length === 3)).toBe(true)
  })
})
