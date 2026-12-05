import type {
  BreakNode,
  CodeSpanNode,
  EmphasisNode,
  InlineNode,
  StrongNode,
  TextNode,
} from '../model'
import { matchEntity } from './entity'
import type { ParseContext } from './state'

export interface InlineParseOptions {
  /** 所属块是否已闭合；未闭合块的行内节点同样保持 `closed=false`。 */
  closed?: boolean
}

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_SPACE = 32
const CHAR_AMPERSAND = 38
const CHAR_ASTERISK = 42
const CHAR_BACKSLASH = 92
const CHAR_BACKTICK = 96
const CHAR_UNDERSCORE = 95

/** 非 ASCII 字符的空白/标点判定；定界符边界才会走到这里。 */
const UNICODE_WHITESPACE = /^\s$/u
const UNICODE_PUNCTUATION_OR_SYMBOL = /^[\p{P}\p{S}]$/u

interface DelimiterRun {
  /** 42 (`*`) 或 95 (`_`)。 */
  char: number
  /** 尚未消费的定界符数量。 */
  length: number
  /** 原始连续定界符数量，用于 CommonMark 的 3 倍数规则。 */
  originalLength: number
  canOpen: boolean
  canClose: boolean
  /** 对应文本节点，未匹配部分最终按字面量保留。 */
  node: TextNode
  prev: DelimiterRun | null
  next: DelimiterRun | null
}

interface CodeSpanBounds {
  contentStart: number
  contentEnd: number
  end: number
}

/**
 * 单遍扫描块内原始文本，产出合并后的行内节点。
 *
 * 强调采用 CommonMark 定界符栈与左右侧判定；未匹配的定界符按字面文本保留。
 * 引用定义从 `context.definitions` 取用，供后续链接阶段使用。
 */
export function parseInline(
  source: string,
  context: ParseContext,
  options: InlineParseOptions = {},
): InlineNode[] {
  const closed = options.closed ?? true
  const nodes: InlineNode[] = []
  const length = source.length
  let buffer = ''
  let index = 0
  let tail: DelimiterRun | null = null
  /** 当前文本缓冲末尾连续的源码字面空格/制表符数量，块尾只修剪这些字符。 */
  let trailingLiteralWhitespace = 0

  const flushText = (): void => {
    if (buffer.length === 0) return
    nodes.push(createTextNode(context, buffer, closed))
    buffer = ''
    trailingLiteralWhitespace = 0
  }

  while (index < length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_BACKTICK) {
      const span = matchCodeSpan(source, index)
      if (span === null) {
        const runEnd = scanBacktickRun(source, index)
        buffer += source.slice(index, runEnd)
        trailingLiteralWhitespace = 0
        index = runEnd
        continue
      }
      flushText()
      nodes.push(createCodeSpanNode(context, codeSpanValue(source, span), closed))
      index = span.end
      continue
    }

    if (code === CHAR_BACKSLASH) {
      const next = index + 1
      if (next < length && source.charCodeAt(next) === CHAR_LF) {
        flushText()
        nodes.push(createBreakNode(context, closed))
        index = next + 1
        continue
      }
      if (next < length && isAsciiPunctuation(source.charCodeAt(next))) {
        buffer += source[next]
        trailingLiteralWhitespace = 0
        index = next + 1
        continue
      }
      buffer += '\\'
      trailingLiteralWhitespace = 0
      index++
      continue
    }

    if (code === CHAR_AMPERSAND) {
      const entity = matchEntity(source, index, context.decodeEntity)
      if (entity !== null) {
        buffer += entity.value
        trailingLiteralWhitespace = 0
        index = entity.end
        continue
      }
      buffer += '&'
      trailingLiteralWhitespace = 0
      index++
      continue
    }

    if (code === CHAR_ASTERISK || code === CHAR_UNDERSCORE) {
      const runEnd = scanDelimiterRun(source, index, code)
      flushText()
      const node = createTextNode(context, source.slice(index, runEnd), closed)
      nodes.push(node)
      const delimiter = createDelimiter(source, index, runEnd, code, node, tail)
      tail = delimiter
      if (delimiter.canClose) tail = processEmphasis(nodes, delimiter, context, closed)
      index = runEnd
      continue
    }

    if (code === CHAR_LF) {
      const spaces = countPrecedingSpaces(source, index)
      if (spaces > 0) buffer = buffer.slice(0, buffer.length - spaces)
      trailingLiteralWhitespace = 0
      if (spaces >= 2) {
        flushText()
        nodes.push(createBreakNode(context, closed))
      } else {
        buffer += '\n'
      }
      index++
      continue
    }

    if (code === CHAR_SPACE || code === CHAR_TAB) {
      buffer += source[index]
      trailingLiteralWhitespace++
      index++
      continue
    }

    buffer += source[index]
    trailingLiteralWhitespace = 0
    index++
  }

  if (trailingLiteralWhitespace > 0) {
    buffer = buffer.slice(0, buffer.length - trailingLiteralWhitespace)
  }
  flushText()
  return mergeTextNodes(nodes)
}

