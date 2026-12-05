import type {
  BlockNode,
  CodeBlockNode,
  HeadingLevel,
  HeadingNode,
  ParagraphNode,
  TextNode,
  ThematicBreakNode,
} from '../model'
import type { LinkDefinition } from './link-definition'
import { matchLinkDefinition } from './link-definition'
import {
  findLineBreak,
  isBlankLine,
  isSpaceOrTab,
  leadingIndent,
  lineContentEnd,
  nextLineStart,
  skipIndent,
  skipWhitespace,
  trimLineEnd,
  trimSpace,
} from './line'

export interface BlockParseOptions {
  /** 文档是否已完整结束；为 false 时末尾活跃块保持 `closed=false`。 */
  closed?: boolean
}

export interface BlockParseResult {
  nodes: BlockNode[]
  /** 按扫描顺序登记的链接引用定义，供行内阶段按当前位置取用。 */
  definitions: LinkDefinition[]
}

interface ScanState {
  source: string
  closed: boolean
  nodes: BlockNode[]
  definitions: LinkDefinition[]
  labels: Set<string>
  nextId: number
}

interface AtxHeading {
  level: HeadingLevel
  contentStart: number
  contentEnd: number
}

interface FenceOpening {
  marker: number
  size: number
  indent: number
  info: string
}

const CHAR_HASH = 35
const CHAR_BACKTICK = 96
const CHAR_TILDE = 126
const CHAR_ASTERISK = 42
const CHAR_MINUS = 45
const CHAR_UNDERSCORE = 95
const CHAR_EQUALS = 61
const CHAR_OPEN_BRACKET = 91

/**
 * 一次性扫描根级块。
 *
 * 扫描按行推进，行内只使用 `charCodeAt` 与整数偏移；每个块在闭合时
 * 才切片生成字符串，避免回溯正则与逐字符临时对象。
 */
export function parseBlocks(source: string, options: BlockParseOptions = {}): BlockParseResult {
  const state: ScanState = {
    source,
    closed: options.closed ?? true,
    nodes: [],
    definitions: [],
    labels: new Set(),
    nextId: 0,
  }
  scanRoot(state)
  return { nodes: state.nodes, definitions: state.definitions }
}

function scanRoot(state: ScanState): void {
  const source = state.source
  let start = 0
  while (start < source.length) {
    const lineBreak = findLineBreak(source, start)
    const lineEnd = lineContentEnd(source, lineBreak, start)
    const nextStart = nextLineStart(source, lineBreak)
    if (isBlankLine(source, start, lineEnd)) {
      start = nextStart
      continue
    }

    const indent = leadingIndent(source, start, lineEnd)
    if (indent >= 4) {
      start = parseIndentedCode(state, start)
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

    if (source.charCodeAt(contentStart) === CHAR_OPEN_BRACKET) {
      const match = matchLinkDefinition(source, contentStart, lineEnd)
      if (match) {
        registerDefinition(state, match.definition)
        start = match.nextStart
        continue
      }
    }

    start = parseParagraph(state, start, lineEnd, nextStart)
  }
}

function parseParagraph(
  state: ScanState,
  start: number,
  firstLineEnd: number,
  firstNextStart: number,
): number {
  const source = state.source
  let text = source.slice(skipWhitespace(source, start, firstLineEnd), firstLineEnd)
  let lineStart = firstNextStart

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      pushParagraph(state, text, true)
      return lineStart
    }

    const indent = leadingIndent(source, lineStart, lineEnd)
    const contentStart = skipWhitespace(source, lineStart, lineEnd)

    if (indent < 4) {
      const setextLevel = matchSetextUnderline(source, contentStart, lineEnd)
      if (setextLevel !== 0) {
        pushHeading(state, setextLevel, trimSpace(text), state.closed || lineBreak < source.length)
        return nextStart
      }
      if (
        matchAtxHeading(source, contentStart, lineEnd) ||
        matchFenceOpening(source, contentStart, lineEnd, indent) ||
        isThematicBreak(source, contentStart, lineEnd)
      ) {
        pushParagraph(state, text, true)
        return lineStart
      }
    }

    text += '\n' + source.slice(contentStart, lineEnd)
    lineStart = nextStart
  }

  pushParagraph(state, text, state.closed)
  return source.length
}

function parseFencedCode(state: ScanState, opening: FenceOpening, start: number): number {
  const source = state.source
  let value = ''
  let lineStart = start
  let closed = state.closed

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)
    if (isFenceClosing(source, lineStart, lineEnd, opening.marker, opening.size)) {
      closed = state.closed || lineBreak < source.length
      lineStart = nextStart
      break
    }
    const contentIndex =
      opening.indent > 0 ? skipIndent(source, lineStart, lineEnd, opening.indent) : lineStart
    value += source.slice(contentIndex, lineEnd) + '\n'
    lineStart = nextStart
  }

  pushCodeBlock(state, value, opening.info, true, closed)
  return lineStart
}

