import type { BlockNode, DecodeEntity } from '../model'
import { parseBlocks } from '../parser'
import type { BlockParseResult, LinkDefinition } from '../parser'
import { adoptBlockNodes, type ReconcileState } from './reconcile'
import { openActiveLists, openProvisionalTail } from './provisional'
import type { StreamStats } from './stats'

export interface StreamOptions {
  decodeEntity?: DecodeEntity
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
  let nodes: BlockNode[] = []
  /** `nodes` 中已冻结的顶层块数量。 */
  let frozenCount = 0
  /** 与 `nodes` 平行的顶层块起始偏移。 */
  let nodeStarts: number[] = []
  /** 活跃尾块在 `source` 中的起点。 */
  let activeStart = 0
  /** 位于活跃尾块之前的链接引用定义。 */
  let prefixDefinitions: readonly LinkDefinition[] = []
  let nextId = 0

  function parseTail(final: boolean, reopenClosed: boolean): void {
    const tailStart = activeStart
    const result = parseBlocks(source.slice(tailStart), {
      closed: final,
      decodeEntity: options.decodeEntity,
      definitions: prefixDefinitions,
    })

    if (result.nodes.length === 0) {
      // 活跃内容可能整体转化为链接定义等无节点文本，必须移除旧活跃节点。
      nodes = nodes.slice(0, frozenCount)
      nodeStarts = nodeStarts.slice(0, frozenCount)
      if (!final) return
      prefixDefinitions = result.definitions
      frozenCount = nodes.length
      activeStart = source.length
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
      prefixDefinitions = result.definitions
      return
    }

    activeStart = tailStart + result.starts[freezeCount]
    prefixDefinitions = extendPrefixDefinitions(prefixDefinitions, result, freezeCount)
  }

  function resetState(): void {
    source = ''
    nodes = []
    frozenCount = 0
    nodeStarts = []
    activeStart = 0
    prefixDefinitions = []
    nextId = 0
    stats.reparsedNodeCount = 0
    stats.createdNodeCount = 0
  }

  /** 纯追加 update 的重算起点：末行未结束时需覆盖最后两个顶层块。 */
  function updateBoundary(): number {
    if (nodes.length === 0) return -1
    if (nodes.length === 1 || source.endsWith('\n')) return nodes.length - 1
    return nodes.length - 2
  }

  return {
    get nodes() {
      return nodes
    },
    stats,
    write(chunk) {
      if (chunk.length === 0) return
      source += chunk
      parseTail(false, false)
    },
    end() {
      parseTail(true, false)
    },
    reset() {
      resetState()
    },
    update(fullText) {
      // 纯追加或文本未变时从末尾稳定边界重算，复用其之前的闭合节点。
      if (fullText.startsWith(source)) {
        const boundary = updateBoundary()
        const target = boundary < 0 ? 0 : Math.min(frozenCount, boundary)
        frozenCount = target
        activeStart = target < nodeStarts.length ? nodeStarts[target] : 0
      } else {
        resetState()
      }
      source = fullText
      parseTail(true, true)
    },
  }
}

/** 把本次新登记且已落在活跃尾块之前的定义并入前缀。 */
function extendPrefixDefinitions(
  prefix: readonly LinkDefinition[],
  result: BlockParseResult,
  frozenBlocks: number,
): LinkDefinition[] {
  const definitions = prefix.slice()
  for (let index = prefix.length; index < result.definitions.length; index++) {
    if (result.definitionOwners[index] <= frozenBlocks) {
      definitions.push(result.definitions[index])
    }
  }
  return definitions
}