function matchCodeSpan(source: string, start: number): CodeSpanBounds | null {
  const openEnd = scanBacktickRun(source, start)
  const runLength = openEnd - start
  let search = openEnd
  while (search < source.length) {
    const tick = source.indexOf('`', search)
    if (tick < 0) return null
    const closeEnd = scanBacktickRun(source, tick)
    if (closeEnd - tick === runLength) {
      return { contentStart: openEnd, contentEnd: tick, end: closeEnd }
    }
    search = closeEnd
  }
  return null
}

/** 行内代码内容：换行转空格，首尾同为空格且并非全空格时各去一个。 */
function codeSpanValue(source: string, span: CodeSpanBounds): string {
  const content = source.slice(span.contentStart, span.contentEnd)
  let value = content.indexOf('\n') < 0 ? content : content.replaceAll('\n', ' ')
  if (
    value.length >= 2 &&
    value.charCodeAt(0) === CHAR_SPACE &&
    value.charCodeAt(value.length - 1) === CHAR_SPACE
  ) {
    let onlySpaces = true
    for (let index = 1; index < value.length - 1; index++) {
      if (value.charCodeAt(index) !== CHAR_SPACE) {
        onlySpaces = false
        break
      }
    }
    if (!onlySpaces) value = value.slice(1, -1)
  }
  return value
}

function createDelimiter(
  source: string,
  start: number,
  end: number,
  char: number,
  node: TextNode,
  prev: DelimiterRun | null,
): DelimiterRun {
  const before = start === 0 ? CHAR_SPACE : codePointBefore(source, start)
  const after = end === source.length ? CHAR_SPACE : (source.codePointAt(end) ?? CHAR_SPACE)
  const beforeWhitespace = isWhitespace(before)
  const beforePunctuation = isPunctuation(before)
  const afterWhitespace = isWhitespace(after)
  const afterPunctuation = isPunctuation(after)
  const leftFlanking =
    !afterWhitespace && (!afterPunctuation || beforeWhitespace || beforePunctuation)
  const rightFlanking =
    !beforeWhitespace && (!beforePunctuation || afterWhitespace || afterPunctuation)
  const canOpen =
    char === CHAR_ASTERISK ? leftFlanking : leftFlanking && (!rightFlanking || beforePunctuation)
  const canClose =
    char === CHAR_ASTERISK ? rightFlanking : rightFlanking && (!leftFlanking || afterPunctuation)

  const delimiter: DelimiterRun = {
    char,
    length: end - start,
    originalLength: end - start,
    canOpen,
    canClose,
    node,
    prev,
    next: null,
  }
  if (prev !== null) prev.next = delimiter
  return delimiter
}

/** 反复用当前闭合定界符配对可开启的同字符定界符，返回新的栈尾。 */
function processEmphasis(
  nodes: InlineNode[],
  closer: DelimiterRun,
  context: ParseContext,
  closed: boolean,
): DelimiterRun | null {
  let tail: DelimiterRun | null = closer
  while (closer.length > 0) {
    const opener = findOpener(closer)
    if (opener === null) break
    tail = matchEmphasis(nodes, opener, closer, context, closed)
    if (closer.length === 0) break
  }
  return tail
}

function findOpener(closer: DelimiterRun): DelimiterRun | null {
  let opener = closer.prev
  while (opener !== null) {
    if (opener.char === closer.char && opener.canOpen && !violatesRuleOfThree(opener, closer)) {
      return opener
    }
    opener = opener.prev
  }
  return null
}

/**
 * 当定界符两侧都可能是开启/闭合时，长度之和不能是 3 的倍数，
 * 除非两侧原始长度自身都是 3 的倍数。
 */
function violatesRuleOfThree(opener: DelimiterRun, closer: DelimiterRun): boolean {
  if (!closer.canOpen && !opener.canClose) return false
  return (
    (opener.originalLength + closer.originalLength) % 3 === 0 &&
    (opener.originalLength % 3 !== 0 || closer.originalLength % 3 !== 0)
  )
}

