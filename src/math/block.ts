import type { MathBlockNode } from '../model'
import type { BlockExtension } from '../parser/extension'
import {
  findLineBreak,
  isSpaceOrTab,
  lineContentEnd,
  nextLineStart,
  trimLineEnd,
} from '../parser/line'

const CHAR_DOLLAR = 36
const CHAR_OPEN_BRACKET = 91
const CHAR_BACKSLASH = 92
const CHAR_CLOSE_BRACKET = 93

/**
 * 创建块级 LaTeX 数学扩展：行首 `$$` 起始，开启 `brackets` 时同时支持 `\[`。
 *
 * 支持 `$$x$$` / `\[x\]` 同行写法与跨行写法；定界符之间内容原样保留，
 * 转义定界符不参与闭合判定。未闭合时持续累积，`closed` 由流式状态决定。
 */
export function createMathBlock(brackets: boolean): BlockExtension {
  return {
    triggers: brackets ? '$\\' : '$',
    canStart(state, start, lineEnd) {
      const source = state.source
      if (isDollarOpening(source, start, lineEnd)) {
        // 同行闭合后仍有非空白字符时按普通段落处理，交给行内数学。
        if (findDollarDelimiter(source, start + 2, lineEnd) < 0) return true
        return findDollarClosing(source, start + 2, lineEnd) >= 0
      }
      if (brackets && isBracketOpening(source, start, lineEnd)) {
        if (findBracketDelimiter(source, start + 2, lineEnd) < 0) return true
        return findBracketClosing(source, start + 2, lineEnd) >= 0
      }
      return false
    },
    parse(state, start, lineEnd, nextStart) {
      const source = state.source
      const isBracket = brackets && isBracketOpening(source, start, lineEnd)
      const findClosing = isBracket ? findBracketClosing : findDollarClosing
      const node: MathBlockNode = {
        id: state.context.nextId++,
        version: 0,
        closed: false,
        type: 'mathBlock',
        value: '',
      }

      const close = findClosing(source, start + 2, lineEnd)
      if (close >= 0) {
        node.value = source.slice(start + 2, close)
        node.closed = state.closed || nextStart > lineEnd
        state.nodes.push(node)
        return nextStart
      }

      const parts: string[] = []
      if (start + 2 < lineEnd) parts.push(source.slice(start + 2, lineEnd))

      let lineStart = nextStart
      let closed = false
      while (lineStart < source.length) {
        const lineBreak = findLineBreak(source, lineStart)
        const contentEnd = lineContentEnd(source, lineBreak, lineStart)
        const lineNext = nextLineStart(source, lineBreak)
        const lineClose = findClosing(source, lineStart, contentEnd)
        if (lineClose >= 0) {
          const content = trimLineEnd(source, lineStart, lineClose)
          if (content > lineStart) parts.push(source.slice(lineStart, content))
          closed = state.closed || lineBreak < source.length
          lineStart = lineNext
          break
        }
        parts.push(source.slice(lineStart, contentEnd))
        lineStart = lineNext
      }

      node.value = parts.join('\n')
      node.closed = closed || (lineStart >= source.length && state.closed)
      state.nodes.push(node)
      return lineStart
    },
  }
}

function isDollarOpening(source: string, start: number, lineEnd: number): boolean {
  return (
    start + 1 < lineEnd &&
    source.charCodeAt(start) === CHAR_DOLLAR &&
    source.charCodeAt(start + 1) === CHAR_DOLLAR
  )
}

function isBracketOpening(source: string, start: number, lineEnd: number): boolean {
  return (
    start + 1 < lineEnd &&
    source.charCodeAt(start) === CHAR_BACKSLASH &&
    source.charCodeAt(start + 1) === CHAR_OPEN_BRACKET
  )
}

/** 查找未转义的 `$$`。 */
function findDollarDelimiter(source: string, start: number, end: number): number {
  let index = start
  while (index + 1 < end) {
    if (source.charCodeAt(index) === CHAR_DOLLAR && source.charCodeAt(index + 1) === CHAR_DOLLAR) {
      if (!isEscaped(source, index, start)) return index
      index += 2
      continue
    }
    index++
  }
  return -1
}

/** 查找后侧只剩空白的未转义 `$$`，即行尾闭合定界符。 */
function findDollarClosing(source: string, start: number, end: number): number {
  let index = start
  while (index + 1 < end) {
    if (source.charCodeAt(index) === CHAR_DOLLAR && source.charCodeAt(index + 1) === CHAR_DOLLAR) {
      if (!isEscaped(source, index, start) && isOnlyWhitespace(source, index + 2, end)) {
        return index
      }
      index += 2
      continue
    }
    index++
  }
  return -1
}

/** 查找未转义的 `\]`。 */
function findBracketDelimiter(source: string, start: number, end: number): number {
  let index = start
  while (index + 1 < end) {
    if (
      source.charCodeAt(index) === CHAR_BACKSLASH &&
      source.charCodeAt(index + 1) === CHAR_CLOSE_BRACKET
    ) {
      if (!isEscaped(source, index, start)) return index
      index += 2
      continue
    }
    index++
  }
  return -1
}

/** 查找后侧只剩空白的未转义 `\]`，即行尾闭合定界符。 */
function findBracketClosing(source: string, start: number, end: number): number {
  let index = start
  while (index + 1 < end) {
    if (
      source.charCodeAt(index) === CHAR_BACKSLASH &&
      source.charCodeAt(index + 1) === CHAR_CLOSE_BRACKET
    ) {
      if (!isEscaped(source, index, start) && isOnlyWhitespace(source, index + 2, end)) {
        return index
      }
      index += 2
      continue
    }
    index++
  }
  return -1
}

function isEscaped(source: string, index: number, start: number): boolean {
  let count = 0
  let cursor = index - 1
  while (cursor >= start && source.charCodeAt(cursor) === CHAR_BACKSLASH) {
    count++
    cursor--
  }
  return count % 2 === 1
}

function isOnlyWhitespace(source: string, start: number, end: number): boolean {
  for (let index = start; index < end; index++) {
    if (!isSpaceOrTab(source.charCodeAt(index))) return false
  }
  return true
}
