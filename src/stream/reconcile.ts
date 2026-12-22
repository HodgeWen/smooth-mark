import type {
  AutolinkNode,
  BlockNode,
  CodeBlockNode,
  CodeSpanNode,
  ContainerNode,
  HeadingNode,
  HtmlBlockNode,
  HtmlInlineNode,
  ImageNode,
  LinkNode,
  ListItemNode,
  ListNode,
  MarkdownNode,
  MathBlockNode,
  MathInlineNode,
  TableCellNode,
  TableNode,
  TableRowNode,
  TextNode,
} from '../model'
import type { StreamStats } from './stats'
import { getNodeSource, setNodeSource } from '../parser/node-source'

/** 跨写入复用的顶层块补丁追踪器：常见 1–2 个活跃块走整数槽位与复用缓冲，超长时退回持久 Set/Map。 */
export interface PatchTracker {
  /** 当前追踪的顶层块数量（0 表示不追踪）。 */
  count: number
  /** 槽位 0 / 1 的顶层块 id；-1 表示未使用。 */
  id0: number
  id1: number
  /** 内容（不含仅闭合）变化位掩码：bit 0 对应 id0，bit 1 对应 id1。 */
  contentMask: number
  /** 槽位 0 / 1 的直接子项变化缓冲（发 patch 时切片拷贝）。 */
  dirty0: number[]
  dirty1: number[]
  /** 活跃顶层块超过 2 个时启用的持久集合（原地 clear 复用）。 */
  ids: Set<number>
  contentIds: Set<number>
  dirtyChildren: Map<number, number[]>
  /** 槽位 2 收集直接子项变化时复用的临时缓冲。 */
  dirtyBuf: number[]
}

export function createPatchTracker(): PatchTracker {
  return {
    count: 0,
    id0: -1,
    id1: -1,
    contentMask: 0,
    dirty0: [],
    dirty1: [],
    ids: new Set(),
    contentIds: new Set(),
    dirtyChildren: new Map(),
    dirtyBuf: [],
  }
}

export function resetPatchTracker(tracker: PatchTracker): void {
  tracker.count = 0
  tracker.id0 = -1
  tracker.id1 = -1
  tracker.contentMask = 0
  if (tracker.dirty0.length > 0) tracker.dirty0.length = 0
  if (tracker.dirty1.length > 0) tracker.dirty1.length = 0
  if (tracker.ids.size > 0) tracker.ids.clear()
  if (tracker.contentIds.size > 0) tracker.contentIds.clear()
  if (tracker.dirtyChildren.size > 0) tracker.dirtyChildren.clear()
  if (tracker.dirtyBuf.length > 0) tracker.dirtyBuf.length = 0
}

export interface ReconcileState {
  nextId: number
  stats?: StreamStats
  /** 最近一次 `adoptNode` / `adoptNodes` 是否产生新建或字段/层级/闭合变化。 */
  lastChanged: boolean
  /** 本次对账中是否实际修改、新建或增删过节点（供修订号判断）。 */
  mutated?: boolean
  /** 跨写入复用的顶层块补丁追踪器；未开启 `trackPatches` 或无旧块时为 undefined。 */
  tracker?: PatchTracker
  /** 最近一次 `adoptNode` / `adoptNodes` 是否产生除闭合状态外的内容/结构变化。 */
  contentChanged?: boolean
}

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
  return adoptNodes(oldNodes, freshNodes, state, forceStart, 0, firstSharedChildren)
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
  /** 需要收集直接子项变化 id 时传入（仅顶层节点直接子节点层）。 */
  dirty?: number[],
): N[] {
  const freshLength = freshNodes.length
  if (sharedStart > 0) {
    // 同一对象的子块不可能再变化，整体越过冻结前缀；其余子块对账后在原数组上
    // 原地写回并截断，不复制前缀（该数组同时挂在续解析新节点的 bounds 上）。
    let changed = oldNodes.length !== freshLength
    let content = changed
    const start = Math.min(sharedStart, oldNodes.length, freshLength)
    for (let index = start; index < freshLength; index++) {
      const old = oldNodes[index]
      const fresh = freshNodes[index]!
      if (old === fresh) continue
      const adopted = adoptNode(
        old,
        fresh,
        state,
        index >= forceStart,
        index === 0 ? firstSharedChildren : 0,
      )
      oldNodes[index] = adopted
      if (state.lastChanged) {
        changed = true
        if (dirty !== undefined) pushDirtyChild(dirty, old, adopted)
      }
      if (state.contentChanged) content = true
    }
    if (oldNodes.length > freshLength && dirty !== undefined) {
      for (let index = freshLength; index < oldNodes.length; index++) {
        dirty.push(oldNodes[index]!.id)
      }
    }
    oldNodes.length = freshLength
    state.lastChanged = changed
    state.contentChanged = content
    if (changed) state.mutated = true
    return oldNodes
  }
  let changed = oldNodes.length !== freshLength
  let content = changed
  let nodes: N[] | null = null
  const limit = Math.min(oldNodes.length, freshLength)
  // 同一对象或同类型已闭合的子节点无法再变化，跳过整个左侧冻结前缀。
  let start = 0
  while (start < limit) {
    const old = oldNodes[start]!
    if (old === freshNodes[start] || (old.closed && old.type === freshNodes[start]!.type)) {
      start++
      continue
    }
    break
  }
  for (let index = start; index < freshLength; index++) {
    const force = index >= forceStart
    const old = oldNodes[index]
    const adopted = adoptNode(
      old,
      freshNodes[index]!,
      state,
      force,
      index === 0 ? firstSharedChildren : 0,
    )
    if (state.lastChanged) {
      changed = true
      if (dirty !== undefined) pushDirtyChild(dirty, old, adopted)
    }
    if (state.contentChanged) content = true
    if (nodes !== null) {
      nodes.push(adopted)
      continue
    }
    if (state.lastChanged || adopted !== old) {
      nodes = oldNodes.slice(0, index) as N[]
      nodes.push(adopted)
      changed = true
    }
  }
  if (oldNodes.length > freshLength && dirty !== undefined) {
    for (let index = freshLength; index < oldNodes.length; index++) {
      dirty.push(oldNodes[index]!.id)
    }
  }
  if (nodes !== null) {
    state.lastChanged = changed
    state.contentChanged = content
    if (changed) state.mutated = true
    return nodes
  }
  if (oldNodes.length === freshLength) {
    state.lastChanged = false
    state.contentChanged = false
    return oldNodes as N[]
  }
  state.lastChanged = true
  state.contentChanged = true
  state.mutated = true
  return oldNodes.slice(0, freshLength) as N[]
}

