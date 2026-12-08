import type { BlockNode, DecodeEntity, InlineUnclosedPolicy } from '../model'
import type { BlockResume } from './block-bounds'
import type { InlineExtension, ParserExtension } from './extension'
import { createInlineSpecials } from './special'
import type { LinkDefinition } from './link-definition'
import type { InlineReuseHint } from './reuse'

/** 跨递归层级共享的解析状态。 */
export interface ParseContext {
  nextId: number
  /** 已登记的链接引用定义，按标签索引；同标签保留首次定义。 */
  definitions: Map<string, LinkDefinition>
  /** 按登记顺序排列的定义；包含调用方预置的前缀定义。 */
  definitionOrder: LinkDefinition[]
  /** 与 `definitionOrder` 平行，记录登记时已完成的顶层块数量。 */
  definitionOwners: number[]
  /** 当前正在解析的顶层块完成后将拥有的块数量，供嵌套定义归属。 */
  definitionOwner: number
  /** 是否记录流式调度所需的顶层块起点与定义归属。 */
  trackStreamState: boolean
  decodeEntity: DecodeEntity | null
  /** 已启用的可选语法扩展。 */
  extensions: readonly ParserExtension[]
  /** 已启用扩展中的行内匹配器，避免每次行内扫描重复筛选。 */
  inlineExtensions: readonly InlineExtension[]
  /** 核心语法与扩展触发字符合并后的行内扫描查找表。 */
  inlineSpecials: Uint8Array
  /** 扩展自身语法的触发字符表；扫描确认候选失败时判断是否仍需停下尝试。 */
  inlineTriggers: Uint8Array
  /** 扩展候选触发字符表；命中时由 `inlineCandidates` 确认。 */
  inlineCandidateSpecials: Uint8Array
  /** 声明了 `checkCandidate` 的行内扩展，按注册顺序排列；空表时无候选确认。 */
  inlineCandidates: readonly InlineExtension[]
  /** 需要在核心特殊停点处跨停点确认候选的字符表。 */
  inlineAheadSpecials: Uint8Array
  /** 声明了 `checkAhead` 的行内扩展，按注册顺序排列。 */
  inlineAheadExtensions: readonly InlineExtension[]
  /** 各扩展 `match` 可能命中的起始字符合并表；命中为 0 的停点直接跳过匹配。 */
  inlineMatchable: Uint8Array
  /** 是否存在无法用触发字符/候选位置快速跳过的行内扩展。 */
  inlineUnrestricted: boolean
  /** 行内未闭合语法策略；块闭合后仍按同一策略解释未闭合语法。 */
  inlineUnclosed: InlineUnclosedPolicy
  /** 流式解析中，失败匹配后仍可能开启构造的字符查找表；非流式为 null。 */
  inlineReuseOpeners: Uint8Array | null
  /** 存在无法按字符预判的候选扩展，任何扩展匹配失败都视为可能开启构造。 */
  inlineReuseUnrestricted: boolean
  /** 上一次流式解析各叶子节点的行内复用提示，按叶子顺序排列。 */
  inlineReuse: readonly InlineReuseHint[] | null
  /** 当前叶子在复用提示序列中的位置。 */
  inlineReuseIndex: number
  /** 本次解析各叶子节点的行内复用提示，供下一次解析续接。 */
  capturedInlineReuse: InlineReuseHint[] | null
}

/** 在单层块扫描中记录是否有空行分隔了两个直接子块。 */
export interface LooseTracker {
  loose: boolean
}

export type ScanBlocks = (
  context: ParseContext,
  source: string,
  closed: boolean,
  nodes: BlockNode[],
  loose?: LooseTracker | null,
  lazyStarts?: Set<number> | null,
  lineBases?: Map<number, number> | null,
  resume?: (BlockResume & { at: number }) | null,
) => number[]

/** 单层块扫描状态。 */
export interface ScanState {
  context: ParseContext
  source: string
  closed: boolean
  nodes: BlockNode[]
  /** 递归扫描入口，供块级扩展解析内部块。 */
  scan: ScanBlocks
  loose: LooseTracker | null
  /** 已输出节点后是否又遇到空行，用于松列表判定。 */
  sawBlank: boolean
  /** 上个子块是否消费了尾部空行，需在父级判定为空行分隔。 */
  consumedBlank: boolean
  /** 当前源码各逻辑行的绝对列基线，用于制表符按原始列展开。 */
  lineBases: Map<number, number> | null
  /** 由外层容器惰性续行而来的行起点；这些行不能按 Setext 下划线解释。 */
  lazyStarts: Set<number> | null
  /** 是否为根级扫描；根级负责顶层块的定义归属记账。 */
  root: boolean
  /** 本层各子块首行起点，与 `nodes` 平行；扫描结束时随返回值交出。 */
  childStarts: number[]
  /** 续解析提示；仅根层扫描可能携带，嵌套扫描一律为 null。 */
  resume: BlockResume | null
  /** 提示目标块在本层源码中的行起点；越过该位置仍未消费的提示会被丢弃。 */
  resumeAt: number
  /**
   * 子流程返回「已扫描过的行起点」前挂入的行界，供本层循环头免重复扫描；
   * 行起点与本层当前行不一致时忽略。子流程各自写入，本层独占消费。
   */
  scannedLine: { start: number; lineBreak: number; lineEnd: number; nextStart: number } | null
}

