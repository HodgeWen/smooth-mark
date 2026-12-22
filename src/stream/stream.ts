import type {
  BlockNode,
  CodeBlockNode,
  DecodeEntity,
  HeadingNode,
  HtmlBlockNode,
  InlineNode,
  InlineUnclosedPolicy,
  MarkdownNode,
  MathBlockNode,
  ParagraphNode,
  ParserExtension,
  StreamPatch,
  TableCellNode,
  TextNode,
} from '../model'
import { createContext, getBlockBounds, parseBlocks, parseInline } from '../parser'
import type {
  BlockParseResult,
  InlineReuseHint,
  InternalParserExtension,
  LinkDefinition,
} from '../parser'
import { consumeIndent, isSpaceOrTab, leadingIndent, lineContentEnd } from '../parser/line'
import type { FenceOpening } from '../parser/marker'
import { isFenceClosing, matchFenceOpening } from '../parser/marker'
import {
  adoptBlockNodes,
  adoptNode,
  createPatchTracker,
  resetPatchTracker,
  type ReconcileState,
} from './reconcile'
import { openActiveLists, openProvisionalTail } from './provisional'
import { getNodeSource, setNodeSource } from '../parser/node-source'
import type { StreamStats } from './stats'

export interface StreamOptions {
  decodeEntity?: DecodeEntity
  extensions?: readonly ParserExtension[]
  inlineUnclosed?: InlineUnclosedPolicy
  /** 是否记录结构化增量指令；默认开启，关闭时不分配也不收集 patch 对象。 */
  trackPatches?: boolean
  /** 可选内部统计收集器；仅用于内部白盒测试与基准，生产路径默认不开启。 */
  stats?: StreamStats
}

/** 增量流式解析状态机：维护输入缓冲、顶层块边界与活跃尾块。 */
export interface MarkdownStream {
  readonly nodes: readonly BlockNode[]
  /** 本次 write / end 产生的结构化增量指令；`trackPatches=false` 时恒为空。 */
  readonly patches: readonly StreamPatch[]
  /** 修订号：节点内容或版本变化、顶层块增删替换、reset 时递增。 */
  readonly revision: number
  write(chunk: string): void
  end(): void
  reset(): void
}

/**
 * 「当前行可能是未完成的链接引用定义」状态机（与原 `lastLineCouldBeLinkDefinition`
 * 全量重判逐字符等价）：行首（可带空白、`>`、`- `/`* `/`+ `/`数字.`/`数字)` 前缀）
 * 出现 `[` 且其后出现 `]:` 才算可能。悬置状态（列表标记、数字序列等断在行尾）等
 * 下一片继续推进；`LD_NO` / `LD_YES` 是终态，出现后不再变化。
 */
const LD_NO = 0
const LD_SCAN = 1
const LD_LIST = 2
const LD_ORDER = 3
const LD_DIGITS = 4
const LD_LABEL = 5
const LD_YES = 6

/** 惰性标点白名单：与字母数字一起可安全直接追加的 ASCII 标点。 */
const INERT_PUNCT = `!"#%',-./:;=?^`

/**
 * 尾词风险位（对应原 `hasAutolinkRisk` 的各项）：惰性追加可能补出行内构造的
 * 信号。实体候选与末尾反斜杠与行内扩展无关，始终单独检查。
 */
/** 尾词含 `@`：可能补出邮箱裸链接。 */
const TAIL_AT = 1
/** 尾词含 `www.`：可能补出裸链接。 */
const TAIL_WWW = 2
/** 尾词以 `http` 开头。 */
const TAIL_HTTP = 4
/** 尾词含 `://`：惰性追加可能把任意位置的 `scheme://` 补成裸链接。 */
const TAIL_SCHEME = 8
/** 尾词是 `www.` 或 `https` 的非空真前缀。 */
const TAIL_PREFIX = 16
/** 尾字符是裸链接尾部悬挂标点。 */
const TAIL_HANGING = 32

/**
 * 最后一个文本节点的尾部状态：惰性追加时增量维护，不读 `value`。
 */
interface TextTail {
  node: TextNode
  /** `TAIL_*` 风险位集合。 */
  flags: number
  entity: boolean
  backslash: boolean
  /** 尾词长度与尾 9 个小写字符，供真前缀与 `www.` 跨片判定。 */
  wordLen: number
  wordTail: string
}

/** 构建惰性字符查找表；返回 ASCII 与非 ASCII 惰性直接追加快路径是否可用。 */
function buildInertTable(
  extensions: readonly InternalParserExtension[] | undefined,
  table: boolean[],
): { asciiAllowed: boolean; nonAsciiAllowed: boolean } {
  for (let code = 48; code <= 57; code++) table[code] = true
  for (let code = 65; code <= 90; code++) table[code] = true
  for (let code = 97; code <= 122; code++) table[code] = true
  table[32] = true
  table[9] = true
  for (let index = 0; index < INERT_PUNCT.length; index++) {
    table[INERT_PUNCT.charCodeAt(index)] = true
  }
  let asciiAllowed = true
  let nonAsciiAllowed = true
  if (extensions !== undefined) {
    for (const extension of extensions) {
      const inline = extension.inline
      if (inline === undefined) continue
      // 既没声明 fastAppendSafe 又没有 triggers 的扩展无法判定不会命中惰性分片。
      if (inline.fastAppendSafe !== true && inline.triggers === undefined) {
        asciiAllowed = false
        nonAsciiAllowed = false
        continue
      }
      for (const chars of [inline.triggers, inline.reuseOpeners]) {
        if (chars === undefined) continue
        for (const char of chars) {
          const code = char.charCodeAt(0)
          if (code < 128) table[code] = false
          else nonAsciiAllowed = false
        }
      }
    }
  }
  return { asciiAllowed, nonAsciiAllowed }
}

/** 实体候选尾段字符：`&` 之后允许的 `#`、字母与数字。 */
function isEntityChar(code: number): boolean {
  return (
    code === 35 ||
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  )
}

/**
 * 创建流式调度器。
 *
 * `write` 只从最后一个顶层块起点开始重解析，之前的闭合块永久保留；
 * 新解析结果与旧树逐层对齐，闭合节点保持原引用，只有活跃右脊柱会更新。
 */
/** 活跃尾段唯一顶层块的续解析记录。 */
interface ActiveBounds {
  /** 已对账的旧块节点。 */
  node: BlockNode
  /** 各子块首行相对块真实起点的偏移，与 `node.children` 平行；续解析往返中原地更新。 */
  childStarts: number[]
  /** 重新派发容器所需的开启行原文（表格两行、容器一行，含换行）；列表与引用块为空串。 */
  opening: string
}

/** 续解析提示：子块起点全程保持相对块真实起点的坐标，由 `shift` 换算续解析源码坐标。 */
interface ResumeHint {
  node: BlockNode
  /** 第一个需要重新解析的子块下标。 */
  from: number
  /** 窗口首行相对块起点的偏移。 */
  offset: number
  opening: string
  /** 续解析源码坐标到真实偏移的平移量：真实 = 源码坐标 − opening.length + offset。 */
  shift: number
  /** 旧节点 bounds 持有的子块起点数组，解析器在其上原地截断并追加窗口起点。 */
  childStarts: number[]
}