function pushDirtyChild(
  dirty: number[],
  old: MarkdownNode | undefined,
  adopted: MarkdownNode,
): void {
  if (old !== undefined && old.id !== adopted.id) dirty.push(old.id)
  dirty.push(adopted.id)
}

export function adoptNode<N extends MarkdownNode>(
  oldNode: N | undefined,
  freshNode: N,
  state: ReconcileState,
  force: boolean,
  /** 子节点开头与旧子节点是同一对象的项数；只作用于直接子节点层。 */
  sharedChildren = 0,
): N {
  if (oldNode === freshNode) {
    state.lastChanged = false
    state.contentChanged = false
    return oldNode
  }
  if (oldNode === undefined || oldNode.type !== freshNode.type) {
    const created = materialize(freshNode, state)
    state.lastChanged = true
    state.contentChanged = true
    state.mutated = true
    return created
  }
  if (oldNode.closed) {
    state.lastChanged = false
    state.contentChanged = false
    return oldNode
  }
  if (
    freshNode.type === 'paragraph' ||
    freshNode.type === 'heading' ||
    freshNode.type === 'tableCell'
  ) {
    const source = getNodeSource(freshNode)
    if (source !== undefined) setNodeSource(oldNode, source)
  }

  const tracker = state.tracker
  let slot = -1
  if (tracker !== undefined) {
    if (oldNode.id === tracker.id0) slot = 0
    else if (oldNode.id === tracker.id1) slot = 1
    else if (tracker.count > 2 && tracker.ids.has(oldNode.id)) slot = 2
  }
  let changed = copyFields(oldNode, freshNode)
  let content = changed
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
    let dirty: number[] | undefined
    if (slot === 0) dirty = tracker!.dirty0
    else if (slot === 1) dirty = tracker!.dirty1
    else if (slot === 2) {
      dirty = tracker!.dirtyBuf
      dirty.length = 0
    }
    const children = adoptNodes(
      oldChildren,
      freshChildren,
      state,
      childForceStart,
      sharedChildren,
      0,
      dirty,
    )
    if (state.lastChanged) {
      changed = true
      setChildren(oldNode, children)
    }
    if (state.contentChanged) content = true
    if (slot === 2 && dirty!.length > 0) {
      tracker!.dirtyChildren.set(oldNode.id, dirty!.slice())
      dirty!.length = 0
    }
  }
  if (oldNode.closed !== freshNode.closed) {
    oldNode.closed = freshNode.closed
    changed = true
  }
  if (changed) {
    oldNode.version++
    if (state.stats !== undefined) state.stats.reparsedNodeCount++
    state.mutated = true
  }
  if (slot !== -1 && content) {
    if (slot === 0) tracker!.contentMask |= 1
    else if (slot === 1) tracker!.contentMask |= 2
    else tracker!.contentIds.add(oldNode.id)
  }
  state.lastChanged = changed
  state.contentChanged = content
  return oldNode
}

function materialize<N extends MarkdownNode>(node: N, state: ReconcileState): N {
  node.id = state.nextId++
  node.version = 0
  if (state.stats !== undefined) {
    state.stats.createdNodeCount++
    state.stats.reparsedNodeCount++
  }
  const children = getChildren(node)
  if (children !== null) setChildren(node, adoptNodes([], children, state, 0))
  state.contentChanged = true
  state.mutated = true
  return node
}

