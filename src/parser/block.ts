import type { BlockNode, DecodeEntity, InlineUnclosedPolicy } from '../model'
import type { BlockResume } from './block-bounds'
import { matchBlockExtension } from './extension'
import type { ParserExtension } from './extension'
import type { LinkDefinition } from './link-definition'
import { matchLinkDefinition } from './link-definition'
import { parseBlockquote, parseList } from './container'
import {
  parseFencedCode,
  parseIndentedCode,
  parseParagraph,
  pushHeading,
  pushThematicBreak,
  registerDefinition,
} from './leaf'
import {
  findLineBreak,
  isBlankLine,
  lineContentEnd,
  measureIndent,
  nextLineStart,
} from './line'
import {
  isThematicBreak,
  matchAtxHeading,
  matchBlockquoteMarker,
  matchFenceOpening,
  matchListMarker,
} from './marker'
import { baseAt, createContext, resetContext } from './state'
import type { ParseContext, ScanState } from './state'
import type { InlineReuseHint } from './reuse'

export interface BlockParseOptions {
  /** 文档是否已完整结束；为 false 时末尾活跃块保持 `closed=false`。 */
  closed?: boolean
  /** 内置命名实体未命中时的外部解码钩子。 */
  decodeEntity?: DecodeEntity
  /** 本次解析前已登记的前缀定义；同标签仍以先出现者为准。 */
  definitions?: readonly LinkDefinition[]
  /** 已启用的可选语法扩展。 */
  extensions?: readonly ParserExtension[]
  /** 行内未闭合语法策略；默认 `literal`。 */
  inlineUnclosed?: InlineUnclosedPolicy
  /** 是否记录流式调度所需的顶层块起点与定义归属；默认 false。 */
  streamState?: boolean
  /**
   * 续解析提示：只重解析活跃容器块末尾的窗口子块，之前的子块直接复用旧节点。
   * `at` 是被续解析的块在本次解析源码中的行起点。
   */
  resume?: BlockResume & { at: number }
  /** 上一次流式解析各叶子节点的行内复用提示。 */
  inlineReuse?: readonly InlineReuseHint[] | null
  /** 复用流式解析上下文；仅流式引擎传入。 */
  context?: ParseContext
}

export interface BlockParseResult {
  nodes: BlockNode[]
  /** 按扫描顺序登记的链接引用定义，供行内阶段按当前位置取用。 */
  definitions: LinkDefinition[]
  /** 与 `definitions` 平行，记录每条定义登记时已完成的顶层块数量。 */
  definitionOwners: number[]
  /** 顶层各块在输入中的起始偏移，与 `nodes` 一一对应。 */
  starts: number[]
  /** 各叶子节点的行内复用提示；非流式解析为空数组。 */
  inlineReuse: InlineReuseHint[]
}

/**
 * 一次性扫描块结构。
 *
 * 根级与容器内容共用同一套行扫描；每个块在闭合时才切片生成字符串，
 * 容器通过剥离前缀后递归复用扫描器完成嵌套。
 */
export function parseBlocks(source: string, options: BlockParseOptions = {}): BlockParseResult {
  const streamState = options.streamState ?? false
  const inlineReuse = streamState ? (options.inlineReuse ?? null) : null
  let context: ParseContext
  let ownsDefaultContext = false
  if (options.context !== undefined) {
    context = options.context
  } else {
    const reused = takeDefaultContext(options, streamState)
    if (reused !== null) {
      context = reused
      ownsDefaultContext = true
    } else {
      context = createContext(
        options.decodeEntity,
        options.extensions,
        options.inlineUnclosed,
        streamState,
        inlineReuse,
      )
    }
  }
  resetContext(context, inlineReuse, streamState)
  if (options.definitions) {
    for (const definition of options.definitions) {
      if (context.definitions.has(definition.label)) continue
      context.definitions.set(definition.label, definition)
      context.definitionOrder.push(definition)
      if (streamState) context.definitionOwners.push(0)
    }
  }
  const nodes: BlockNode[] = []
  const starts = scanBlocks(
    context,
    source,
    options.closed ?? true,
    nodes,
    null,
    null,
    null,
    options.resume ?? null,
    true,
  )
  // 正常完成即释放占用标记；异常路径保持占用，后续调用退回新建上下文。
  if (ownsDefaultContext) defaultContextBusy = false
  return {
    nodes,
    definitions: context.definitionOrder,
    definitionOwners: context.definitionOwners,
    starts,
    inlineReuse: context.capturedInlineReuse ?? [],
  }
}