export function createStream(options: StreamOptions = {}): MarkdownStream {
  const stats = options.stats
  const trackPatches = options.trackPatches ?? true
  const emptyPatches: readonly StreamPatch[] = []
  const internalExtensions = options.extensions as readonly InternalParserExtension[] | undefined
  const hasInlineExtensions =
    internalExtensions?.some((extension) => extension.inline !== undefined) ?? false
  /** 未闭合行内语法按缓冲区末尾补全的策略；开启时行内/惰性追加快路径全部停用。 */
  const optimisticUnclosed = options.inlineUnclosed === 'optimistic'
  /** 惰性分片字符查找表：ASCII 惰性字符为 true，减去各行内扩展声明的触发字符。 */
  const inertTable: boolean[] = Array.from({ length: 128 }, () => false)
  const inertFlags = buildInertTable(internalExtensions, inertTable)
  const inertAppendAllowed = inertFlags.asciiAllowed
  const nonAsciiInertAllowed = inertFlags.nonAsciiAllowed
  /**
   * 活跃尾段 `[activeStart, totalLength)` 的分段存储：按写入顺序的扁平字符串，
   * `partStarts[i]` 是 `parts[i]` 在完整输入中的起始偏移。只追加与裁剪，不拼接。
   */
  let parts: string[] = []
  let partStarts: number[] = []
  let nodes: BlockNode[] = []
  /** `nodes` 中已冻结的顶层块数量。 */
  let frozenCount = 0
  /** 已写入内容的绝对长度。 */
  let totalLength = 0
  /** 当前行（最后一个换行之后）的文本；围栏快路径等仍需要原文的路径在使用。 */
  let line = ''
  /** 已输入内容是否以换行结尾。 */
  let atLineStart = false
  /** 当前行至今是否只有空格与制表符。 */
  let lineBlank = true
  /**
   * 当前行尾部的增量事实，由 `advanceLineState` 逐字符维护：
   * 尾部连续空格/制表符原文、最后一个非空白字符、行尾字符，
   * 以及表格单元格计数与「可能是未完成链接引用定义」状态机。
   */
  let lineTrail = ''
  let lineLastNonWS = -1
  let lineTailCode = -1
  /** 行尾悬着的 `\r` 之前的行尾空白、空白性与最后一个非空白字符快照，供剥 `\r` 后的换行判定使用。 */
  let crTrail = ''
  let crBlank = true
  let crLastNonWS = -1
  /** 上一行的换行类别（见 `breakKind`）：行内快路径只能在类别为 1 时续接。 */
  let prevBreak: 1 | 2 = 2
  /**
   * 当前行表格单元格的已提交计数，以及悬挂的尾字符（行尾待定的 `|` 不计数）。
   * `cellHangEscaped` 记录悬挂字符自身是否被前一个反斜杠转义。
   */
  let cellCount = 1
  let cellHang = -1
  let cellHangEscaped = false
  /** 当前行「可能是未完成的链接引用定义」状态机的状态与 `]` 跟随标记。 */
  let linkDefState = LD_SCAN
  let linkDefAfterBracket = false
  /** 行序号：已完成的行数；`advanceLineState` 每遇一个换行加一。 */
  let lineOrdinal = 0
  /** 右脊柱末端未闭合叶子（段落/标题）的行中续接记录；换行或叶子替换后失效。 */
  let continuableNode: ParagraphNode | HeadingNode | null = null
  let continuableLine = -1
  /** 活跃尾块在完整输入中的起点。 */
  let activeStart = 0
  /**
   * 活跃尾段唯一顶层块的续解析记录；尾段含多个顶层块、块无 bounds
   * 或开启行文本取不出时为 null。
   */
  let activeBounds: ActiveBounds | null = null
  /** 当前活跃顶层块内是否登记过链接引用定义；续解析不重扫前缀子块，须据此禁用提示。 */
  let activeBlockHasDefinition = false
  /** 位于活跃尾块之前的链接引用定义。 */
  let prefixDefinitions: readonly LinkDefinition[] = []
  /** 与 `prefixDefinitions` 平行，记录各定义归属已完成顶层块数。 */
  let prefixDefinitionOwners: number[] = []
  let nextId = 0
  /** 本次 write / end 产生的增量指令。 */
  let patches: StreamPatch[] = []
  /** 跨 parseTail 复用的顶层快照平行数组与补丁追踪器，避免高频临时对象与 Set/Map 分配。 */
  const snapshotIds: number[] = []
  const snapshotClosed: boolean[] = []
  const patchTracker = createPatchTracker()
  /** 跨写入复用的对账状态对象。 */
  const reconcileState: ReconcileState = { nextId: 0, stats, lastChanged: false }

  function prepareReconcileState(id: number, tracker: typeof patchTracker | undefined): void {
    reconcileState.nextId = id
    reconcileState.lastChanged = false
    reconcileState.contentChanged = false
    reconcileState.mutated = false
    reconcileState.tracker = tracker
  }
  /** 本次 write / end 是否发生可见/版本变化（与是否记录 patch 无关）。 */
  let mutated = false
  /** 顶层数组原地更新，渲染缓存以修订号判断失效。 */
  let revision = 0
  /** 上一轮解析中各叶子节点的行内稳定前缀。 */
  let lastInlineReuse: readonly InlineReuseHint[] = []
  /** 跨写入复用的解析上下文，避免每次重解析都重建扩展查找表与定义容器。 */
  const context = createContext(
    options.decodeEntity,
    options.extensions,
    options.inlineUnclosed,
    true,
  )
  /** 活跃右脊柱末端叶子（段落、标题、顶层表格单元格）及其规范化源码，用于跳过整块重解析。 */
  let activeInline: {
    node: ParagraphNode | HeadingNode | TableCellNode
    /** 祖先块路径（不含叶子本身）；表格单元格为 `[table, tableRow]`。 */
    path: MarkdownNode[]
    source: string
    hint: InlineReuseHint
    /** 该叶子的提示在 `lastInlineReuse` 中的槽位，多列单元格回写时不能错位。 */
    hintIndex: number
  } | null = null
  /** 最后一个文本节点的尾部状态；解析或行内重解析后置空，惰性追加时增量更新。 */
  let textTail: TextTail | null = null
  /** 右脊柱末端的数学/HTML 块值是否与当前行的行内内容同步；每次完整解析后重算。 */
  let rawSync = false
  /** 顶层未闭合数学块的定界符类型：0 未知/嵌套，1 双美元，2 方括号。 */
  let activeMathKind: 0 | 1 | 2 = 0
  /**
   * 活跃右脊柱末端未闭合围栏代码块的逐行快路径状态。
   *
   * `prefix` 是已完成内容行（各自以 `\n` 结尾）的 rope，只拼接不读取；
   * `partial` 是当前未完成行已确定的内容；节点取值恒为
   * `prefix + (partial === '' ? '' : partial + '\n')`，与 `parseFencedCode` 一致。
   * `precise` 非空时为顶层精确模式，记录开启行的围栏参数以逐行判定闭合。
   */
  let activeFence: {
    node: CodeBlockNode
    path: MarkdownNode[]
    prefix: string
    partial: string
    /** 行尾暂缓写入的 `\r`，下一分片以 `\n` 开头时它是行尾。 */
    pendingCR: boolean
    /** 当前行已判定不可能成为闭合围栏。 */
    safe: boolean
    precise: FenceOpening | null
    /** 节点当前 value 末尾是否带未完成行的占位换行。 */
    hasPlaceholder: boolean
  } | null = null

  /** 记录一条增量指令并标记本次写入有变化。 */
  function emitPatch(patch: StreamPatch): void {
    patches.push(patch)
    mutated = true
  }

  /**
   * 围栏代码块文本补丁：由旧/新 partial 与本次已完成行增量直接生成，
   * 只比较当前行增量，不读取也不展平不断增长的整块前缀。
   */
  function recordFencePatch(
    blockId: number,
    nodeId: number,
    prefixLength: number,
    oldPartial: string,
    oldHasPlaceholder: boolean,
    prefixAdded: string,
    newPartial: string,
    newHasPlaceholder: boolean,
  ): void {
    // 围栏代码行中纯追加占绝大多数：跳过两侧 '\n' 拼接与前后缀扫描。
    if (prefixAdded === '' && oldHasPlaceholder && newHasPlaceholder) {
      if (newPartial === oldPartial) return
      if (newPartial.length > oldPartial.length && newPartial.startsWith(oldPartial)) {
        emitPatch({
          op: 'replaceText',
          blockId,
          nodeId,
          offset: prefixLength + oldPartial.length,
          deleteCount: 0,
          text: newPartial.slice(oldPartial.length),
        })
        return
      }
    }
    const oldSuffix = oldHasPlaceholder ? oldPartial + '\n' : oldPartial
    const newSuffix = prefixAdded + (newHasPlaceholder ? newPartial + '\n' : newPartial)
    if (oldSuffix === newSuffix) return
    // 旧 partial 必为新值前缀，从其长度开始比较变化尾段。
    let prefix = oldPartial.length
    if (prefix > oldSuffix.length) prefix = oldSuffix.length
    if (prefix > newSuffix.length) prefix = newSuffix.length
    const limit = Math.min(oldSuffix.length, newSuffix.length)
    while (prefix < limit && oldSuffix.charCodeAt(prefix) === newSuffix.charCodeAt(prefix)) {
      prefix++
    }
    if (prefix === oldSuffix.length && newSuffix.length > oldSuffix.length) {
      emitPatch({
        op: 'appendText',
        blockId,
        nodeId,
        text: newSuffix.slice(oldSuffix.length),
      })
      return
    }
    let suffix = 0
    const maxSuffix = Math.min(oldSuffix.length - prefix, newSuffix.length - prefix)
    while (
      suffix < maxSuffix &&
      oldSuffix.charCodeAt(oldSuffix.length - 1 - suffix) ===
        newSuffix.charCodeAt(newSuffix.length - 1 - suffix)
    ) {
      suffix++
    }
    emitPatch({
      op: 'replaceText',
      blockId,
      nodeId,
      offset: prefixLength + prefix,
      deleteCount: oldSuffix.length - prefix - suffix,
      text: newSuffix.slice(prefix, newSuffix.length - suffix),
    })
  }

  /** 对账后比较活跃尾段旧/新顶层块，按序产出顶层增量指令。 */
  function emitTailPatches(base: number, oldCount: number): void {
    const newCount = nodes.length - base
    const common = Math.min(oldCount, newCount)
    for (let index = 0; index < common; index++) {
      const oldId = snapshotIds[index]!
      const oldClosed = snapshotClosed[index]!
      const next = nodes[base + index]!
      if (next.id !== oldId) {
        emitPatch({
          op: 'replaceBlock',
          index: base + index,
          oldBlockId: oldId,
          node: next,
        })
        if (next.closed) emitPatch({ op: 'closeBlock', blockId: next.id })
        continue
      }
      let hasContent: boolean
      let dirty: number[] | undefined
      let needsCopy = false
      if (index === 0) {
        hasContent = (patchTracker.contentMask & 1) !== 0
        dirty = patchTracker.dirty0
        needsCopy = true
      } else if (index === 1) {
        hasContent = (patchTracker.contentMask & 2) !== 0
        dirty = patchTracker.dirty1
        needsCopy = true
      } else {
        hasContent = patchTracker.contentIds.has(oldId)
        dirty = patchTracker.dirtyChildren.get(oldId)
      }
      if (hasContent) {
        if (dirty !== undefined && dirty.length > 0) {
          emitPatch({
            op: 'updateBlock',
            blockId: next.id,
            node: next,
            dirtyChildIds: needsCopy ? dirty.slice() : dirty,
          })
        } else {
          emitPatch({ op: 'updateBlock', blockId: next.id, node: next })
        }
      }
      if (!oldClosed && next.closed) emitPatch({ op: 'closeBlock', blockId: next.id })
    }
    if (newCount > oldCount) {
      for (let index = oldCount; index < newCount; index++) {
        const next = nodes[base + index]!
        emitPatch({ op: 'insertBlock', index: base + index, node: next })
        if (next.closed) emitPatch({ op: 'closeBlock', blockId: next.id })
      }
    } else if (oldCount > newCount) {
      for (let index = oldCount - 1; index >= newCount; index--) {
        emitPatch({
          op: 'removeBlock',
          index: base + index,
          blockId: snapshotIds[index]!,
        })
      }
    }
  }

  /**
   * 重解析活跃尾段并原地更新顶层数组。
   *
   * 活跃尾段是唯一顶层容器块且未涉链接定义时，构造续解析提示只重解析末尾窗口。
   * 返回本次是否增删了顶层块；顶层成员的替换与节点内容变化写入 `patches` 并
   * 标记本次写入有变化，渲染缓存据此在 write / end 结束时递增修订号。
   */
  function parseTail(final: boolean): boolean {
    activeInline = null
    activeFence = null
    activeMathKind = 0
    textTail = null
    if (stats !== undefined) stats.reparseCount++
    const base = frozenCount
    const tailStart = activeStart
    const hint = final ? null : prepareResume()
    const source =
      hint === null ? sliceParts(tailStart) : hint.opening + sliceParts(tailStart + hint.offset)
    const result = parseBlocks(source, {
      closed: final,
      decodeEntity: options.decodeEntity,
      definitions: prefixDefinitions,
      extensions: options.extensions,
      inlineUnclosed: options.inlineUnclosed,
      streamState: true,
      inlineReuse: lastInlineReuse,
      context,
      resume:
        hint === null
          ? undefined
          : {
              at: 0,
              node: hint.node,
              childStarts: hint.childStarts,
              from: hint.from,
              shift: hint.shift,
            },
    })
    // 续解析生效的判定：结果首块复用了旧块的首个子块对象。
    let resumed = false
    if (hint !== null && result.nodes.length > 0) {
      const freshFirst = childBlocks(result.nodes[0]!)[0]
      resumed = freshFirst !== undefined && freshFirst === childBlocks(hint.node)[0]
    }
    lastInlineReuse = result.inlineReuse
    if (stats !== undefined) stats.parsedNodeCount += countProducedNodes(result, hint, resumed)
    const definitions = result.definitions
    const definitionOwners = absoluteDefinitionOwners(result, base, prefixDefinitionOwners)

    if (result.nodes.length === 0) {
      // 活跃内容可能整体转化为链接定义等无节点文本，必须移除旧活跃节点。
      const removed = nodes.length !== frozenCount
      if (removed && trackPatches) {
        for (let index = nodes.length - 1; index >= frozenCount; index--) {
          emitPatch({ op: 'removeBlock', index, blockId: nodes[index]!.id })
        }
      }
      nodes.length = frozenCount
      if (!final) {
        activeBounds = null
        // 本次解析新登记的定义来自被移除的活跃内容，提示守卫保持禁用。
        if (definitions.length > prefixDefinitions.length) activeBlockHasDefinition = true
        return removed
      }
      prefixDefinitions = definitions.slice()
      prefixDefinitionOwners = definitionOwners
      settleActiveTail()
      return removed
    }

    // 末行未结束且末块未跨行时，最后两个顶层块都可能因该行改写而合并或重解释；
    // 若倒数第二块已闭合并且末块已跨过首行换行，则未完成末行不可能回溯改写前驱块。
    const unsettled = !final && totalLength > 0 && !atLineStart
    const lastStart = result.starts[result.nodes.length - 1]!
    const prevNode = result.nodes.length >= 2 ? result.nodes[result.nodes.length - 2]! : undefined
    const lastBlockCrossedLine =
      prevNode !== undefined && prevNode.closed && source.indexOf('\n', lastStart) >= 0
    const activeCount = final
      ? result.nodes.length
      : unsettled && !lastBlockCrossedLine
        ? Math.min(2, result.nodes.length)
        : 1
    const freezeCount = result.nodes.length - activeCount
    const previous = nodes.slice(frozenCount)
    const prevCount = previous.length
    if (trackPatches) {
      snapshotIds.length = prevCount
      snapshotClosed.length = prevCount
      resetPatchTracker(patchTracker)
      patchTracker.count = prevCount
      for (let index = 0; index < prevCount; index++) {
        const node = previous[index]!
        snapshotIds[index] = node.id
        snapshotClosed[index] = node.closed
        if (index === 0) patchTracker.id0 = node.id
        else if (index === 1) patchTracker.id1 = node.id
        else patchTracker.ids.add(node.id)
      }
    }
    prepareReconcileState(nextId, trackPatches && prevCount > 0 ? patchTracker : undefined)
    // 被续解析的块是结果首块，落在冻结或活跃对账的首位，共享前缀子块直接跳过比对。
    const sharedChildren = hint !== null && resumed ? hint.from : 0
    const frozenNodes = adoptBlockNodes(
      previous.slice(0, freezeCount),
      result.nodes.slice(0, freezeCount),
      reconcileState,
      0,
      freezeCount > 0 ? sharedChildren : 0,
    )
    const activeFresh = result.nodes.slice(freezeCount)
    if (!final) {
      if (unsettled) openProvisionalTail(activeFresh)
      openActiveLists(activeFresh)
    }
    // 活跃尾块中的闭合节点可能只是末行未定时的暂定状态，需再同步一次。
    const activeNodes = adoptBlockNodes(
      previous.slice(freezeCount),
      activeFresh,
      reconcileState,
      0,
      freezeCount === 0 ? sharedChildren : 0,
    )
    nextId = reconcileState.nextId
    if (reconcileState.mutated === true) mutated = true
    const appended = frozenNodes.length + activeNodes.length !== prevCount
    nodes.length = frozenCount
    for (const node of frozenNodes) nodes.push(node)
    for (const node of activeNodes) nodes.push(node)
    frozenCount += frozenNodes.length
    if (trackPatches) emitTailPatches(base, prevCount)

    if (final) {
      frozenCount = nodes.length
      prefixDefinitions = definitions
      prefixDefinitionOwners = definitionOwners
      settleActiveTail()
      return appended
    }

    const prefixCount = countDefinitionsBefore(definitionOwners, frozenCount)
    prefixDefinitions = definitions.slice(0, prefixCount)
    prefixDefinitionOwners = definitionOwners.slice(0, prefixCount)
    // 被续解析的块仍是活跃区第一个块时起点不变；否则从解析结果取新起点。
    // 续解析源码以 opening 开头，绝对坐标要扣除这段重建文本。
    const resumeKept = hint !== null && resumed && freezeCount === 0
    if (!resumeKept) {
      const srcBase = hint === null ? tailStart : tailStart + hint.offset - hint.opening.length
      activeStart = srcBase + result.starts[freezeCount]!
      trimPartsStart(activeStart)
    }
    refreshActiveBounds(source, result, hint, resumed, activeCount, prefixCount)
    refreshActiveInline()
    refreshActiveFence()
    return appended
  }

  /** 文档结束或活跃内容耗尽后清空活跃尾段：起点移到输入末尾，分段与续解析记录复位。 */
  function settleActiveTail(): void {
    activeStart = totalLength
    parts = []
    partStarts = []
    activeBounds = null
    activeBlockHasDefinition = false
  }

  /**
   * 构造续解析提示：活跃尾段唯一顶层块、块内未登记链接定义、
   * 窗口能留出至少一个前缀子块时才可用。
   */
  function prepareResume(): ResumeHint | null {
    const bounds = activeBounds
    if (bounds === null || activeBlockHasDefinition) return null
    const children = childBlocks(bounds.node)
    // 末行未结束取最后 2 个子块，否则 1 个；窗口必须至少留 1 个子块在前缀里。
    let from = children.length - (atLineStart ? 1 : 2)
    if (from < 1) return null
    // 窗口前一个子块未闭合时，向前扩到最近一个已闭合子块之后；
    // 前缀（from ≥ 1）里容不下已闭合子块时不给提示，交给完整解析闭合暂定子块。
    while (from > 1 && !children[from - 1]!.closed) from--
    if (!children[from - 1]!.closed) return null
    const offset = bounds.childStarts[from]!
    return {
      node: bounds.node,
      from,
      offset,
      opening: bounds.opening,
      // 子块起点保持相对块真实起点的坐标；解析器把窗口内扫描到的起点加上平移量
      // （源码坐标 − opening.length + offset）写回同一个数组。
      shift: offset - bounds.opening.length,
      childStarts: bounds.childStarts,
    }
  }

  /** 解析后重算活跃块的续解析记录，并维护链接定义守卫。 */
  function refreshActiveBounds(
    source: string,
    result: BlockParseResult,
    hint: ResumeHint | null,
    resumed: boolean,
    activeCount: number,
    prefixCount: number,
  ): void {
    let next: ActiveBounds | null = null
    // 活跃尾段恰好一个顶层块且该块有 bounds 时才可续解析。
    const last = activeCount === 1 ? result.nodes[result.nodes.length - 1]! : undefined
    const freshBounds = last === undefined ? undefined : getBlockBounds(last)
    if (freshBounds !== undefined) {
      const node = nodes[nodes.length - 1]!
      const blockStart = result.starts[result.starts.length - 1]!
      // 被续解析且仍是活跃尾块时，解析器已把窗口子块的真实偏移原地写进旧数组，
      // opening 也没变，直接沿用；其余块的子块起点是解析源码坐标，减去块起点
      // 换算为相对块起点的偏移。
      const resumedLast = hint !== null && resumed && result.nodes[0] === last
      let opening: string | null
      if (resumedLast) {
        opening = hint.opening
      } else if (node.type === 'container') {
        opening = takeOpeningLines(source, blockStart, 1)
      } else if (node.type === 'table') {
        opening = takeOpeningLines(source, blockStart, 2)
      } else {
        opening = ''
      }
      if (opening !== null) {
        next = {
          node,
          childStarts: resumedLast
            ? freshBounds.childStarts
            : freshBounds.childStarts.map((value) => value - blockStart),
          opening,
        }
      }
    }
    // 活跃块换成另一个节点对象时重置守卫，再按本次解析的登记情况重新禁用。
    if (next === null || next.node !== activeBounds?.node) activeBlockHasDefinition = false
    if (result.definitions.length > prefixCount) activeBlockHasDefinition = true
    activeBounds = next
  }

  /** 递归统计本次解析产出的节点数；续解析复用的前缀子块不计入。 */
  function countProducedNodes(
    result: BlockParseResult,
    hint: ResumeHint | null,
    resumed: boolean,
  ): number {
    let produced = 0
    for (let index = 0; index < result.nodes.length; index++) {
      const node = result.nodes[index]!
      if (index === 0 && hint !== null && resumed) {
        produced++
        const children = childBlocks(node)
        for (let child = hint.from; child < children.length; child++) {
          produced += countTree(children[child]!)
        }
      } else {
        produced += countTree(node)
      }
    }
    return produced
  }

  /** 取活跃尾段中从绝对偏移 `from`（不早于 `activeStart`）到末尾的文本。 */
  function sliceParts(from: number): string {
    const last = parts.length - 1
    if (last < 0) return ''
    // `from` 几乎总在末尾附近，从尾部往前定位所在分段。
    let index = last
    while (index > 0 && partStarts[index]! > from) index--
    let result =
      partStarts[index]! < from ? parts[index]!.slice(from - partStarts[index]!) : parts[index]!
    for (let cursor = index + 1; cursor <= last; cursor++) result += parts[cursor]!
    return result
  }

  /** 活跃起点前移到 `from`：丢弃整段在前面的分段，第一个相交分段切到正好从新起点开始。 */
  function trimPartsStart(from: number): void {
    let index = 0
    while (index < parts.length && partStarts[index]! + parts[index]!.length <= from) index++
    if (index > 0) {
      parts.splice(0, index)
      partStarts.splice(0, index)
    }
    const start = partStarts[0]
    if (start !== undefined && start < from) {
      parts[0] = parts[0]!.slice(from - start)
      partStarts[0] = from
    }
  }

  /** 活跃文本的首行（到第一个换行为止，不含换行）；分段几乎总在首段内。 */
  function firstActiveLine(): string {
    let line = ''
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]!
      const breakIndex = part.indexOf('\n')
      if (breakIndex < 0) {
        line += part
        continue
      }
      return line + part.slice(0, breakIndex)
    }
    return line
  }

  /** 活跃文本是否已包含换行（首行是否已结束）。 */
  function activeLineBroken(): boolean {
    for (let index = 0; index < parts.length; index++) {
      if (parts[index]!.indexOf('\n') >= 0) return true
    }
    return false
  }

  /**
   * 惰性分片：ASCII 按查找表，非 ASCII 按扩展触发字符判定。
   * 单遍按码点扫描，零正则开销，且中英混排时 ASCII 标点仍走查找表。
   */
  function isInertChunk(chunk: string): boolean {
    for (let index = 0; index < chunk.length; index++) {
      const code = chunk.charCodeAt(index)
      if (code === 10 || code === 13) return false
      if (code < 128) {
        if (!inertTable[code]) return false
      } else if (!nonAsciiInertAllowed) {
        return false
      }
    }
    return true
  }

  /**
   * 惰性分片追加快路径：活跃叶子是段落/标题/表格单元格/缩进代码块时，
   * 若新分片只含惰性字符（字母、数字、空白与白名单标点），直接扩展现有节点，
   * 跳过整块重解析。行级判定全部来自 `advanceLineState` 维护的增量状态，
   * 每片 O(分片长度)。
   */
  function tryAppendInertText(
    chunk: string,
    atLineHead: boolean,
    leading: string,
    inlineBreak: 0 | 1 | 2,
  ): boolean {
    if (nodes.length === 0) return false
    if (linkDefState === LD_YES) return false

    const path: MarkdownNode[] = []
    let current: BlockNode | undefined = nodes[nodes.length - 1]
    while (current !== undefined) {
      if (current.closed) return false
      path.push(current)
      switch (current.type) {
        case 'paragraph': {
          // 行中续接要求段落末行以字母开头且当前行已含该末行内容（parseTail 后
          // 由 `refreshActiveInline` 记录，换行即失效），否则当前行可能是未完成
          // 的块标记行（围栏、列表、Setext 等）。
          if (!atLineHead && !(continuableNode === current && continuableLine === lineOrdinal)) {
            return false
          }
          return appendInlineText(current, path, leading, chunk, inlineBreak)
        }
        case 'heading':
          if (lineLastNonWS === 35) return false
          // 当前行必须已包含标题内容，否则它可能是改写块结构的未完成标记行。
          if (!(continuableNode === current && continuableLine === lineOrdinal)) return false
          return appendInlineText(current, path, leading, chunk, inlineBreak)
        case 'codeBlock':
          // 缩进代码在新行（含空白行）是否延续、如何剥缩进需重新判定，只在行中追加；
          // 解析器会为未完成的末行保留占位换行，需在其之前写入。
          if (current.fenced || atLineHead) return false
          if (current.value.endsWith('\n')) {
            const oldValue = current.value
            return writeBlockValue(current, path, oldValue.slice(0, -1) + chunk + '\n', chunk, true)
          }
          return writeBlockValue(current, path, current.value + chunk, chunk, false)
        case 'table': {
          // 嵌套表格的源码行带有容器前缀，当前行单元格数量无法直接从行文本还原。
          if (path.length > 1 || lineLastNonWS === 124) return false
          if (!isSafeTableRowLine(line)) return false
          const row = current.children[current.children.length - 1]
          if (row === undefined || row.closed) return false
          const cells = lineBlank ? 1 : cellCount
          if (cells < 1 || cells > current.align.length) return false
          const cell = row.children[cells - 1]
          if (cell === undefined || cell.closed) return false
          path.push(row, cell)
          return appendInlineText(cell, path, leading, chunk, inlineBreak)
        }
        default:
          current = spineChild(current)
      }
    }
    return false
  }

  /**
   * 围栏代码块逐行快路径：所有分片（含带换行的）优先尝试。
   *
   * 先在局部变量上无副作用地判定整个分片：任何一行无法判定（可能闭合、
   * 缩进未定、闭合围栏出现）就返回 false 交给完整解析；全部可判定后
   * 一次性提交 rope 与版本。
   */
  function tryAppendFence(
    chunk: string,
    lineBefore: string,
    wasAtLineStart: boolean,
    wasLineBlank: boolean,
  ): boolean {
    const fence = activeFence
    if (fence === null) return false
    const precise = fence.precise
    const marker = precise === null ? 0 : precise.marker
    const size = precise === null ? 0 : precise.size
    const indent = precise === null ? 0 : precise.indent

    let prefix = fence.prefix
    let partial = fence.partial
    let pendingCR = fence.pendingCR
    let safe = fence.safe
    /** 本次提交新增到 prefix 的已完成行文本（不含旧 prefix）。 */
    let prefixAdded = ''

    if (precise === null) {
      // 非精确模式只在已安全行的行中追加：闭合围栏的判定留给完整解析。
      if (chunk.indexOf('\n') >= 0 || chunk.indexOf('\r') >= 0) return false
      if (wasAtLineStart || wasLineBlank) return false
      if (chunk.includes('`') || chunk.includes('~')) return false
      if (!lineIsSafe(partial)) return false
      partial += chunk
      commitFence(fence, prefix, partial, false, true, '')
      return true
    }

    // 行尾暂缓的 `\r` 只影响分片开头：以 `\n` 开头则是行尾，否则是内容。
    let cursor = 0
    if (pendingCR) {
      if (!safe) return false
      if (chunk.charCodeAt(0) === 10) {
        const completed = partial + '\n'
        prefix += completed
        prefixAdded += completed
        partial = ''
        safe = false
        pendingCR = false
        cursor = 1
      } else {
        partial += '\r'
        pendingCR = false
      }
    }

    for (;;) {
      const breakIndex = chunk.indexOf('\n', cursor)
      const segEnd = breakIndex < 0 ? chunk.length : breakIndex
      const segment = chunk.slice(cursor, segEnd)

      if (safe) {
        if (breakIndex >= 0) {
          // 行完整；紧邻换行的 `\r` 不属于内容。
          if (segment.endsWith('\r')) partial += segment.slice(0, -1)
          else partial += segment
          const completed = partial + '\n'
          prefix += completed
          prefixAdded += completed
          partial = ''
          safe = false
        } else if (segment.endsWith('\r')) {
          // 分片末尾的 `\r` 暂缓，等待下一分片确认是行尾还是内容。
          partial += segment.slice(0, -1)
          pendingCR = true
        } else {
          partial += segment
        }
      } else {
        // 当前行尚未判定安全：用原始行文本（顶层代码行的原始文本就是当前行）重新判定。
        const rawLine = cursor === 0 ? lineBefore + segment : segment
        if (breakIndex >= 0) {
          const lineEnd = lineContentEnd(rawLine, rawLine.length, 0)
          if (isFenceClosing(rawLine, 0, lineEnd, marker, size, 0)) return false
          const completed = fenceLineContent(rawLine, lineEnd, indent) + '\n'
          prefix += completed
          prefixAdded += completed
          partial = ''
        } else {
          const lineEnd = lineContentEnd(rawLine, rawLine.length, 0)
          if (lineEnd > 0) {
            if (couldBeFenceClosing(rawLine, lineEnd, marker)) {
              if (isFenceClosing(rawLine, 0, lineEnd, marker, size, 0)) return false
              if (indent !== 0 || lineEnd !== rawLine.length) return false
              partial = rawLine
              safe = false
            } else {
              const content = fencePartialContent(rawLine, lineEnd, indent)
              if (content === null) return false
              partial = content
              safe = true
              pendingCR = lineEnd !== rawLine.length
            }
          }
        }
      }
      if (breakIndex < 0) break
      cursor = breakIndex + 1
    }

    commitFence(fence, prefix, partial, pendingCR, safe, prefixAdded)
    return true
  }

  /** 一次性提交围栏快路径：写成新的 rope、递增活跃路径版本并记录文本补丁。 */
  function commitFence(
    fence: NonNullable<typeof activeFence>,
    prefix: string,
    partial: string,
    pendingCR: boolean,
    safe: boolean,
    prefixAdded: string,
  ): void {
    const oldPrefixLength = fence.prefix.length
    const oldPartial = fence.partial
    const oldHasPlaceholder = fence.hasPlaceholder
    fence.prefix = prefix
    fence.partial = partial
    fence.pendingCR = pendingCR
    fence.safe = safe
    fence.hasPlaceholder = !atLineStart
    const { node, path } = fence
    // 与 parseFencedCode 一致：当前行未完成时末行带占位换行（内容为空则是空行占位）。
    const value = atLineStart ? prefix : prefix + partial + '\n'
    node.value = value
    bump(node)
    touchPath(path)
    if (trackPatches) {
      recordFencePatch(
        path[0]?.id ?? node.id,
        node.id,
        oldPrefixLength,
        oldPartial,
        oldHasPlaceholder,
        prefixAdded,
        partial,
        fence.hasPlaceholder,
      )
    }
  }

  /**
   * 数学块与 HTML 块的原样追加：内容不做解析，行中分片直接拼接到块值。
   *
   * 顶层数学块在新行开头补一个换行（与解析器「完整行以 `\n` 连接、未完成的末行
   * 直接接在后面」一致）；块值还是空的时候无法区分「尚无内容行」与「刚结束一个
   * 空行」，交给完整解析。行中追加要求块值与当前行同步（见 `rawBlockSync`）。
   * HTML 块只在行内已有非空白内容时追加：未完成的纯空白行不属于块值，而块只会在
   * 空行或含结束标记（`</script>`、`-->`、`?>`、`]]>`，都含 `>`）的行结束。
   */
  function tryAppendRawBlock(chunk: string, lineStart: boolean, lineHadText: boolean): boolean {
    const path: MarkdownNode[] = []
    let current: BlockNode | undefined = nodes[nodes.length - 1]
    while (current !== undefined) {
      if (current.closed) return false
      path.push(current)
      if (current.type === 'mathBlock') {
        const hasDelimiter =
          activeMathKind === 1 ? containsCharCode(chunk, 36) : containsMathDelimiter(chunk)
        if (hasDelimiter) return false
        if (lineStart) {
          // 容器内的行带前缀，需由完整解析剥离。
          if (path.length > 1 || current.value.length === 0) return false
          const added = '\n' + chunk
          return writeBlockValue(current, path, current.value + added, added, false)
        }
        // 开启行还没换行时，后续内容是否属于开启行由完整解析判定。
        if (current.value.length === 0 || !rawSync) return false
        return writeBlockValue(current, path, current.value + chunk, chunk, false)
      }
      if (current.type === 'htmlBlock') {
        if (chunk.includes('>') || lineStart || !lineHadText || !rawSync) return false
        return writeBlockValue(current, path, current.value + chunk, chunk, false)
      }
      current = spineChild(current)
    }
    return false
  }

  /** 解析完成后定位活跃右脊柱末端的未闭合围栏代码块，绑定逐行快路径状态。 */
  function refreshActiveFence(): void {
    const path: MarkdownNode[] = []
    let current: MarkdownNode | undefined = nodes[nodes.length - 1]
    while (current !== undefined) {
      if (current.closed) {
        activeFence = null
        return
      }
      if (current.type === 'codeBlock') {
        // 开启行还没有换行时后续内容属于 info string，不进入快路径。
        if (!current.fenced || !activeLineBroken()) {
          activeFence = null
          return
        }
        activeFence = buildActiveFence(current, path)
        return
      }
      const child = spineChild(current)
      if (child === undefined) {
        activeFence = null
        return
      }
      path.push(current)
      current = child
    }
    activeFence = null
  }

  /** 从扁平的 `node.value` 与当前行文本重建快路径状态。 */
  function buildActiveFence(
    node: CodeBlockNode,
    path: MarkdownNode[],
  ): NonNullable<typeof activeFence> {
    const precise = matchFencePrecise(path.length)
    if (atLineStart) {
      // 当前行尚未开始，无法预判它是否会成为闭合围栏。
      return {
        node,
        path,
        prefix: node.value,
        partial: '',
        pendingCR: false,
        safe: false,
        precise,
        hasPlaceholder: false,
      }
    }
    // value 的末尾换行通常是解析器为未完成行保留的占位，prefix 用倒数第二个换行切割。
    const lastBreak = node.value.length - 1
    const prevBreak = node.value.lastIndexOf('\n', lastBreak - 1)
    let prefix = node.value.slice(0, prevBreak + 1)
    let partial = node.value.slice(prevBreak + 1, lastBreak)
    let hasPlaceholder = true
    if (precise === null) {
      // 嵌套容器剥掉标记前缀后当前行可能为空，此时末尾换行是完整行自己的；
      // 只有当前行确实以该内容结尾时才认定它是未完成行的占位。
      if (partial !== '' && !line.endsWith(partial)) {
        prefix = node.value
        partial = ''
        hasPlaceholder = false
      }
      return {
        node,
        path,
        prefix,
        partial,
        pendingCR: false,
        safe: false,
        precise,
        hasPlaceholder,
      }
    }
    // 未完成行的行尾 `\r` 与 `parseBlocks` 的 lineContentEnd 一致地暂缓。
    const lineEnd = lineContentEnd(line, line.length, 0)
    if (isFenceClosing(line, 0, lineEnd, precise.marker, precise.size, 0)) {
      // 当前行是暂定闭合行（尚未换行闭合）：它不在 value 中，等后续分片重新判定。
      return {
        node,
        path,
        prefix: node.value,
        partial: '',
        pendingCR: false,
        safe: false,
        precise,
        hasPlaceholder: false,
      }
    }
    const pendingCR = lineEnd !== line.length
    return {
      node,
      path,
      prefix,
      partial,
      pendingCR,
      safe: !couldBeFenceClosing(line, lineEnd, precise.marker),
      precise,
      hasPlaceholder,
    }
  }

  /** 顶层精确模式：活跃尾段只有这一个顶层块时在开启行上取围栏参数。 */
  function matchFencePrecise(pathLength: number): FenceOpening | null {
    if (pathLength > 0 || nodes.length - frozenCount !== 1) return null
    // 调用方已确认首行换行结束，这里只读首行，不拼出整段。
    const line = firstActiveLine()
    const end = lineContentEnd(line, line.length, 0)
    return matchFenceOpening(line, 0, end, leadingIndent(line, 0, end, 0))
  }

  /**
   * 解析完成后定位活跃右脊柱末端的未闭合叶子，并绑定其行内复用提示与行中续接记录。
   *
   * 行中续接记录（段落与标题）：规范化末行以字母开头（标题按内容后缀判定）且当前行
   * 以其结尾，则后续行中追加不会开启新块结构；`advanceLineState` 每遇一个换行就把
   * 行序号加一，快路径以「记录仍指向本叶子且行序号未变」为通过条件。这次 O(块长)
   * 的后缀检查摊在 parseTail 里，快路径不再读源码尾。
   */
  function refreshActiveInline(): void {
    activeInline = null
    activeMathKind = 0
    rawSync = false
    continuableNode = null
    const path: MarkdownNode[] = []
    let current: MarkdownNode | undefined = nodes[nodes.length - 1]
    while (current !== undefined) {
      if (current.closed) return
      if (current.type === 'mathBlock' || current.type === 'htmlBlock') {
        if (current.type === 'mathBlock' && path.length === 0 && nodes.length - frozenCount === 1) {
          const first = firstActiveLine()
          let pos = 0
          while (pos < first.length && pos < 3 && first.charCodeAt(pos) === 32) pos++
          const c0 = first.charCodeAt(pos)
          const c1 = first.charCodeAt(pos + 1)
          if (c0 === 36 && c1 === 36) activeMathKind = 1
          else if (c0 === 92 && c1 === 91) activeMathKind = 2
        }
        rawSync = rawBlockSync(current, path.length > 0)
        return
      }
      if (current.type === 'paragraph') {
        const source = getNodeSource(current)
        if (source !== undefined && paragraphContinues(source)) {
          continuableNode = current
          continuableLine = lineOrdinal
        }
        if (source === undefined) return
        const hintIndex = findInlineHintIndex(source, current.closed)
        if (hintIndex < 0) return
        activeInline = {
          node: current,
          path,
          source,
          hint: lastInlineReuse[hintIndex]!,
          hintIndex,
        }
        return
      }
      if (current.type === 'heading') {
        // 当前行（不计尾随空白）必须已包含标题内容：空标题的 `#` 标记还没封口，
        // 而空串又是任何行的后缀，所以空标题不可续接，交给完整解析。
        const text = inlineTextValue(current.children)
        if (text !== '' && line.endsWith(text, line.length - lineTrail.length)) {
          continuableNode = current
          continuableLine = lineOrdinal
        }
        const source = getNodeSource(current)
        if (source === undefined) return
        const hintIndex = findInlineHintIndex(source, current.closed)
        if (hintIndex < 0) return
        activeInline = {
          node: current,
          path,
          source: source + lineTrail,
          hint: lastInlineReuse[hintIndex]!,
          hintIndex,
        }
        return
      }
      if (current.type === 'table') {
        if (path.length === 0 && lineLastNonWS !== 124) {
          const row = current.children[current.children.length - 1]
          if (row !== undefined && !row.closed) {
            const cells = lineBlank ? 1 : cellCount
            const colCount = current.align.length
            if (cells >= 1 && cells <= colCount) {
              const cell = row.children[cells - 1]
              const hintIndex = lastInlineReuse.length - colCount + (cells - 1)
              const hint = hintIndex >= 0 ? lastInlineReuse[hintIndex] : undefined
              const source = cell === undefined ? undefined : getNodeSource(cell)
              if (
                cell !== undefined &&
                !cell.closed &&
                hint !== undefined &&
                hint.closed === cell.closed &&
                source !== undefined &&
                hint.source === source
              ) {
                activeInline = {
                  node: cell,
                  path: [...path, current, row],
                  source: source + lineTrail,
                  hint,
                  hintIndex,
                }
              }
            }
          }
        }
        return
      }
      const child = spineChild(current)
      if (child === undefined) return
      path.push(current)
      current = child
    }
  }

  /** 从提示序列末尾查找与叶子源码及闭合状态一致的槽位，避免窗口滑动后错位。 */
  function findInlineHintIndex(source: string, closed: boolean): number {
    for (let index = lastInlineReuse.length - 1; index >= 0; index--) {
      const hint = lastInlineReuse[index]!
      if (hint.closed === closed && hint.source === source) return index
    }
    return -1
  }

  /** 段落规范化源码末行已不可能演化为块标记，且当前行以其结尾。 */
  function paragraphContinues(source: string): boolean {
    const lastBreak = source.lastIndexOf('\n')
    const lastLine = lastBreak < 0 ? source : source.slice(lastBreak + 1)
    if (lastLine === '' || !line.endsWith(lastLine)) return false
    return cannotBecomeBlockMarker(lastLine)
  }

  /**
   * 数学/HTML 块的块值是否与当前行的行内内容同步。
   *
   * 行尾出现暂定结束定界符（`$$`、含 `>` 的结束标记）时解析器不把它计入块值，
   * 之后同一行继续到来的文本也不属于块值，此时不能原样追加。
   * 顶层块的块值末行就是当前行；容器内的行带前缀，只按后缀判断。
   */
  function rawBlockSync(node: MathBlockNode | HtmlBlockNode, nested: boolean): boolean {
    if (line === '') return false
    const value = node.value
    const lastLine = value.slice(value.lastIndexOf('\n') + 1)
    if (!nested) return value === line || value.endsWith('\n' + line)
    if (node.type !== 'mathBlock' || lastLine === '' || !line.endsWith(lastLine)) return false
    // 数学块的一行里出现 `$$` 或 `\]` 即已闭合或暂定闭合，后缀关系不可信。
    return !line.includes('$$') && !line.includes('\\]')
  }

  /**
   * 行内快路径：活跃叶子（段落、标题、顶层表格单元格）为未闭合且分片不含换行时，
   * 直接基于规范化源码续接行内解析，跳过整块扫描与块级对账。
   */
  function tryAppendInline(chunk: string, lineStart: boolean): boolean {
    textTail = null
    if (activeInline === null) return false
    const { node, path, source, hint, hintIndex } = activeInline
    if (node.closed) return false
    if (!source.startsWith(hint.source)) return false
    let nextSource: string
    if (node.type === 'paragraph') {
      if (!lineStart) {
        if (linkDefState === LD_YES) return false
        if (continuableNode !== node || continuableLine !== lineOrdinal) return false
        nextSource = source + chunk
      } else {
        // 续行会剥掉行首空白；顶层段落不涉及容器惰性续行的归属判定。
        let start = 0
        while (start < chunk.length) {
          const code = chunk.charCodeAt(start)
          if (code !== 32 && code !== 9) break
          start++
        }
        nextSource = source + '\n' + chunk.slice(start)
      }
    } else if (node.type === 'heading') {
      if (lineStart) return false
      if (lineLastNonWS === 35 || containsCharCode(chunk, 35)) return false
      if (continuableNode !== node || continuableLine !== lineOrdinal) return false
      nextSource = source + chunk
    } else {
      if (lineStart) return false
      if (
        path.length !== 2 ||
        path[0]!.type !== 'table' ||
        path[1]!.type !== 'tableRow' ||
        lineLastNonWS === 124 ||
        !isSafeTableRowLine(line) ||
        containsCharCode(chunk, 124) ||
        containsCharCode(chunk, 92)
      ) {
        return false
      }
      nextSource = source + chunk
    }
    context.nextId = 0
    context.inlineReuse = [hint]
    context.inlineReuseIndex = 0
    context.capturedInlineReuse = []
    // 段落源码保留行尾空白；标题与表格单元格的规范化源码会修剪行尾空白，
    // 但 activeInline.source 保留原始行尾空白供后续追加补回内部空格。
    const parseSource = node.type === 'paragraph' ? nextSource : trimTrailingSpaceTab(nextSource)
    const children = parseInline(parseSource, context, { closed: false, streamReuse: true })
    prepareReconcileState(nextId, undefined)
    let fresh: ParagraphNode | HeadingNode | TableCellNode
    if (node.type === 'paragraph') {
      fresh = { id: 0, version: 0, closed: false, type: 'paragraph', children }
    } else if (node.type === 'heading') {
      fresh = { id: 0, version: 0, closed: false, type: 'heading', level: node.level, children }
    } else {
      fresh = { id: 0, version: 0, closed: false, type: 'tableCell', align: node.align, children }
    }
    const adopted = adoptNode(node, fresh, reconcileState, false)
    nextId = reconcileState.nextId
    if (reconcileState.mutated === true) mutated = true
    setNodeSource(adopted, nextSource)
    const captured = pruneAutolinkCheckpoints([context.capturedInlineReuse?.[0] ?? hint])[0]!
    if (hintIndex >= 0 && hintIndex < lastInlineReuse.length) {
      const nextReuse = lastInlineReuse.slice()
      nextReuse[hintIndex] = captured
      lastInlineReuse = nextReuse
    }
    touchPath(path)
    if (trackPatches) {
      if (node.type === 'tableCell') {
        const table = path[0] as BlockNode
        emitPatch({
          op: 'updateBlock',
          blockId: table.id,
          node: table,
          dirtyChildIds: [path[1]!.id],
        })
      } else if (path.length === 0) {
        emitPatch({ op: 'updateBlock', blockId: adopted.id, node: adopted as BlockNode })
      } else {
        const top = path[0] as BlockNode
        const child = path.length > 1 ? path[1]! : adopted
        emitPatch({
          op: 'updateBlock',
          blockId: top.id,
          node: top,
          dirtyChildIds: [child.id],
        })
      }
    }
    activeInline = { node: adopted, path, source: nextSource, hint: captured, hintIndex }
    if (node.type === 'paragraph') {
      // 当前行仍是规范化末行的后缀（行首续行来自 isSafeParagraphLineStart 的字母判定），
      // 行中续接记录随叶子对象替换而更新。
      continuableNode = adopted as ParagraphNode
      continuableLine = lineOrdinal
    } else if (node.type === 'heading') {
      if (line.endsWith(nextSource)) {
        continuableNode = adopted as HeadingNode
        continuableLine = lineOrdinal
      } else if (continuableNode === node) {
        continuableNode = null
        continuableLine = -1
      }
    }
    return true
  }

  function appendInlineText(
    leaf: ParagraphNode | HeadingNode | TableCellNode,
    path: MarkdownNode[],
    leading: string,
    chunk: string,
    inlineBreak: 0 | 1 | 2,
  ): boolean {
    if (!inertAppendAllowed || inlineBreak === 2) return false
    if (
      optimisticUnclosed &&
      (activeInline === null || activeInline.node !== leaf || !activeInline.hint.inertAppendSafe)
    ) {
      return false
    }
    const children = leaf.children
    const last = children[children.length - 1]
    let addition: string
    if (inlineBreak === 1) {
      // 段落续行会剥掉行首空白；空行则会闭合段落，交给完整解析。
      const content = leading + chunk
      let start = 0
      while (start < content.length) {
        const code = content.charCodeAt(start)
        if (code !== 32 && code !== 9) break
        start++
      }
      if (start === content.length) return false
      addition = '\n' + content.slice(start)
    } else {
      addition = leading + chunk
    }
    if (children.length === 0) {
      // 空叶子的内容开头会被解析器修剪（段落首行、标题与单元格内容），丢弃行首空白。
      let start = 0
      while (start < addition.length) {
        const code = addition.charCodeAt(start)
        if (code !== 32 && code !== 9) break
        start++
      }
      if (start > 0) addition = addition.slice(start)
    }
    // 与 parseInline 的块尾修剪保持一致：尾随空格只保留在源码中，
    // 等下一次追加时再由 leading 补回，避免节点里出现重复空格。
    let end = addition.length
    while (end > 0) {
      const code = addition.charCodeAt(end - 1)
      if (code !== 32 && code !== 9) break
      end--
    }
    if (end === 0) {
      if (activeInline !== null && activeInline.node === leaf) {
        const nextSource = inlineBreak === 1 ? activeInline.source : activeInline.source + chunk
        activeInline.source = nextSource
        setNodeSource(leaf, nextSource)
      }
      return true
    }
    const visible = end === addition.length ? addition : addition.slice(0, end)
    const separated = isAsciiWhitespaceStart(visible)
    // 惰性追加自身可能补出裸链接形态（`scheme://` 与 `www.`，起点要求前字符非
    // 词字符，段首/空白/标点后都成立），无论追加前的尾词如何都必须退回完整解析。
    const lowerVisible = visible.toLowerCase()
    if (lowerVisible.includes('://') || lowerVisible.includes('www.')) return false
    let appendedText: TextNode | null = null
    let createdText: TextNode | null = null
    if (last?.type === 'text') {
      if (last.closed) return false
      if (textTail === null || textTail.node !== last) textTail = computeTextTail(last)
      if (!separated && textTailRisky(textTail)) return false
      // 行内复用提示持有上一次解析产出的节点对象，其中对账后成为活节点的最后一个
      // 文本节点在被原地追加前换成改写前的快照，提示始终是那一轮解析的不可变结果。
      const hint =
        activeInline !== null && activeInline.node === leaf
          ? activeInline.hint
          : lastInlineReuse[lastInlineReuse.length - 1]
      if (hint !== undefined) {
        const lastHintIndex = hint.nodes.length - 1
        if (lastHintIndex >= 0 && hint.nodes[lastHintIndex] === last) {
          hint.nodes[lastHintIndex] = { ...last }
        }
      }
      last.value += visible
      bump(last)
      updateTextTail(textTail, visible)
      appendedText = last
    } else {
      if (last !== undefined && (!last.closed || (last.type === 'autolink' && !separated))) {
        return false
      }
      const text: TextNode = {
        id: nextId++,
        version: 0,
        closed: false,
        type: 'text',
        value: visible,
      }
      children.push(text)
      if (stats !== undefined) stats.createdNodeCount++
      bump(text)
      textTail = computeTextTail(text)
      createdText = text
    }
    touchPath(path)
    if (trackPatches) {
      if (appendedText !== null) {
        emitPatch({
          op: 'appendText',
          blockId: path[0]?.id ?? leaf.id,
          nodeId: appendedText.id,
          text: visible,
        })
      } else if (createdText !== null) {
        const top = (path[0] ?? leaf) as BlockNode
        if (path.length > 1) {
          emitPatch({
            op: 'updateBlock',
            blockId: top.id,
            node: top,
            dirtyChildIds: [path[1]!.id],
          })
        } else {
          emitPatch({ op: 'updateBlock', blockId: top.id, node: top })
        }
      }
    }
    if (activeInline !== null && activeInline.node === leaf) {
      const nextSource =
        inlineBreak === 1 ? activeInline.source + addition : activeInline.source + chunk
      activeInline.source = nextSource
      setNodeSource(leaf, nextSource)
    }
    return true
  }

  /** 惰性追加是否必须退回完整解析：任一尾词风险、实体候选或末尾反斜杠命中。 */
  function textTailRisky(tail: TextTail): boolean {
    if (tail.entity || tail.backslash) return true
    return (
      hasInlineExtensions &&
      (tail.flags & (TAIL_AT | TAIL_WWW | TAIL_HTTP | TAIL_SCHEME | TAIL_PREFIX | TAIL_HANGING)) !==
        0
    )
  }

  /** 从文本节点 value 建立尾部状态；每次解析后一次，O(节点长度)。 */
  function computeTextTail(node: TextNode): TextTail {
    const value = node.value
    let index = value.length
    while (index > 0 && isEntityChar(value.charCodeAt(index - 1))) index--
    const entity = index > 0 && value.charCodeAt(index - 1) === 38
    const backslash = value.charCodeAt(value.length - 1) === 92
    const tail: TextTail = {
      node,
      flags: 0,
      entity,
      backslash,
      wordLen: 0,
      wordTail: '',
    }
    const start = lastWordStart(value)
    if (start === value.length) return tail
    applyWordTail(tail, value.slice(start).toLowerCase(), value.charCodeAt(value.length - 1))
    return tail
  }

  /**
   * 惰性追加后增量推进尾部状态，只扫本片文本。
   * 追加文本含空白时尾词从最后一个空白之后重算；否则尾词延长，
   * `www.` 的跨片命中由旧尾词尾 3 字符与新文本拼接的窗口覆盖。
   */
  function updateTextTail(tail: TextTail, visible: string): void {
    let index = visible.length
    while (index > 0 && isEntityChar(visible.charCodeAt(index - 1))) index--
    tail.entity = index > 0 ? visible.charCodeAt(index - 1) === 38 : tail.entity
    tail.backslash = visible.charCodeAt(visible.length - 1) === 92
    const start = lastWordStart(visible)
    if (start > 0) {
      applyWordTail(
        tail,
        visible.slice(start).toLowerCase(),
        visible.charCodeAt(visible.length - 1),
      )
      return
    }
    const lower = visible.toLowerCase()
    let flags = tail.flags
    if (lower.includes('@')) flags |= TAIL_AT
    if ((tail.wordTail + lower).includes('www.')) flags |= TAIL_WWW
    if ((tail.wordTail + lower).includes('://')) flags |= TAIL_SCHEME
    if (tail.wordLen === 0) {
      if (lower.startsWith('http')) flags |= TAIL_HTTP
      else flags &= ~TAIL_HTTP
    }
    const wordLen = tail.wordLen + lower.length
    const wordTail = (tail.wordTail + lower).slice(-9)
    // 尾词末尾可能出现由非词字符隔开的 URL 真前缀（如 `[l](htt`）。
    const prefix = hasInlineExtensions && hasUrlPrefixRisk(wordTail, wordLen)
    flags = prefix ? flags | TAIL_PREFIX : flags & ~TAIL_PREFIX
    flags = isAutolinkHangingPunct(visible.charCodeAt(visible.length - 1))
      ? flags | TAIL_HANGING
      : flags & ~TAIL_HANGING
    tail.flags = flags
    tail.wordLen = wordLen
    tail.wordTail = wordTail
  }

  /** 文本中最后一个空白之后的位置（尾词起点）；全文本都是尾词时为 0。 */
  function lastWordStart(value: string): number {
    let start = value.length
    while (start > 0) {
      const code = value.charCodeAt(start - 1)
      if (code === 32 || code === 9 || code === 10 || code === 13) break
      start--
    }
    return start
  }

  /** 尾词整体重算：由小写尾词与末字符刷新全部风险位与尾词字段。 */
  function applyWordTail(tail: TextTail, lower: string, lastCode: number): void {
    let flags = 0
    if (lower.includes('@')) flags |= TAIL_AT
    if (lower.includes('www.')) flags |= TAIL_WWW
    if (lower.includes('://')) flags |= TAIL_SCHEME
    if (lower.startsWith('http')) flags |= TAIL_HTTP
    if (hasInlineExtensions && hasUrlPrefixRisk(lower.slice(-9), lower.length)) {
      flags |= TAIL_PREFIX
    }
    if (isAutolinkHangingPunct(lastCode)) flags |= TAIL_HANGING
    tail.flags = flags
    tail.wordLen = lower.length
    tail.wordTail = lower.slice(-9)
  }

  function writeBlockValue(
    leaf: CodeBlockNode | MathBlockNode | HtmlBlockNode,
    path: MarkdownNode[],
    value: string,
    deltaText: string,
    insertBeforePlaceholder: boolean,
  ): boolean {
    const oldLength = leaf.value.length
    leaf.value = value
    bump(leaf)
    for (const node of path) {
      if (node !== leaf) bump(node)
    }
    if (trackPatches) {
      const blockId = path[0]?.id ?? leaf.id
      if (insertBeforePlaceholder) {
        emitPatch({
          op: 'replaceText',
          blockId,
          nodeId: leaf.id,
          offset: oldLength - 1,
          deleteCount: 0,
          text: deltaText,
        })
      } else {
        emitPatch({ op: 'appendText', blockId, nodeId: leaf.id, text: deltaText })
      }
    }
    return true
  }

  /** 节点在本次 write 中被重算：递增版本并标记本次写入有变化。 */
  function bump(node: MarkdownNode): void {
    node.version++
    if (stats !== undefined) stats.reparsedNodeCount++
    mutated = true
  }

  function touchPath(path: readonly MarkdownNode[]): void {
    for (const node of path) bump(node)
  }

  /** 先更新行状态再分派；行状态让各快路径不再读取不断增长的活跃尾段。 */
  function advanceLineState(chunk: string): void {
    let cursor = 0
    for (;;) {
      const breakIndex = chunk.indexOf('\n', cursor)
      if (breakIndex < 0) break
      foldSegment(cursor === 0 ? chunk.slice(0, breakIndex) : chunk.slice(cursor, breakIndex))
      // 上一行语义 = 该行剥掉尾部 `\r`；其尾空白、空白性与最后一个非空白字符在遇到 `\r` 时已快照。
      prevBreak =
        lineTailCode === 13
          ? breakKind(crTrail, crBlank, crLastNonWS)
          : breakKind(lineTrail, lineBlank, lineLastNonWS)
      lineOrdinal++
      line = ''
      lineBlank = true
      lineTrail = ''
      lineLastNonWS = -1
      lineTailCode = -1
      cellCount = 1
      cellHang = -1
      cellHangEscaped = false
      linkDefState = LD_SCAN
      linkDefAfterBracket = false
      cursor = breakIndex + 1
    }
    if (cursor < chunk.length) {
      const rest = cursor === 0 ? chunk : chunk.slice(cursor)
      line += rest
      foldSegment(rest)
    }
    atLineStart = chunk.charCodeAt(chunk.length - 1) === 10
  }

  /**
   * 把一行内的新增片段折进行状态：尾空白原文、最后一个非空白字符、行尾字符、
   * 空白性、表格单元格计数与链接引用定义状态机，每片只扫本片 O(分片长度)。
   */
  function foldSegment(segment: string): void {
    for (let index = 0; index < segment.length; index++) {
      const code = segment.charCodeAt(index)
      lineTailCode = code
      if (linkDefState !== LD_NO && linkDefState !== LD_YES) {
        switch (linkDefState) {
          case LD_SCAN:
            if (code === 32 || code === 9 || code === 62) break
            if (code === 45 || code === 42 || code === 43) {
              linkDefState = LD_LIST
            } else if (code >= 48 && code <= 57) {
              linkDefState = LD_DIGITS
            } else if (code === 91) {
              linkDefState = LD_LABEL
              linkDefAfterBracket = false
            } else {
              linkDefState = LD_NO
            }
            break
          case LD_LIST:
          case LD_ORDER:
            linkDefState = code === 32 || code === 9 ? LD_SCAN : LD_NO
            break
          case LD_DIGITS:
            if (code >= 48 && code <= 57) break
            if (code === 46 || code === 41) {
              linkDefState = LD_ORDER
            } else {
              linkDefState = LD_NO
            }
            break
          case LD_LABEL:
            if (code === 58 && linkDefAfterBracket) {
              linkDefState = LD_YES
            } else {
              linkDefAfterBracket = code === 93
            }
            break
        }
      }
      if (code === 32 || code === 9) {
        lineTrail += segment[index]
        // 空白截断转义：悬挂的反斜杠不再转义后一个字符。
        if (cellHang === 92) cellHang = -1
        continue
      }
      if (code === 13) {
        crTrail = lineTrail
        crBlank = lineBlank
        crLastNonWS = lineLastNonWS
      }
      lineTrail = ''
      const wasBlank = lineBlank
      lineBlank = false
      if (wasBlank) {
        // 行首 `|` 属于被跳过的首边界，不进入单元格扫描。
        cellCount = 1
        cellHang = code === 124 ? -1 : code
        cellHangEscaped = false
      } else {
        // 之前的悬挂尾字符离开行尾：行尾 `|` 被丢弃而不计数，其余未转义的 `|` 在此提交。
        if (cellHang === 124 && !cellHangEscaped) cellCount++
        const escaped = cellHang === 92 && !cellHangEscaped
        cellHang = code
        cellHangEscaped = escaped
      }
      lineLastNonWS =
        code >= 0xd800 && code <= 0xdbff && index + 1 < segment.length
          ? segment.codePointAt(index)!
          : code
    }
  }

  /** 处理一个非空分片；返回是否增删了顶层块。 */
  function writeChunk(chunk: string): boolean {
    totalLength += chunk.length
    const lineBefore = line
    const wasAtLineStart = atLineStart
    const wasLineBlank = lineBlank
    // 写前行尾空白与上一行换行类别：分片无换行时这两项就是快路径要的行状态。
    const trailBefore = lineTrail
    const prevBreakBefore = prevBreak
    advanceLineState(chunk)
    // 分段只追加不拼接；快路径与 parseTail 之后的活跃段读取都经分段存储取文本。
    parts.push(chunk)
    partStarts.push(totalLength - chunk.length)
    const chunkBreak = chunk.indexOf('\n') >= 0 || chunk.indexOf('\r') >= 0
    if (tryAppendFence(chunk, lineBefore, wasAtLineStart, wasLineBlank)) return false
    // 数学/HTML 块的原样追加用「分片到来之前」的行状态：这一片是否从新行开头，
    // 以及该行此前是否已有非空白内容。
    if (
      !chunkBreak &&
      tryAppendRawBlock(chunk, wasAtLineStart, !(wasAtLineStart || wasLineBlank))
    ) {
      return false
    }
    // 行首（前行只有空白）时续行剥掉行首空白，换行状态取自上一行的换行类别。
    const atLineHead = wasAtLineStart || wasLineBlank
    if (
      !chunkBreak &&
      isInertChunk(chunk) &&
      // 行首续行时惰性标点也可能开启块结构（`- ` 列表、`>` 引用、`#` 标题等），
      // 只有字母开头或纯空白分片可以行中直接追加。
      (!atLineHead || isBlankChunk(chunk) || isSafeParagraphLineStart(chunk))
    ) {
      const leading = atLineHead ? '' : trailBefore
      const inlineBreak = atLineHead ? prevBreakBefore : 0
      if (tryAppendInertText(chunk, atLineHead, leading, inlineBreak)) return false
    }
    if (!chunkBreak) {
      const lineStart =
        atLineHead &&
        activeInline !== null &&
        activeInline.node.type === 'paragraph' &&
        activeInline.path.length === 0 &&
        isSafeParagraphLineStart(chunk)
      if ((lineStart || !atLineHead) && tryAppendInline(chunk, lineStart)) {
        return false
      }
    }
    return parseTail(false)
  }

  /** 一次 write / end 结束后：有节点变化或顶层块增删即递增修订号。 */
  function bumpRevision(topLevelChanged: boolean): void {
    if (mutated || topLevelChanged) revision++
  }

  /** 每次 write / end 开始重置本次增量记录。 */
  function resetTurn(): void {
    if (trackPatches && patches.length > 0) patches = []
    mutated = false
  }

  function resetState(): void {
    parts = []
    partStarts = []
    nodes = []
    frozenCount = 0
    totalLength = 0
    line = ''
    atLineStart = false
    lineBlank = true
    lineTrail = ''
    lineLastNonWS = -1
    lineTailCode = -1
    crTrail = ''
    crBlank = true
    crLastNonWS = -1
    prevBreak = 2
    cellCount = 1
    cellHang = -1
    cellHangEscaped = false
    linkDefState = LD_SCAN
    linkDefAfterBracket = false
    lineOrdinal = 0
    continuableNode = null
    continuableLine = -1
    activeStart = 0
    activeBounds = null
    activeBlockHasDefinition = false
    prefixDefinitions = []
    prefixDefinitionOwners = []
    nextId = 0
    if (trackPatches) patches = []
    snapshotIds.length = 0
    snapshotClosed.length = 0
    resetPatchTracker(patchTracker)
    prepareReconcileState(0, undefined)
    mutated = false
    lastInlineReuse = []
    activeInline = null
    activeFence = null
    activeMathKind = 0
    if (stats !== undefined) {
      stats.reparsedNodeCount = 0
      stats.createdNodeCount = 0
      stats.reparseCount = 0
      stats.parsedNodeCount = 0
    }
  }

  return {
    get nodes() {
      return nodes
    },
    get patches() {
      return trackPatches ? patches : emptyPatches
    },
    get revision() {
      return revision
    },
    write(chunk) {
      resetTurn()
      if (chunk.length === 0) return
      bumpRevision(writeChunk(chunk))
    },
    end() {
      resetTurn()
      bumpRevision(parseTail(true))
    },
    reset() {
      resetState()
      revision++
    },
  }
}

