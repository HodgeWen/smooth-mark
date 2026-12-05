import type { BlockNode, DecodeEntity } from '../model'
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
  leadingIndent,
  lineContentEnd,
  nextLineStart,
  skipIndent,
} from './line'
import {
  isThematicBreak,
  matchAtxHeading,
  matchBlockquoteMarker,
  matchFenceOpening,
  matchListMarker,
} from './marker'
import { createContext } from './state'
import { baseAt } from './state'
import type { ScanState } from './state'

export interface BlockParseOptions {
  /** 文档是否已完整结束；为 false 时末尾活跃块保持 `closed=false`。 */
  closed?: boolean
  /** 内置命名实体未命中时的外部解码钩子。 */
  decodeEntity?: DecodeEntity
}

export interface BlockParseResult {
  nodes: BlockNode[]
  /** 按扫描顺序登记的链接引用定义，供行内阶段按当前位置取用。 */
  definitions: LinkDefinition[]
}

/**
 * 一次性扫描块结构。
 *
 * 根级与容器内容共用同一套行扫描；每个块在闭合时才切片生成字符串，
 * 容器通过剥离前缀后递归复用扫描器完成嵌套。
 */
export function parseBlocks(source: string, options: BlockParseOptions = {}): BlockParseResult {
  const context = createContext(options.decodeEntity)
  const nodes: BlockNode[] = []
  scanBlocks(context, source, options.closed ?? true, nodes)
  return { nodes, definitions: [...context.definitions.values()] }
}

function scanBlocks(
  context: ScanState['context'],
  source: string,
  closed: boolean,
  nodes: BlockNode[],
  loose: ScanState['loose'] = null,
  lazyStarts: Set<number> | null = null,
  lineBases: Map<number, number> | null = null,
): void {
  const state: ScanState = {
    context,
    source,
    closed,
    nodes,
    loose,
    sawBlank: false,
    consumedBlank: false,
    lineBases,
    lazyStarts,
  }
  scanLevel(state)
}

function scanLevel(state: ScanState): void {
  const source = state.source
  let start = 0
  while (start < source.length) {
    const lineBreak = findLineBreak(source, start)
    const lineEnd = lineContentEnd(source, lineBreak, start)
    const nextStart = nextLineStart(source, lineBreak)
    if (isBlankLine(source, start, lineEnd)) {
      if (state.nodes.length > 0) state.sawBlank = true
      start = nextStart
      continue
    }

    if (state.sawBlank) {
      if (state.loose) state.loose.loose = true
      state.sawBlank = false
    }

    const indent = leadingIndent(source, start, lineEnd, baseAt(state, start))
    if (indent >= 4) {
      start = parseIndentedCode(state, start)
      markConsumedBlank(state)
      continue
    }

    const contentStart = skipIndent(source, start, lineEnd, 3)
    // 未换行的末行仍可能被后续分片改写，流式状态下保持活跃。
    const lineClosed = state.closed || lineBreak < source.length
    const heading = matchAtxHeading(source, contentStart, lineEnd)
    if (heading) {
      pushHeading(
        state,
        heading.level,
        source.slice(heading.contentStart, heading.contentEnd),
        lineClosed,
      )
      start = nextStart
      continue
    }

    const fence = matchFenceOpening(source, contentStart, lineEnd, indent)
    if (fence) {
      start = parseFencedCode(state, fence, nextStart)
      continue
    }

    if (isThematicBreak(source, contentStart, lineEnd)) {
      pushThematicBreak(state, lineClosed)
      start = nextStart
      continue
    }

    if (
      matchBlockquoteMarker(source, contentStart, lineEnd, indent, baseAt(state, start)) !== null
    ) {
      start = parseBlockquote(state, start, scanBlocks)
      continue
    }

    const listMarker = matchListMarker(source, contentStart, lineEnd, indent, baseAt(state, start))
    if (listMarker) {
      start = parseList(state, start, listMarker, scanBlocks)
      markConsumedBlank(state)
      continue
    }

    if (source.charCodeAt(contentStart) === 91) {
      const match = matchLinkDefinition(source, contentStart, state.context.decodeEntity)
      if (match) {
        registerDefinition(state, match.definition)
        start = match.nextStart
        continue
      }
    }

    start = parseParagraph(state, start, lineEnd, nextStart)
  }
}

/** 子块消费掉的尾部空行提升为父级的空行分隔信号。 */
function markConsumedBlank(state: ScanState): void {
  if (!state.consumedBlank) return
  state.consumedBlank = false
  if (state.nodes.length > 0) state.sawBlank = true
}