function copyFields<N extends MarkdownNode>(oldNode: N, freshNode: N): boolean {
  switch (oldNode.type) {
    case 'text':
    case 'codeSpan':
    case 'htmlBlock':
    case 'htmlInline':
    case 'mathBlock':
    case 'mathInline': {
      const oldValue = oldNode as
        | TextNode
        | CodeSpanNode
        | HtmlBlockNode
        | HtmlInlineNode
        | MathBlockNode
        | MathInlineNode
      const freshValue = freshNode as typeof oldValue
      if (oldValue.value === freshValue.value) return false
      oldValue.value = freshValue.value
      return true
    }
    case 'link':
    case 'image': {
      const oldLink = oldNode as LinkNode | ImageNode
      const freshLink = freshNode as LinkNode | ImageNode
      let changed = false
      if (oldLink.destination !== freshLink.destination) {
        oldLink.destination = freshLink.destination
        changed = true
      }
      if (oldLink.title !== freshLink.title) {
        oldLink.title = freshLink.title
        changed = true
      }
      return changed
    }
    case 'autolink': {
      const oldAutolink = oldNode as AutolinkNode
      const freshAutolink = freshNode as AutolinkNode
      let changed = false
      if (oldAutolink.destination !== freshAutolink.destination) {
        oldAutolink.destination = freshAutolink.destination
        changed = true
      }
      if (oldAutolink.value !== freshAutolink.value) {
        oldAutolink.value = freshAutolink.value
        changed = true
      }
      return changed
    }
    case 'heading': {
      const oldHeading = oldNode as HeadingNode
      const freshHeading = freshNode as HeadingNode
      if (oldHeading.level === freshHeading.level) return false
      oldHeading.level = freshHeading.level
      return true
    }
    case 'codeBlock': {
      const oldCode = oldNode as CodeBlockNode
      const freshCode = freshNode as CodeBlockNode
      let changed = false
      if (oldCode.value !== freshCode.value) {
        oldCode.value = freshCode.value
        changed = true
      }
      if (oldCode.info !== freshCode.info) {
        oldCode.info = freshCode.info
        changed = true
      }
      if (oldCode.fenced !== freshCode.fenced) {
        oldCode.fenced = freshCode.fenced
        changed = true
      }
      return changed
    }
    case 'table': {
      const oldTable = oldNode as TableNode
      const freshTable = freshNode as TableNode
      const oldAlign = oldTable.align
      const freshAlign = freshTable.align
      let changed = oldAlign.length !== freshAlign.length
      if (!changed) {
        for (let index = 0; index < oldAlign.length; index++) {
          if (oldAlign[index] !== freshAlign[index]) {
            changed = true
            break
          }
        }
      }
      if (!changed) return false
      oldTable.align = freshAlign
      return true
    }
    case 'tableRow': {
      const oldRow = oldNode as TableRowNode
      const freshRow = freshNode as TableRowNode
      if (oldRow.header === freshRow.header) return false
      oldRow.header = freshRow.header
      return true
    }
    case 'tableCell': {
      const oldCell = oldNode as TableCellNode
      const freshCell = freshNode as TableCellNode
      if (oldCell.align === freshCell.align) return false
      oldCell.align = freshCell.align
      return true
    }
    case 'container': {
      const oldContainer = oldNode as ContainerNode
      const freshContainer = freshNode as ContainerNode
      let changed = false
      if (oldContainer.name !== freshContainer.name) {
        oldContainer.name = freshContainer.name
        changed = true
      }
      if (oldContainer.title !== freshContainer.title) {
        oldContainer.title = freshContainer.title
        changed = true
      }
      if (!sameParams(oldContainer.params, freshContainer.params)) {
        oldContainer.params = freshContainer.params
        changed = true
      }
      return changed
    }
    case 'list': {
      const oldList = oldNode as ListNode
      const freshList = freshNode as ListNode
      let changed = false
      if (oldList.ordered !== freshList.ordered) {
        oldList.ordered = freshList.ordered
        changed = true
      }
      if (oldList.start !== freshList.start) {
        oldList.start = freshList.start
        changed = true
      }
      if (oldList.tight !== freshList.tight) {
        oldList.tight = freshList.tight
        changed = true
      }
      return changed
    }
    case 'listItem': {
      const oldItem = oldNode as ListItemNode
      const freshItem = freshNode as ListItemNode
      if (oldItem.checked === freshItem.checked) return false
      oldItem.checked = freshItem.checked
      return true
    }
    default:
      return false
  }
}

function hasOwn(record: Record<string, string>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

/** 按 key/value 比较容器参数，避免每次解析新建对象造成的伪变更。 */
function sameParams(
  oldParams: Record<string, string>,
  freshParams: Record<string, string>,
): boolean {
  let oldCount = 0
  for (const key in oldParams) {
    if (!hasOwn(oldParams, key)) continue
    oldCount++
    if (!hasOwn(freshParams, key) || oldParams[key] !== freshParams[key]) return false
  }
  let freshCount = 0
  for (const key in freshParams) {
    if (!hasOwn(freshParams, key)) continue
    freshCount++
    if (!hasOwn(oldParams, key) || oldParams[key] !== freshParams[key]) return false
  }
  return oldCount === freshCount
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