function parseIndentedCode(state: ScanState, start: number): number {
  const source = state.source
  let value = ''
  let pendingBlankLines = 0
  let lineStart = start
  let closed = state.closed

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      pendingBlankLines++
      lineStart = nextStart
      continue
    }
    if (leadingIndent(source, lineStart, lineEnd) < 4) {
      closed = true
      break
    }

    while (pendingBlankLines > 0) {
      value += '\n'
      pendingBlankLines--
    }
    const contentIndex = skipIndent(source, lineStart, lineEnd, 4)
    value += source.slice(contentIndex, lineEnd) + '\n'
    lineStart = nextStart
  }

  pushCodeBlock(state, value, '', false, closed)
  return lineStart
}

function matchAtxHeading(source: string, start: number, end: number): AtxHeading | null {
  let index = start
  let level = 0
  while (index < end && source.charCodeAt(index) === CHAR_HASH && level < 7) {
    level++
    index++
  }
  if (level === 0 || level > 6) return null
  if (index < end && !isSpaceOrTab(source.charCodeAt(index))) return null
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++

  let contentEnd = trimLineEnd(source, index, end)
  let tail = contentEnd
  while (tail > index && source.charCodeAt(tail - 1) === CHAR_HASH) tail--
  if (tail < contentEnd && (tail === index || isSpaceOrTab(source.charCodeAt(tail - 1)))) {
    contentEnd = tail
    while (contentEnd > index && isSpaceOrTab(source.charCodeAt(contentEnd - 1))) contentEnd--
  }
  return { level: level as HeadingLevel, contentStart: index, contentEnd }
}

function matchFenceOpening(
  source: string,
  start: number,
  end: number,
  indent: number,
): FenceOpening | null {
  const marker = source.charCodeAt(start)
  if (marker !== CHAR_BACKTICK && marker !== CHAR_TILDE) return null
  let index = start
  while (index < end && source.charCodeAt(index) === marker) index++
  const size = index - start
  if (size < 3) return null
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++
  const infoStart = index
  const infoEnd = trimLineEnd(source, infoStart, end)
  if (marker === CHAR_BACKTICK) {
    for (let cursor = infoStart; cursor < infoEnd; cursor++) {
      if (source.charCodeAt(cursor) === CHAR_BACKTICK) return null
    }
  }
  return { marker, size, indent, info: source.slice(infoStart, infoEnd) }
}

function isFenceClosing(
  source: string,
  start: number,
  end: number,
  marker: number,
  size: number,
): boolean {
  let index = start
  let indent = 0
  while (index < end) {
    const code = source.charCodeAt(index)
    if (code === 32) {
      indent++
    } else if (code === 9) {
      indent += 4 - (indent & 3)
    } else {
      break
    }
    if (indent > 3) return false
    index++
  }
  let count = 0
  while (index < end && source.charCodeAt(index) === marker) {
    count++
    index++
  }
  if (count < size) return false
  while (index < end) {
    if (!isSpaceOrTab(source.charCodeAt(index))) return false
    index++
  }
  return true
}

function isThematicBreak(source: string, start: number, end: number): boolean {
  let marker = 0
  let count = 0
  for (let index = start; index < end; index++) {
    const code = source.charCodeAt(index)
    if (code === 32 || code === 9) continue
    if (marker === 0) {
      if (code !== CHAR_ASTERISK && code !== CHAR_MINUS && code !== CHAR_UNDERSCORE) return false
      marker = code
    } else if (code !== marker) {
      return false
    }
    count++
  }
  return count >= 3
}

function matchSetextUnderline(source: string, start: number, end: number): HeadingLevel | 0 {
  if (start >= end) return 0
  const marker = source.charCodeAt(start)
  if (marker !== CHAR_EQUALS && marker !== CHAR_MINUS) return 0
  let index = start
  while (index < end && source.charCodeAt(index) === marker) index++
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++
  if (index < end) return 0
  return marker === CHAR_EQUALS ? 1 : 2
}

function pushHeading(state: ScanState, level: HeadingLevel, value: string, closed: boolean): void {
  const node: HeadingNode = {
    id: state.nextId++,
    version: 0,
    closed,
    type: 'heading',
    level,
    children: [],
  }
  if (value.length > 0) {
    node.children.push(createTextNode(state, value, closed))
  }
  state.nodes.push(node)
}

function pushParagraph(state: ScanState, value: string, closed: boolean): void {
  const node: ParagraphNode = {
    id: state.nextId++,
    version: 0,
    closed,
    type: 'paragraph',
    children: [],
  }
  if (value.length > 0) {
    node.children.push(createTextNode(state, value, closed))
  }
  state.nodes.push(node)
}

function pushCodeBlock(
  state: ScanState,
  value: string,
  info: string,
  fenced: boolean,
  closed: boolean,
): void {
  const node: CodeBlockNode = {
    id: state.nextId++,
    version: 0,
    closed,
    type: 'codeBlock',
    value,
    info,
    fenced,
  }
  state.nodes.push(node)
}

function pushThematicBreak(state: ScanState, closed: boolean): void {
  const node: ThematicBreakNode = {
    id: state.nextId++,
    version: 0,
    closed,
    type: 'thematicBreak',
  }
  state.nodes.push(node)
}

function createTextNode(state: ScanState, value: string, closed: boolean): TextNode {
  return {
    id: state.nextId++,
    version: 0,
    closed,
    type: 'text',
    value,
  }
}

function registerDefinition(state: ScanState, definition: LinkDefinition): void {
  if (state.labels.has(definition.label)) return
  state.labels.add(definition.label)
  state.definitions.push(definition)
}
