import type { BlockNode, DecodeEntity, InlineUnclosedPolicy } from '../model'
import { parseBlocks } from '../parser'
import type { BlockParseResult, LinkDefinition, ParserExtension } from '../parser'
import { adoptBlockNodes, type ReconcileState } from './reconcile'
import { openActiveLists, openProvisionalTail } from './provisional'
import type { StreamStats } from './stats'

export interface StreamOptions {
  decodeEntity?: DecodeEntity
  extensions?: readonly ParserExtension[]
  inlineUnclosed?: InlineUnclosedPolicy
}

/** 增量流式解析状态机：维护输入缓冲、顶层块边界与活跃尾块。 */
export interface MarkdownStream {
  readonly nodes: readonly BlockNode[]
  readonly stats: StreamStats
  write(chunk: string): void
  end(): void
  reset(): void
  update(fullText: string): void
}

/**
 * 创建流式调度器。
 *
 * `write` 只从最后一个顶层块起点开始重解析，之前的闭合块永久保留；
 * 新解析结果与旧树逐层对齐，闭合节点保持原引用，只有活跃右脊柱会更新。
 */
export function createStream(options: StreamOptions = {}): MarkdownStream {
  const stats: StreamStats = { reparsedNodeCount: 0, createdNodeCount: 0 }
  let source = ''
  /** 与 `source` 中 `activeStart` 之后的部分保持一致，避免每次写入切片整个输入。 */
  let tail = ''
  let nodes: BlockNode[] = []
  /** `nodes` 中已冻结的顶层块数量。 */
  let frozenCount = 0
  /** 与 `nodes` 平行的顶层块起始偏移。 */
  let nodeStarts: number[] = []
  /** 活跃尾块在 `source` 中的起点。 */
  let activeStart = 0
  /** 位于活跃尾块之前的链接引用定义。 */
  let prefixDefinitions: readonly LinkDefinition[] = []
  /** 与 `prefixDefinitions` 平行，记录各定义归属已完成顶层块数。 */
  let prefixDefinitionOwners: number[] = []
  let nextId = 0

  function parseTail(final: boolean, reopenClosed: boolean): void {
    const base = frozenCount
    const tailStart = activeStart
    const result = parseBlocks(tail, {
      closed: final,
      decodeEntity: options.decodeEntity,
      definitions: prefixDefinitions,
      extensions: options.extensions,
      inlineUnclosed: options.inlineUnclosed,
    })
    const definitions = result.definitions
    const definitionOwners = absoluteDefinitionOwners(result, base, prefixDefinitionOwners)

    if (result.nodes.length === 0) {
      // 活跃内容可能整体转化为链接定义等无节点文本，必须移除旧活跃节点。
      nodes = nodes.slice(0, frozenCount)
      nodeStarts = nodeStarts.slice(0, frozenCount)
      if (!final) return
      prefixDefinitions = definitions
      prefixDefinitionOwners = definitionOwners
      frozenCount = nodes.length
      activeStart = source.length
      tail = ''
      return
    }

    const tailStarts: number[] = []
    for (const start of result.starts) tailStarts.push(tailStart + start)

    // 末行未结束时，最后两个顶层块都可能因该行改写而合并或重解释。
    const unsettled = !final && source.length > 0 && !source.endsWith('\n')
    const activeCount = final
      ? result.nodes.length
      : unsettled
        ? Math.min(2, result.nodes.length)
        : 1
    const freezeCount = result.nodes.length - activeCount
    const previous = nodes.slice(frozenCount)
    const state: ReconcileState = { nextId, stats, reopenClosed }
    const frozenNodes = adoptBlockNodes(
      previous.slice(0, freezeCount),
      result.nodes.slice(0, freezeCount),
      state,
      0,
    )
    const activeFresh = result.nodes.slice(freezeCount)
    if (!final) {
      if (unsettled) openProvisionalTail(activeFresh)
      openActiveLists(activeFresh)
    }
    // 活跃尾块中的闭合节点可能只是末行未定时的暂定状态，需再同步一次。
    const activeNodes = adoptBlockNodes(previous.slice(freezeCount), activeFresh, state, 0)
    nextId = state.nextId
    nodes = nodes.slice(0, frozenCount).concat(frozenNodes, activeNodes)
    nodeStarts = nodeStarts.slice(0, frozenCount).concat(tailStarts)
    frozenCount += frozenNodes.length

    if (final) {
      frozenCount = nodes.length
      activeStart = source.length
      tail = ''
      prefixDefinitions = definitions
      prefixDefinitionOwners = definitionOwners
      return
    }

    const prefixCount = countDefinitionsBefore(definitionOwners, frozenCount)
    prefixDefinitions = definitions.slice(0, prefixCount)
    prefixDefinitionOwners = definitionOwners.slice(0, prefixCount)
    activeStart = tailStart + result.starts[freezeCount]
    tail = tail.slice(result.starts[freezeCount])
  }

  function resetState(): void {
    source = ''
    tail = ''
    nodes = []
    frozenCount = 0
    nodeStarts = []
    activeStart = 0
    prefixDefinitions = []
    prefixDefinitionOwners = []
    nextId = 0
    stats.reparsedNodeCount = 0
    stats.createdNodeCount = 0
  }

  return {
    get nodes() {
      return nodes
    },
    stats,
    write(chunk) {
      if (chunk.length === 0) return
      source += chunk
      tail += chunk
      parseTail(false, false)
    },
    end() {
      parseTail(true, false)
    },
    reset() {
      resetState()
    },
    update(fullText) {
      if (fullText === source) {
        // 已完整解析过的相同文本无需任何变更。
        if (activeStart === source.length && frozenCount === nodes.length) return
        parseTail(true, true)
        return
      }

      // 公共前缀完全落在已闭合块内时直接快进；分叉点所在块及其之后全部重算。
      let reuse = reusableNodeCount(commonPrefixLength(source, fullText))
      // 无空行分隔时，后一块的首行可能仍并入前一块，需回退一个节点重算。
      if (reuse > 0 && !hasBlankLineBefore(source, nodeStarts[reuse])) reuse--

      frozenCount = reuse
      activeStart = reuse === 0 ? 0 : nodeStarts[reuse]
      // 分叉点之前的定义保留；起点归零时整段重扫，旧定义全部丢弃。
      const prefixCount = reuse === 0 ? 0 : countDefinitionsBefore(prefixDefinitionOwners, reuse)
      prefixDefinitions = prefixDefinitions.slice(0, prefixCount)
      prefixDefinitionOwners = prefixDefinitionOwners.slice(0, prefixCount)

      source = fullText
      tail = source.slice(activeStart)
      parseTail(true, true)
    },
  }

  /** 公共前缀之后第一个被改写的顶层块数量。 */
  function reusableNodeCount(prefixLength: number): number {
    let count = 0
    while (
      count < frozenCount &&
      count + 1 < nodeStarts.length &&
      nodeStarts[count + 1] <= prefixLength
    ) {
      count++
    }
    return count
  }
}

