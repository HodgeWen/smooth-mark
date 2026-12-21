import type { BlockNode, MarkdownNode, TextNode } from '../model'
import type { StreamStats } from './stats'
import { getNodeSource, setNodeSource } from '../parser/node-source'

export interface ReconcileState {
  nextId: number
  stats: StreamStats
  /** 本次操作中新建或版本变化的节点。 */
  changes: MarkdownNode[]
}

interface AdoptResult<N extends MarkdownNode> {
  node: N
  changed: boolean
}

const VALUE = ['value'] as const
const LINK = ['destination', 'title'] as const
const AUTOLINK = ['destination', 'value'] as const
const CODE_BLOCK = ['value', 'info', 'fenced'] as const
const TABLE = ['align'] as const
const TABLE_ROW = ['header'] as const
const TABLE_CELL = ['align'] as const
const CONTAINER = ['name', 'title', 'params'] as const
const LIST = ['ordered', 'start', 'tight'] as const
const LIST_ITEM = ['checked'] as const
const HEADING = ['level'] as const

/**
 * 用新解析出的节点树同步旧树。
 *
 * 已闭合节点直接保留原对象，继续返回原引用；活跃节点按位置复用并递增版本，
 * 新出现的节点从全局计数器取新 id。因此单次写入只改动活跃右脊柱及其祖先。
 *
 * `firstSharedChildren` 是续解析复用的共享前缀：`freshNodes[0]` 的前多少个子块
 * 与旧节点是同一对象，跳过该前缀比对；只作用于该节点的直接子节点层。
 */
export function adoptBlockNodes(
  oldNodes: BlockNode[],
  freshNodes: readonly BlockNode[],
  state: ReconcileState,
  forceStart: number,
  firstSharedChildren = 0,
): BlockNode[] {
  return adoptNodes(oldNodes, freshNodes, state, forceStart, 0, firstSharedChildren).nodes
}

interface AdoptListResult<N extends MarkdownNode> {
  nodes: N[]
  changed: boolean
}

function adoptNodes<N extends MarkdownNode>(
  oldNodes: N[],
  freshNodes: readonly N[],
  state: ReconcileState,
  forceStart: number,
  /** 开头与旧节点是同一对象的项数，整体越过并原地写回。 */
  sharedStart = 0,
  /** 第 0 项的子节点开头与旧子节点是同一对象的项数，透传给该项。 */
  firstSharedChildren = 0,
): AdoptListResult<N> {
  const freshLength = freshNodes.length
  if (sharedStart > 0) {
    // 同一对象的子块不可能再变化，整体越过冻结前缀；其余子块对账后在原数组上
    // 原地写回并截断，不复制前缀（该数组同时挂在续解析新节点的 bounds 上）。
    let changed = oldNodes.length !== freshLength
    const start = Math.min(sharedStart, oldNodes.length, freshLength)
    for (let index = start; index < freshLength; index++) {
      const adopted = adoptNode(
        oldNodes[index],
        freshNodes[index],
        state,
        index >= forceStart,
        index === 0 ? firstSharedChildren : 0,
      )
      oldNodes[index] = adopted.node
      if (adopted.changed) changed = true
    }
    oldNodes.length = freshLength
    return { nodes: oldNodes, changed }
  }
  let changed = oldNodes.length !== freshLength
  let nodes: N[] | null = null
  const limit = Math.min(oldNodes.length, freshLength)
  // 同类型且已闭合的子节点无法再变化，跳过整个左侧冻结前缀。
  let start = 0
  while (start < limit) {
    const old = oldNodes[start]!
    if (!old.closed || old.type !== freshNodes[start]!.type) break
    start++
  }
  for (let index = start; index < freshLength; index++) {
    const force = index >= forceStart
    const adopted = adoptNode(
      oldNodes[index],
      freshNodes[index],
      state,
      force,
      index === 0 ? firstSharedChildren : 0,
    )
    if (nodes !== null) {
      nodes.push(adopted.node)
      continue
    }
    if (adopted.changed || adopted.node !== oldNodes[index]) {
      nodes = oldNodes.slice(0, index) as N[]
      nodes.push(adopted.node)
      changed = true
    }
  }
  if (nodes !== null) return { nodes, changed }
  if (oldNodes.length === freshLength) return { nodes: oldNodes as N[], changed: false }
  return { nodes: oldNodes.slice(0, freshLength) as N[], changed: true }
}

