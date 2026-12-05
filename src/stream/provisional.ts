import type { BlockNode, MarkdownNode } from '../model'

/**
 * 末行尚未结束时，把可能被后续分片改写的右脊柱节点保持为未闭合。
 *
 * 未完成行可能从块起始标记退化为普通段落，与前一兄弟块合并；因此每一层
 * 容器都保留最后两个子块的右脊柱为活跃，行内树则整体保持未闭合。
 */
export function openProvisionalTail(nodes: readonly BlockNode[]): void {
  for (const node of lastTwo(nodes)) openBlock(node)
}

/**
 * 末尾活跃列表仍可能被后续同级标记或缩进内容扩展，流式期间保持可更新。
 *
 * 只处理最右容器链上的列表与其最后一项，已冻结或不在右脊柱上的列表不受影响。
 */
export function openActiveLists(nodes: readonly BlockNode[]): void {
  if (nodes.length === 0) return
  openListsOnSpine(nodes[nodes.length - 1])
}

function openListsOnSpine(node: BlockNode): void {
  switch (node.type) {
    case 'list': {
      node.closed = false
      const item = node.children[node.children.length - 1]
      if (!item) return
      item.closed = false
      const child = item.children[item.children.length - 1]
      if (child) openListsOnSpine(child)
      return
    }
    case 'blockquote':
    case 'container':
    case 'listItem': {
      // 已闭合的引用/容器不能再被后续分片扩展，其内部列表保持冻结。
      if (node.closed) return
      const last = node.children[node.children.length - 1]
      if (last) openListsOnSpine(last)
    }
  }
}

function lastTwo<T>(items: readonly T[]): T[] {
  return items.length <= 2 ? [...items] : [items[items.length - 2], items[items.length - 1]]
}

function openBlock(node: BlockNode): void {
  node.closed = false
  switch (node.type) {
    case 'paragraph':
    case 'heading':
      openInline(node.children)
      return
    case 'blockquote':
    case 'container':
    case 'listItem':
      for (const child of lastTwo(node.children)) openBlock(child)
      return
    case 'list':
      for (const item of lastTwo(node.children)) {
        item.closed = false
        for (const child of lastTwo(item.children)) openBlock(child)
      }
      return
  }
}

function openInline(nodes: readonly MarkdownNode[]): void {
  for (const node of nodes) {
    node.closed = false
    const children = (node as { children?: MarkdownNode[] }).children
    if (Array.isArray(children)) openInline(children)
  }
}