/** 两个字符串从头开始相同的最长长度。 */
function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length)
  let index = 0
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index++
  return index
}

/** 指定行起点之前的一行是否为空行，即该边界不会被后续块并入。 */
function hasBlankLineBefore(source: string, lineStart: number): boolean {
  let end = lineStart
  const last = source.charCodeAt(end - 1)
  if (last === 10 || last === 13) end--
  if (end > 0 && source.charCodeAt(end - 1) === 13) end--
  let start = end
  while (start > 0) {
    const code = source.charCodeAt(start - 1)
    if (code === 10 || code === 13) break
    start--
  }
  for (let index = start; index < end; index++) {
    const code = source.charCodeAt(index)
    if (code !== 32 && code !== 9) return false
  }
  return true
}

/** 计算本次解析登记的定义在全部顶层块中的绝对归属序号。 */
function absoluteDefinitionOwners(
  result: BlockParseResult,
  base: number,
  previousOwners: readonly number[],
): number[] {
  const owners = previousOwners.slice()
  for (let index = owners.length; index < result.definitions.length; index++) {
    owners.push(base + result.definitionOwners[index])
  }
  return owners
}

/** 归属序号单调不减，截取分叉点之前的定义前缀。 */
function countDefinitionsBefore(owners: readonly number[], limit: number): number {
  let count = 0
  while (count < owners.length && owners[count] <= limit) count++
  return count
}
