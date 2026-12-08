import type { MarkdownNode } from '../model'

/**
 * 叶子块的规范化行内源码。
 *
 * 流式引擎据此把无换行分片直接续接到活跃段落，避免整块重扫描；
 * 使用 WeakMap 不侵入公开节点结构。
 */
const sources = new WeakMap<MarkdownNode, string>()

export function setNodeSource(node: MarkdownNode, source: string): void {
  sources.set(node, source)
}

export function getNodeSource(node: MarkdownNode): string | undefined {
  return sources.get(node)
}