/**
 * 默认上下文按解析选项身份复用：扩展查找表只随选项变化重建一次。
 *
 * 解析是同步的，复用要求上下文当前空闲：重入（如 `decodeEntity` 钩子内再调用
 * 解析）或选项变化时新建独立上下文，绝不共享正在使用中的对象。
 */
interface DefaultContextCache {
  decodeEntity: DecodeEntity | null
  extensions: readonly ParserExtension[]
  inlineUnclosed: InlineUnclosedPolicy
  streamState: boolean
  context: ParseContext
}

let defaultContextCache: DefaultContextCache | null = null
let defaultContextBusy = false

/** `extensions` 缺省时的归一化空表：避免每次调用产生新数组令缓存恒不命中。 */
const NO_EXTENSIONS: readonly ParserExtension[] = []

function takeDefaultContext(options: BlockParseOptions, streamState: boolean): ParseContext | null {
  if (defaultContextBusy) return null
  const decodeEntity = options.decodeEntity ?? null
  const extensions = options.extensions ?? NO_EXTENSIONS
  const inlineUnclosed = options.inlineUnclosed ?? 'literal'
  const cached = defaultContextCache
  if (
    cached !== null &&
    cached.decodeEntity === decodeEntity &&
    cached.extensions === extensions &&
    cached.inlineUnclosed === inlineUnclosed &&
    cached.streamState === streamState
  ) {
    defaultContextBusy = true
    return cached.context
  }
  const context = createContext(
    decodeEntity,
    extensions,
    inlineUnclosed,
    streamState,
    streamState ? (options.inlineReuse ?? null) : null,
  )
  defaultContextCache = { decodeEntity, extensions, inlineUnclosed, streamState, context }
  defaultContextBusy = true
  return context
}

function scanBlocks(
  context: ScanState['context'],
  source: string,
  closed: boolean,
  nodes: BlockNode[],
  loose: ScanState['loose'] = null,
  lazyStarts: Set<number> | null = null,
  lineBases: Map<number, number> | null = null,
  resume: (BlockResume & { at: number }) | null = null,
  root = false,
): number[] {
  const state: ScanState = {
    context,
    source,
    closed,
    nodes,
    scan: scanBlocks,
    loose,
    sawBlank: false,
    consumedBlank: false,
    lineBases,
    lazyStarts,
    root,
    childStarts: [],
    resume,
    resumeAt: resume === null ? 0 : resume.at,
    scannedLine: null,
  }
  scanLevel(state)
  return state.childStarts
}

