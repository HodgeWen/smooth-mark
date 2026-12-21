import type { InlineNode } from '../model'

/**
 * 行内解析可复用的稳定前缀检查点。
 *
 * `sourceLength` 之前的源码已完全解析且不存在跨越该位置的未闭合构造，
 * `nodeCount` 是同一位置对应的输出节点数。
 */
export interface InlineReuseCheckpoint {
  sourceLength: number
  nodeCount: number
}

/** 上一次叶子行内解析的结果与稳定前缀，供追加式流式解析续接。 */
export interface InlineReuseHint {
  source: string
  closed: boolean
  /** 解析时已登记的链接引用定义数量，避免不同定义上下文误用。 */
  definitions: number
  /** 解析结束时不存在未闭合构造、未消费定界符或末尾扩展节点，允许惰性直接追加。 */
  inertAppendSafe: boolean
  nodes: InlineNode[]
  checkpoints: InlineReuseCheckpoint[]
}

/** 深拷贝行内节点，复用时避免与旧树共享可变对象。 */
export function cloneInlineNodes(nodes: readonly InlineNode[], closed?: boolean): InlineNode[] {
  const copies: InlineNode[] = []
  for (const node of nodes) copies.push(cloneInlineNode(node, closed))
  return copies
}

function cloneInlineNode(node: InlineNode, closed?: boolean): InlineNode {
  const copy = { ...node } as InlineNode
  if (closed !== undefined) copy.closed = closed
  const children = (node as { children?: InlineNode[] }).children
  if (children !== undefined) {
    ;(copy as { children: InlineNode[] }).children = cloneInlineNodes(children, closed)
  }
  return copy
}