/**
 * 顶层段落续行的首字符是否不可能开启块级结构。
 *
 * 行首（至多 3 个空格）为 ASCII 字母或任意非 ASCII 字符时，后续字符无论是什么
 * 都不会构成标题、列表、引用、围栏、HTML、数学或容器等块起始。
 */
function isSafeParagraphLineStart(chunk: string): boolean {
  let index = 0
  while (index < chunk.length) {
    const code = chunk.charCodeAt(index)
    if (code === 32) {
      if (index >= 3) return false
      index++
      continue
    }
    if (code === 9) return false
    break
  }
  if (index >= chunk.length) return false
  const code = chunk.charCodeAt(index)
  return code >= 128 || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

/**
 * 判定段落末行是否已不可能通过行尾追加演化为任何块级起始标记。
 * 放行 `**加粗**：`、`` `code` ``、`100%` 及非 ASCII 开头行，避免整行打穿快路径。
 */
function cannotBecomeBlockMarker(lastLine: string): boolean {
  const code = lastLine.charCodeAt(0)
  if (code >= 128 || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return true
  if (code === 42 || code === 95) {
    if (lastLine.length < 2) return false
    if (code === 42 && isSpaceOrTab(lastLine.charCodeAt(1))) return false
    for (let index = 1; index < lastLine.length; index++) {
      const next = lastLine.charCodeAt(index)
      if (next !== code && next !== 32 && next !== 9) return true
    }
    return false
  }
  if (code === 96 || code === 126) {
    let run = 1
    while (run < lastLine.length && lastLine.charCodeAt(run) === code) run++
    return run < 3 && lastLine.length > run
  }
  if (code >= 48 && code <= 57) {
    let index = 1
    while (index < lastLine.length && index < 9) {
      const next = lastLine.charCodeAt(index)
      if (next < 48 || next > 57) break
      index++
    }
    if (index >= lastLine.length) return false
    const sep = lastLine.charCodeAt(index)
    if (sep !== 46 && sep !== 41) return true
    return index + 1 < lastLine.length && !isSpaceOrTab(lastLine.charCodeAt(index + 1))
  }
  switch (code) {
    case 35: // #
    case 45: // -
    case 61: // =
    case 43: // +
    case 62: // >
    case 60: // <
    case 36: // $
    case 92: // \
    case 58: // :
    case 124: // |
    case 91: // [
      return false
    default:
      return true
  }
}

/** 行内节点的全部文本内容；用于判断当前行是否仍在标题内容中。 */
function inlineTextValue(nodes: readonly MarkdownNode[]): string {
  let text = ''
  for (const node of nodes) {
    if (node.type === 'text') text += node.value
    const children = (node as { children?: MarkdownNode[] }).children
    if (children !== undefined) text += inlineTextValue(children)
  }
  return text
}

/** 是否以 ASCII 空白开头；与 GFM 裸链接终止规则（code <= 32）保持一致。 */
function isAsciiWhitespaceStart(chunk: string): boolean {
  const code = chunk.charCodeAt(0)
  return code === 32 || code === 9 || code === 10 || code === 13
}

/** GFM 裸链接尾部会剥离的标点（含失衡右括号与实体分号）。 */
function isAutolinkHangingPunct(code: number): boolean {
  return (
    code === 33 || // !
    code === 44 || // ,
    code === 46 || // .
    code === 58 || // :
    code === 59 || // ;
    code === 63 || // ?
    code === 41 || // )
    code === 42 || // *
    code === 95 || // _
    code === 126 // ~
  )
}

/** URL 前缀模式（字符码表示，避免可选语法标记进入基础产物）。 */
const URL_PREFIX_PATTERNS: readonly (readonly number[])[] = [
  [104, 116, 116, 112, 58, 47, 47],
  [104, 116, 116, 112, 115, 58, 47, 47],
  [119, 119, 119, 46],
]

/**
 * 尾词末尾是否可能是 URL 自动链接的真前缀。
 *
 * 自动链接要求起始字符前不是词字符，因此 `[l](htt` 这类带前置标点的尾词
 * 同样需要判定；`wordTail` 至少保留最后 9 个小写字符以覆盖完整前缀与前置字符。
 */
function hasUrlPrefixRisk(wordTail: string, wordLen: number): boolean {
  const tailLength = wordTail.length
  if (tailLength === 0) return false
  // 前缀末字符集合（h/t/p/s/:/./w）之外直接否定，避免常见尾词逐模式扫描。
  const last = wordTail.charCodeAt(tailLength - 1)
  if (
    last !== 104 &&
    last !== 116 &&
    last !== 112 &&
    last !== 115 &&
    last !== 58 &&
    last !== 47 &&
    last !== 46 &&
    last !== 119
  ) {
    return false
  }
  for (let patternIndex = 0; patternIndex < URL_PREFIX_PATTERNS.length; patternIndex++) {
    const pattern = URL_PREFIX_PATTERNS[patternIndex]!
    const maxCut = Math.min(wordLen, pattern.length)
    for (let cut = maxCut; cut >= 1; cut--) {
      let matches = true
      const offset = tailLength - cut
      for (let index = 0; index < cut; index++) {
        if (wordTail.charCodeAt(offset + index) !== pattern[index]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      const position = wordLen - cut
      if (position === 0) return true
      const beforeIndex = offset - 1
      if (beforeIndex < 0) continue
      const before = wordTail.charCodeAt(beforeIndex)
      const wordBefore =
        (before >= 48 && before <= 57) ||
        (before >= 65 && before <= 90) ||
        (before >= 97 && before <= 122) ||
        before === 95
      if (!wordBefore) return true
    }
  }
  return false
}

/**
 * GFM 裸链接的尾部标点悬挂：其后追加的字符仍可能被吸收进 URL。
 * 落在裸链接（或其悬挂标点文本）之后的行内复用检查点不能作为稳定前缀，逐个丢弃。
 */
function pruneAutolinkCheckpoints(hints: readonly InlineReuseHint[]): InlineReuseHint[] {
  let changed = false
  const result = hints.map((hint) => {
    const checkpoints = hint.checkpoints
    let cut = checkpoints.length
    while (cut > 0 && hangsAfterAutolink(hint.nodes, checkpoints[cut - 1]!.nodeCount)) cut--
    if (cut === checkpoints.length) return hint
    changed = true
    return { ...hint, checkpoints: checkpoints.slice(0, cut) }
  })
  return changed ? result : (hints as readonly InlineReuseHint[]).slice()
}

function hangsAfterAutolink(nodes: readonly InlineNode[], nodeCount: number): boolean {
  const last = nodes[nodeCount - 1]
  if (last === undefined) return false
  if (last.type === 'autolink') return true
  if (last.type !== 'text') return false
  const value = last.value
  let index = 0
  while (index < value.length && isAutolinkHangingPunct(value.charCodeAt(index))) index++
  if (index < value.length) return false
  return nodes[nodeCount - 2]?.type === 'autolink'
}

/** 是否包含指定 ASCII 字符码点（如美元符 36），避免可选语法字面量进入基础产物。 */
function containsCharCode(chunk: string, target: number): boolean {
  for (let index = 0; index < chunk.length; index++) {
    if (chunk.charCodeAt(index) === target) return true
  }
  return false
}

/** 是否包含数学定界符字符（`$`、`\`、`]`）；按码点判断，避免可选语法字面量进入基础产物。 */
function containsMathDelimiter(chunk: string): boolean {
  for (let index = 0; index < chunk.length; index++) {
    const code = chunk.charCodeAt(index)
    if (code === 36 || code === 92 || code === 93) return true
  }
  return false
}

/**
 * 未完成行的前缀是否仍可能补全为闭合围栏。
 *
 * 跳过至多 3 列行首空白（制表符按 4 列制表位展开）后，剩余部分只有
 * 围栏字符或空白即「可能」；行首空白超过 3 列则不可能。
 */
function couldBeFenceClosing(line: string, end: number, marker: number): boolean {
  let index = 0
  let column = 0
  let indent = 0
  while (index < end) {
    const code = line.charCodeAt(index)
    if (code === 32) {
      indent++
      column++
    } else if (code === 9) {
      const width = 4 - (column & 3)
      indent += width
      column += width
    } else {
      break
    }
    if (indent > 3) return false
    index++
  }
  for (; index < end; index++) {
    const code = line.charCodeAt(index)
    if (code !== marker && code !== 32 && code !== 9) return false
  }
  return true
}

/** 与 `parseFencedCode` 一致的完整内容行取值：剥 `indent` 列行首空白。 */
function fenceLineContent(line: string, end: number, indent: number): string {
  return fencePartialContent(line, end, indent) ?? ''
}

/**
 * 未完成内容行的已确定取值；缩进边界尚未确定时返回 null（交给完整解析）。
 *
 * 遇到非空白字符即停（此时已有空白全部剥离）；整行只有空白且列数不足
 * `indent` 时无法区分缩进与内容。完整行取值（`fenceLineContent`）在无法
 * 区分时按空内容处理，与解析器的整行消费一致。
 */
function fencePartialContent(line: string, end: number, indent: number): string | null {
  if (indent === 0) return line.slice(0, end)
  const consumed = consumeIndent(line, 0, end, 0, indent, 0)
  if (consumed.start === end && consumed.column < indent) return null
  const residual = consumed.column - indent
  return (residual > 0 ? ' '.repeat(residual) : '') + line.slice(consumed.start)
}

/** 行内容是否含空格、制表符、围栏字符以外字符（即不可能是闭合围栏）。 */
function lineIsSafe(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code !== 32 && code !== 9 && code !== 96 && code !== 126) return true
  }
  return false
}

/**
 * 上一行的换行类别：行尾 ≥2 空格、尾空白含制表符、整行空白，或以反斜杠结尾
 * （硬换行）时为 2，行内快路径必须退回完整解析；否则是普通软换行，为 1。
 */
function breakKind(trail: string, blank: boolean, lastNonWS: number): 1 | 2 {
  return blank || trail.length >= 2 || trail === '\t' || (trail === '' && lastNonWS === 92) ? 2 : 1
}

/** 分片是否只含空格与制表符。 */
function isBlankChunk(chunk: string): boolean {
  for (let index = 0; index < chunk.length; index++) {
    if (!isSpaceOrTab(chunk.charCodeAt(index))) return false
  }
  return true
}

/** 去掉字符串末尾的空格与制表符；无尾随空白时返回原串。 */
function trimTrailingSpaceTab(value: string): string {
  let end = value.length
  while (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code !== 32 && code !== 9) break
    end--
  }
  return end === value.length ? value : value.slice(0, end)
}

/**
 * 表格正文行首是否已不可能被后续行内追加改写成块起始标记。
 *
 * 以竖线开头（至多 3 列缩进）或以字母/非 ASCII 开头的单元格行不会因追加
 * 退化为围栏、列表、引用等块标记；行首无竖线且以标记字符开头时交回完整解析。
 */
function isSafeTableRowLine(line: string): boolean {
  let index = 0
  while (index < line.length) {
    const code = line.charCodeAt(index)
    if (code === 32) {
      if (index >= 3) return false
      index++
      continue
    }
    if (code === 9) return false
    return code === 124 || code >= 128 || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
  }
  return false
}

/** 节点的块级子节点；叶子块没有子节点。 */
function childBlocks(node: BlockNode): readonly BlockNode[] {
  return (node as { children?: readonly BlockNode[] }).children ?? []
}

/**
 * 沿活跃右脊柱下行一层：容器类块返回最后一个子块，其余返回 undefined。
 * 各快路径按「只有容器类可继续下行」分派，用它统一收尾。
 */
function spineChild(node: MarkdownNode): BlockNode | undefined {
  switch (node.type) {
    case 'blockquote':
    case 'container':
    case 'listItem':
    case 'list': {
      const children = (node as { children: readonly BlockNode[] }).children
      return children[children.length - 1]
    }
    default:
      return undefined
  }
}

/** 递归统计一棵节点树的节点总数。 */
function countTree(node: MarkdownNode): number {
  let count = 1
  const children = (node as { children?: readonly MarkdownNode[] }).children
  if (children !== undefined) {
    for (const child of children) count += countTree(child)
  }
  return count
}

/** 从块起点截取前 `lines` 行原文（含换行）；行数不足时返回 null。 */
function takeOpeningLines(source: string, start: number, lines: number): string | null {
  let end = start
  for (let index = 0; index < lines; index++) {
    const breakIndex = source.indexOf('\n', end)
    if (breakIndex < 0) return null
    end = breakIndex + 1
  }
  return source.slice(start, end)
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