function adoptNode<N extends MarkdownNode>(
  oldNode: N | undefined,
  freshNode: N,
  state: ReconcileState,
  force: boolean,
  /** 子节点开头与旧子节点是同一对象的项数；只作用于直接子节点层。 */
  sharedChildren = 0,
): AdoptResult<N> {
  if (oldNode === freshNode) return { node: oldNode, changed: false }
  if (oldNode === undefined || oldNode.type !== freshNode.type) {
    return { node: materialize(freshNode, state), changed: true }
  }
  if (oldNode.closed) return { node: oldNode, changed: false }
  if (freshNode.type === 'paragraph') {
    const source = getNodeSource(freshNode)
    if (source !== undefined) setNodeSource(oldNode, source)
  }

  let changed = copyFields(oldNode, freshNode)
  const freshChildren = getChildren(freshNode)
  if (freshChildren !== null) {
    const oldChildren = getChildren(oldNode) ?? []
    // 行内树由整块文本一次性产出，块被重算时必须整体同步；
    // 块容器则只沿最右子块继续，左侧闭合子树仍然冻结。
    const childForceStart = isInlineContainer(oldNode)
      ? 0
      : force
        ? Math.max(0, freshChildren.length - 1)
        : freshChildren.length
    const children = adoptNodes(oldChildren, freshChildren, state, childForceStart, sharedChildren)
    if (children.changed) {
      changed = true
      setChildren(oldNode, children.nodes)
    }
  }
  if (oldNode.closed !== freshNode.closed) {
    oldNode.closed = freshNode.closed
    changed = true
  }
  if (changed) {
    oldNode.version++
    state.stats.reparsedNodeCount++
    state.changes.push(oldNode)
  }
  return { node: oldNode, changed }
}

function materialize<N extends MarkdownNode>(node: N, state: ReconcileState): N {
  node.id = state.nextId++
  node.version = 0
  state.stats.createdNodeCount++
  state.stats.reparsedNodeCount++
  state.changes.push(node)
  const children = getChildren(node)
  if (children !== null) setChildren(node, adoptNodes([], children, state, 0).nodes)
  return node
}

function copyFields<N extends MarkdownNode>(oldNode: N, freshNode: N): boolean {
  if (oldNode.type === 'text' && freshNode.type === 'text') {
    const oldText = oldNode as TextNode
    const freshText = freshNode as TextNode
    if (oldText.value === freshText.value) return false
    oldText.value = freshText.value
    return true
  }
  const keys = fieldsFor(freshNode.type)
  if (keys === null) return false
  const oldRecord = oldNode as unknown as Record<string, unknown>
  const freshRecord = freshNode as unknown as Record<string, unknown>
  let changed = false
  for (const key of keys) {
    const value = freshRecord[key]
    if (oldRecord[key] !== value) {
      oldRecord[key] = value
      changed = true
    }
  }
  return changed
}

/** 各节点类型除 `children` 与元信息之外的字段；`null` 表示没有。 */
function fieldsFor(type: MarkdownNode['type']): readonly string[] | null {
  switch (type) {
    case 'text':
    case 'codeSpan':
    case 'htmlBlock':
    case 'htmlInline':
    case 'mathBlock':
    case 'mathInline':
      return VALUE
    case 'link':
    case 'image':
      return LINK
    case 'autolink':
      return AUTOLINK
    case 'heading':
      return HEADING
    case 'codeBlock':
      return CODE_BLOCK
    case 'table':
      return TABLE
    case 'tableRow':
      return TABLE_ROW
    case 'tableCell':
      return TABLE_CELL
    case 'container':
      return CONTAINER
    case 'list':
      return LIST
    case 'listItem':
      return LIST_ITEM
    default:
      return null
  }
}

function isInlineContainer(node: MarkdownNode): boolean {
  switch (node.type) {
    case 'paragraph':
    case 'heading':
    case 'emphasis':
    case 'strong':
    case 'strikethrough':
    case 'link':
    case 'image':
    case 'tableRow':
    case 'tableCell':
      return true
    default:
      return false
  }
}

function getChildren(node: MarkdownNode): MarkdownNode[] | null {
  const children = (node as { children?: MarkdownNode[] }).children
  return Array.isArray(children) ? children : null
}

function setChildren(node: MarkdownNode, children: readonly MarkdownNode[]): void {
  ;(node as { children: MarkdownNode[] }).children = children as MarkdownNode[]
}