function matchEmphasis(
  nodes: InlineNode[],
  opener: DelimiterRun,
  closer: DelimiterRun,
  context: ParseContext,
  closed: boolean,
): DelimiterRun | null {
  const use = opener.length >= 2 && closer.length >= 2 ? 2 : 1
  const openerIndex = nodes.indexOf(opener.node)
  const closerIndex = nodes.indexOf(closer.node)
  const children = mergeTextNodes(nodes.slice(openerIndex + 1, closerIndex))

  opener.length -= use
  closer.length -= use

  const replacement: InlineNode[] = []
  if (opener.length > 0) {
    opener.node.value = delimiterText(opener.char, opener.length)
    replacement.push(opener.node)
  }
  if (children.length > 0) {
    replacement.push(createEmphasisNode(context, children, use === 2, closed))
  }
  if (closer.length > 0) {
    closer.node.value = delimiterText(closer.char, closer.length)
    replacement.push(closer.node)
  }
  nodes.splice(openerIndex, closerIndex - openerIndex + 1, ...replacement)

  // 被包裹的定界符不再与外侧配对，直接丢弃其栈记录。
  let between = opener.next
  while (between !== null && between !== closer) between = between.next
  opener.next = closer
  closer.prev = opener

  if (opener.length === 0) unlinkDelimiter(opener)
  const tailAfter = closer.length === 0 ? closer.prev : closer
  if (closer.length === 0) unlinkDelimiter(closer)
  return tailAfter
}

function unlinkDelimiter(delimiter: DelimiterRun): void {
  if (delimiter.prev !== null) delimiter.prev.next = delimiter.next
  if (delimiter.next !== null) delimiter.next.prev = delimiter.prev
  delimiter.prev = null
  delimiter.next = null
}

function mergeTextNodes(nodes: InlineNode[]): InlineNode[] {
  let write = 0
  for (let read = 0; read < nodes.length; read++) {
    const node = nodes[read]
    if (node.type === 'text' && write > 0) {
      const previous = nodes[write - 1]
      if (previous.type === 'text') {
        previous.value += node.value
        continue
      }
    }
    nodes[write++] = node
  }
  nodes.length = write
  return nodes
}

function scanBacktickRun(source: string, start: number): number {
  let index = start
  while (index < source.length && source.charCodeAt(index) === CHAR_BACKTICK) index++
  return index
}

function scanDelimiterRun(source: string, start: number, char: number): number {
  let index = start
  while (index < source.length && source.charCodeAt(index) === char) index++
  return index
}

function countPrecedingSpaces(source: string, end: number): number {
  let count = 0
  let index = end
  while (index > 0 && source.charCodeAt(index - 1) === CHAR_SPACE) {
    count++
    index--
  }
  return count
}

/** 取 index 前一个完整 Unicode 码点，避免把代理对拆成两个码元。 */
function codePointBefore(source: string, index: number): number {
  const low = source.charCodeAt(index - 1)
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = source.charCodeAt(index - 2)
    if (high >= 0xd800 && high <= 0xdbff) {
      return (high - 0xd800) * 0x400 + (low - 0xdc00) + 0x10000
    }
  }
  return low
}

function delimiterText(char: number, length: number): string {
  return String.fromCharCode(char).repeat(length)
}

function isWhitespace(code: number): boolean {
  if (code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === 13) return true
  if (code < 0xa0) return false
  return UNICODE_WHITESPACE.test(String.fromCodePoint(code))
}

/** CommonMark 0.31.2 的标点包含 Unicode P 与 S 两类，按完整码点判定。 */
function isPunctuation(code: number): boolean {
  if (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  ) {
    return true
  }
  if (code < 0xa0) return false
  return UNICODE_PUNCTUATION_OR_SYMBOL.test(String.fromCodePoint(code))
}

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  )
}

function createTextNode(context: ParseContext, value: string, closed: boolean): TextNode {
  return { id: context.nextId++, version: 0, closed, type: 'text', value }
}

function createEmphasisNode(
  context: ParseContext,
  children: InlineNode[],
  strong: boolean,
  closed: boolean,
): EmphasisNode | StrongNode {
  if (strong) {
    return { id: context.nextId++, version: 0, closed, type: 'strong', children }
  }
  return { id: context.nextId++, version: 0, closed, type: 'emphasis', children }
}

function createCodeSpanNode(context: ParseContext, value: string, closed: boolean): CodeSpanNode {
  return { id: context.nextId++, version: 0, closed, type: 'codeSpan', value }
}

function createBreakNode(context: ParseContext, closed: boolean): BreakNode {
  return { id: context.nextId++, version: 0, closed, type: 'break' }
}
