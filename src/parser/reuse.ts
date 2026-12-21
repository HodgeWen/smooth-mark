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
  /**
   * `nodes` 中至少部分节点对象与其他提示或活树共享，只能作为不可变快照读取；
   * 需要修改时必须先复制边界节点（写时复制）。
   */
  readonlyNodes?: boolean
}

/** 冷路径：深拷贝行内节点并统一设置闭合状态，用于 open 提示在终态闭合时复用。 */
export function cloneInlineWithClosed(nodes: readonly InlineNode[], closed: boolean): InlineNode[] {
  const copies: InlineNode[] = []
  for (const node of nodes) copies.push(cloneInlineNode(node, closed))
  return copies
}

function cloneInlineNode(node: InlineNode, closed: boolean): InlineNode {
  const copy = { ...node, closed } as InlineNode
  const children = (node as { children?: InlineNode[] }).children
  if (children !== undefined) {
    ;(copy as { children: InlineNode[] }).children = cloneInlineWithClosed(children, closed)
  }
  return copy
}