function scanLevel(state: ScanState): void {
  const source = state.source
  const hasExtensions = state.context.extensions.length > 0
  let start = 0
  while (start < source.length) {
    // 越过提示目标位置仍未被消费的提示已过期，丢弃以免被后续块误用。
    if (state.resume !== null && start > state.resumeAt) state.resume = null
    // 子流程返回的行起点若带回了行界，直接复用，免去对该行的重复扫描。
    let lineBreak: number
    let lineEnd: number
    let nextStart: number
    const cached = state.scannedLine
    if (cached !== null && cached.start === start) {
      lineBreak = cached.lineBreak
      lineEnd = cached.lineEnd
      nextStart = cached.nextStart
      state.scannedLine = null
    } else {
      lineBreak = findLineBreak(source, start)
      lineEnd = lineContentEnd(source, lineBreak, start)
      nextStart = nextLineStart(source, lineBreak)
    }
    if (isBlankLine(source, start, lineEnd)) {
      if (state.nodes.length > 0) state.sawBlank = true
      start = nextStart
      continue
    }

    if (state.sawBlank) {
      if (state.loose) state.loose.loose = true
      state.sawBlank = false
    }

    const lineBase = baseAt(state, start)
    const { indent, contentStart } = measureIndent(source, start, lineEnd, lineBase)
    if (indent >= 4) {
      beginBlock(state, start)
      start = parseIndentedCode(state, start)
      markConsumedBlank(state)
      continue
    }

    // 未换行的末行仍可能被后续分片改写，流式状态下保持活跃。
    const lineClosed = state.closed || lineBreak < source.length
    const first = source.charCodeAt(contentStart)

    // 按行首字符只尝试可能命中的块起始，避免普通段落行遍历全部匹配器。
    if (first === 35) {
      const heading = matchAtxHeading(source, contentStart, lineEnd)
      if (heading) {
        beginBlock(state, start)
        pushHeading(
          state,
          heading.level,
          source.slice(heading.contentStart, heading.contentEnd),
          lineClosed,
        )
        start = nextStart
        continue
      }
    } else if (first === 96 || first === 126) {
      const fence = matchFenceOpening(source, contentStart, lineEnd, indent)
      if (fence) {
        beginBlock(state, start)
        start = parseFencedCode(state, fence, nextStart)
        continue
      }
    } else if (first === 42 || first === 45 || first === 95) {
      if (isThematicBreak(source, contentStart, lineEnd)) {
        beginBlock(state, start)
        pushThematicBreak(state, lineClosed)
        start = nextStart
        continue
      }
      if (first !== 95) {
        const listMarker = matchListMarker(
          source,
          contentStart,
          lineEnd,
          indent,
          lineBase,
        )
        if (listMarker) {
          beginBlock(state, start)
          start = parseList(state, start, listMarker, scanBlocks)
          markConsumedBlank(state)
          continue
        }
      }
    } else if (first === 43) {
      const listMarker = matchListMarker(
        source,
        contentStart,
        lineEnd,
        indent,
        lineBase,
      )
      if (listMarker) {
        beginBlock(state, start)
        start = parseList(state, start, listMarker, scanBlocks)
        markConsumedBlank(state)
        continue
      }
    } else if (first === 62) {
      if (matchBlockquoteMarker(source, contentStart, lineEnd, indent, lineBase) !== null) {
        beginBlock(state, start)
        start = parseBlockquote(state, start, scanBlocks)
        continue
      }
    } else if (first >= 48 && first <= 57) {
      const listMarker = matchListMarker(
        source,
        contentStart,
        lineEnd,
        indent,
        lineBase,
      )
      if (listMarker) {
        beginBlock(state, start)
        start = parseList(state, start, listMarker, scanBlocks)
        markConsumedBlank(state)
        continue
      }
    }

    if (hasExtensions) {
      const extension = matchBlockExtension(state, contentStart, lineEnd, nextStart)
      if (extension !== null) {
        beginBlock(state, start)
        start = extension.parse(state, contentStart, lineEnd, nextStart)
        continue
      }
    }

    if (source.charCodeAt(contentStart) === 91) {
      const match = matchLinkDefinition(source, contentStart, state.context.decodeEntity)
      if (match) {
        if (state.root) state.context.definitionOwner = state.nodes.length
        registerDefinition(state, match.definition)
        start = match.nextStart
        continue
      }
    }

    beginBlock(state, start)
    start = parseParagraph(state, start, lineEnd, nextStart)
  }
}

/** 记录本层子块起点；根级另外标记块内定义的归属，嵌套扫描沿用外层归属。 */
function beginBlock(state: ScanState, start: number): void {
  if (state.root && state.context.trackStreamState) {
    state.context.definitionOwner = state.nodes.length + 1
  }
  state.childStarts.push(start)
}

/** 子块消费掉的尾部空行提升为父级的空行分隔信号。 */
function markConsumedBlank(state: ScanState): void {
  if (!state.consumedBlank) return
  state.consumedBlank = false
  if (state.nodes.length > 0) state.sawBlank = true
}
