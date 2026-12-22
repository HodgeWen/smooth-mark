import type { BlockNode, DecodeEntity, InlineUnclosedPolicy, ParserExtension } from '../model'
import type { BlockResume } from './block-bounds'
import type { InlineExtension, InternalParserExtension } from './extension'
import type { LinkDefinition } from './link-definition'
import type { InlineReuseHint } from './reuse'

/**
 * 行内扫描字符合并表的位标记：一个停点的各类判定共用一张查找表。
 * 位值也承担优先级语义：低位判定先于高位判定。
 */
/** 停点：核心语法字符 ∪ 扩展触发字符 ∪ 扩展候选字符。 */
export const CODE_SPECIAL = 1
/** 候选确认字符：命中时由 `inlineCandidates` 逐个确认。 */
export const CODE_CANDIDATE = 2
/** 核心特殊停点处需跨停点确认候选的字符。 */
export const CODE_AHEAD = 4
/** 扩展自身语法的触发字符：候选确认失败后仍需停下的判定。 */
export const CODE_TRIGGER = 8
/** 扩展 `match` 可能命中的起始字符：命中为 0 的停点直接跳过匹配。 */
export const CODE_MATCHABLE = 16
/** 流式解析中失败匹配后仍可能开启构造的字符；仅流式上下文登记。 */
export const CODE_REUSE_OPENER = 32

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
  extensions: readonly InternalParserExtension[]
  /** 已启用扩展中的行内匹配器，避免每次行内扫描重复筛选。 */
  inlineExtensions: readonly InlineExtension[]
  /** 核心语法与各扩展声明的触发/候选/匹配字符按位合并的行内扫描查找表。 */
  inlineCodes: Uint8Array
  /** 声明了 `checkCandidate` 的行内扩展，按注册顺序排列；空表时无候选确认。 */
  inlineCandidates: readonly InlineExtension[]
  /** 声明了 `checkAhead` 的行内扩展，按注册顺序排列。 */
  inlineAheadExtensions: readonly InlineExtension[]
  /** 是否存在无法用触发字符/候选位置快速跳过的行内扩展。 */
  inlineUnrestricted: boolean
  /** 行内未闭合语法策略；块闭合后仍按同一策略解释未闭合语法。 */
  inlineUnclosed: InlineUnclosedPolicy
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
   * 使用标量字段避免临时对象分配，`scannedStart < 0` 表示无效。
   */
  scannedStart: number
  scannedBreak: number
  scannedEnd: number
  scannedNext: number
  /** 首个 `triggerAnywhere` 单字符块级扩展在本层源码中的下一个命中位置。 */
  anywhereNext: number
  anywhereChar: string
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
  state.scannedStart = start
  state.scannedBreak = lineBreak
  state.scannedEnd = lineEnd
  state.scannedNext = nextStart
}

/** 行内扫描必须逐字符处理的核心语法字符。 */
const INLINE_SPECIAL_CODES = [
  10, // LF
  33, // !
  38, // &
  42, // *
  60, // <
  91, // [
  92, // backslash
  95, // _
  96, // backtick
]

/** 把字符集的位标记并入 ASCII 查找表；非 ASCII 字符无法入表时交给回调置全局标记。 */
function fillCharTable(
  chars: string,
  table: Uint8Array,
  bits: number,
  onNonAscii: () => void,
): void {
  for (let index = 0; index < chars.length; index++) {
    const code = chars.charCodeAt(index)
    if (code < 128) table[code] |= bits
    else onNonAscii()
  }
}

const ignoreNonAscii = (): void => {}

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
  const internalExtensions = extensions as unknown as readonly InternalParserExtension[]
  const inlineExtensions: InlineExtension[] = []
  const inlineCandidates: InlineExtension[] = []
  const inlineAheadExtensions: InlineExtension[] = []
  const inlineCodes = new Uint8Array(128)
  for (const code of INLINE_SPECIAL_CODES) inlineCodes[code] |= CODE_SPECIAL
  let matchableUnrestricted = false
  let inlineUnrestricted = false
  let reuseUnrestricted = false
  for (const extension of internalExtensions) {
    if (extension.inline === undefined) continue
    const inline = extension.inline
    inlineExtensions.push(inline)
    const triggers = inline.triggers
    const hasTriggers = triggers !== undefined && triggers.length > 0
    const candidates = inline.candidateTriggers
    const hasCandidates =
      candidates !== undefined && candidates.length > 0 && inline.checkCandidate !== undefined
    const ahead = inline.aheadTriggers
    const hasAhead = ahead !== undefined && ahead.length > 0 && inline.checkAhead !== undefined
    if (hasTriggers) {
      fillCharTable(triggers!, inlineCodes, CODE_SPECIAL | CODE_TRIGGER, () => {
        inlineUnrestricted = true
      })
    }
    if (hasCandidates) {
      inlineCandidates.push(inline)
      fillCharTable(candidates!, inlineCodes, CODE_SPECIAL | CODE_CANDIDATE, () => {
        inlineUnrestricted = true
      })
    }
    if (hasAhead) {
      inlineAheadExtensions.push(inline)
      fillCharTable(ahead!, inlineCodes, CODE_AHEAD, ignoreNonAscii)
    }
    const matchTriggers = inline.matchTriggers
    if (matchTriggers === undefined) {
      matchableUnrestricted = true
    } else {
      fillCharTable(matchTriggers, inlineCodes, CODE_MATCHABLE, () => {
        matchableUnrestricted = true
      })
    }
    if (!hasTriggers && !hasCandidates) inlineUnrestricted = true
    if (!trackStreamState) continue
    const openers = inline.reuseOpeners
    if (openers !== undefined) {
      fillCharTable(openers, inlineCodes, CODE_REUSE_OPENER, ignoreNonAscii)
      continue
    }
    if (triggers === undefined) {
      reuseUnrestricted = true
      continue
    }
    fillCharTable(triggers, inlineCodes, CODE_REUSE_OPENER, ignoreNonAscii)
  }
  if (matchableUnrestricted) {
    // 未声明 matchTriggers 或其含非 ASCII 字符时保守地给全部 ASCII 字符补命中位：
    // 任意停点都尝试匹配（与旧实现的全表语义一致）。
    for (let code = 0; code < 128; code++) inlineCodes[code] |= CODE_MATCHABLE
  }
  return {
    nextId: 0,
    definitions: new Map(),
    definitionOrder: [],
    definitionOwners: [],
    definitionOwner: 0,
    trackStreamState,
    decodeEntity,
    extensions: internalExtensions,
    inlineExtensions,
    inlineCodes: inlineCodes,
    inlineCandidates,
    inlineAheadExtensions,
    inlineUnrestricted,
    inlineUnclosed,
    inlineReuseUnrestricted: reuseUnrestricted,
    inlineReuse,
    inlineReuseIndex: 0,
    capturedInlineReuse: trackStreamState ? [] : null,
  }
}