/** 取某行逻辑 0 列对应的文档绝对列；根级文档为 0。 */
export function baseAt(state: ScanState, lineStart: number): number {
  return state.lineBases?.get(lineStart) ?? 0
}

/** 把已扫描行的行界挂回本层状态，本层循环头按行起点校验后复用，免重复扫描。 */
export function stashScannedLine(
  state: ScanState,
  start: number,
  lineBreak: number,
  lineEnd: number,
  nextStart: number,
): void {
  state.scannedLine = { start, lineBreak, lineEnd, nextStart }
}

/** 有扩展未声明 `matchTriggers` 时的保守查找表：任意停点都尝试匹配。 */
const ALL_MATCHABLE = new Uint8Array(128).fill(1)

/** 复用流式解析上下文：只重置每次解析都会变化的状态，保留扩展查找表。 */
export function resetContext(
  context: ParseContext,
  inlineReuse: readonly InlineReuseHint[] | null,
  trackStreamState: boolean,
): void {
  context.nextId = 0
  context.definitions.clear()
  context.definitionOrder.length = 0
  context.definitionOwners.length = 0
  context.definitionOwner = 0
  context.trackStreamState = trackStreamState
  context.inlineReuse = inlineReuse
  context.inlineReuseIndex = 0
  context.capturedInlineReuse = trackStreamState ? [] : null
}

export function createContext(
  decodeEntity: DecodeEntity | null = null,
  extensions: readonly ParserExtension[] = [],
  inlineUnclosed: InlineUnclosedPolicy = 'literal',
  trackStreamState = false,
  inlineReuse: readonly InlineReuseHint[] | null = null,
): ParseContext {
  const inlineExtensions: InlineExtension[] = []
  const inlineCandidates: InlineExtension[] = []
  const inlineAheadExtensions: InlineExtension[] = []
  const inlineTriggers = new Uint8Array(128)
  const candidateSpecials = new Uint8Array(128)
  const aheadSpecials = new Uint8Array(128)
  const inlineMatchable = new Uint8Array(128)
  let matchableUnrestricted = false
  const reuseOpeners = trackStreamState ? new Uint8Array(128) : null
  let inlineUnrestricted = false
  let reuseUnrestricted = false
  for (const extension of extensions) {
    if (extension.inline === undefined) continue
    const inline = extension.inline
    inlineExtensions.push(inline)
    const triggers = inline.triggers
    const hasTriggers = triggers !== undefined && triggers.length > 0
    const candidates = inline.candidateTriggers
    const hasCandidates = candidates !== undefined && candidates.length > 0 && inline.checkCandidate !== undefined
    const ahead = inline.aheadTriggers
    const hasAhead = ahead !== undefined && ahead.length > 0 && inline.checkAhead !== undefined
    if (hasTriggers) {
      for (let index = 0; index < triggers!.length; index++) {
        const code = triggers!.charCodeAt(index)
        if (code < 128) inlineTriggers[code] = 1
        else inlineUnrestricted = true
      }
    }
    if (hasCandidates) {
      inlineCandidates.push(inline)
      for (let index = 0; index < candidates!.length; index++) {
        const code = candidates!.charCodeAt(index)
        if (code < 128) candidateSpecials[code] = 1
        else inlineUnrestricted = true
      }
    }
    if (hasAhead) {
      inlineAheadExtensions.push(inline)
      for (let index = 0; index < ahead!.length; index++) {
        const code = ahead!.charCodeAt(index)
        if (code < 128) aheadSpecials[code] = 1
      }
    }
    const matchTriggers = inline.matchTriggers
    if (matchTriggers === undefined) {
      matchableUnrestricted = true
    } else {
      for (let index = 0; index < matchTriggers.length; index++) {
        const code = matchTriggers.charCodeAt(index)
        if (code < 128) inlineMatchable[code] = 1
        else matchableUnrestricted = true
      }
    }
    if (!hasTriggers && !hasCandidates) inlineUnrestricted = true
    if (reuseOpeners === null) continue
    const openers = inline.reuseOpeners
    if (openers !== undefined) {
      for (let index = 0; index < openers.length; index++) {
        const code = openers.charCodeAt(index)
        if (code < 128) reuseOpeners[code] = 1
      }
      continue
    }
    if (triggers === undefined) {
      reuseUnrestricted = true
      continue
    }
    for (let index = 0; index < triggers.length; index++) {
      const code = triggers.charCodeAt(index)
      if (code < 128) reuseOpeners[code] = 1
    }
  }
  return {
    nextId: 0,
    definitions: new Map(),
    definitionOrder: [],
    definitionOwners: [],
    definitionOwner: 0,
    trackStreamState,
    decodeEntity,
    extensions,
    inlineExtensions,
    inlineSpecials: createInlineSpecials(inlineTriggers, candidateSpecials),
    inlineTriggers,
    inlineCandidateSpecials: candidateSpecials,
    inlineCandidates,
    inlineAheadSpecials: aheadSpecials,
    inlineAheadExtensions,
    inlineMatchable: matchableUnrestricted ? ALL_MATCHABLE : inlineMatchable,
    inlineUnrestricted,
    inlineUnclosed,
    inlineReuseOpeners: reuseOpeners,
    inlineReuseUnrestricted: reuseUnrestricted,
    inlineReuse,
    inlineReuseIndex: 0,
    capturedInlineReuse: trackStreamState ? [] : null,
  }
}
