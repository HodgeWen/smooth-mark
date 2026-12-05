import type { BlockNode, MarkdownNode } from '../model'
import type { StreamStats } from './stats'

export interface ReconcileState {
  nextId: number
  stats: StreamStats
  /** update 重算尾部时允许改写旧闭合节点；write / end 必须保持闭合冻结。 */
  reopenClosed: boolean
}

interface AdoptResult<N extends MarkdownNode> {
  node: N
  changed: boolean
}

const META_KEYS = new Set(['id', 'version', 'closed', 'children'])

/**
 * 用新解析出的节点树同步旧树。
 *
 * 已闭合节点直接保留原对象，继续返回原引用；活跃节点按位置复用并递增版本，
 * 新出现的节点从全局计数器取新 id。因此单次写入只改动活跃右脊柱及其祖先。
 */
export function adoptBlockNodes(
  oldNodes: readonly BlockNode[],
  freshNodes: readonly BlockNode[],
  state: ReconcileState,
  forceStart: number,
): BlockNode[] {
  return adoptNodes(oldNodes, freshNodes, state, forceStart).nodes
}

interface AdoptListResult<N extends MarkdownNode> {
  nodes: N[]
  changed: boolean
}

function adoptNodes<N extends MarkdownNode>(
  oldNodes: readonly N[],
  freshNodes: readonly N[],
  state: ReconcileState,
  forceStart: number,
): AdoptListResult<N> {
  const nodes: N[] = []
  let changed = oldNodes.length !== freshNodes.length
  for (let index = 0; index < freshNodes.length; index++) {
    const force = index >= forceStart
    const adopted = adoptNode(oldNodes[index], freshNodes[index], state, force)
    nodes.push(adopted.node)
    if (adopted.changed) changed = true
  }
  return { nodes, changed }
}

function adoptNode<N extends MarkdownNode>(
  oldNode: N | undefined,
  freshNode: N,
  state: ReconcileState,
  force: boolean,
): AdoptResult<N> {
  if (oldNode === undefined || oldNode.type !== freshNode.type) {
    return { node: materialize(freshNode, state), changed: true }
  }
  if (oldNode.closed && !state.reopenClosed) return { node: oldNode, changed: false }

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
    const children = adoptNodes(oldChildren, freshChildren, state, childForceStart)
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
  }
  return { node: oldNode, changed }
}

function materialize<N extends MarkdownNode>(node: N, state: ReconcileState): N {
  node.id = state.nextId++
  node.version = 0
  state.stats.createdNodeCount++
  state.stats.reparsedNodeCount++
  const children = getChildren(node)
  if (children !== null) setChildren(node, adoptNodes([], children, state, 0).nodes)
  return node
}

function copyFields<N extends MarkdownNode>(oldNode: N, freshNode: N): boolean {
  let changed = false
  const oldRecord = oldNode as unknown as Record<string, unknown>
  const freshRecord = freshNode as unknown as Record<string, unknown>
  for (const key of Object.keys(freshRecord)) {
    if (META_KEYS.has(key)) continue
    const value = freshRecord[key]
    if (oldRecord[key] !== value) {
      oldRecord[key] = value
      changed = true
    }
  }
  return changed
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
