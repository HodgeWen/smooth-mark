import type { MathInlineNode } from '../model'
import type { InlineExtension } from '../parser/extension'

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_DOLLAR = 36
const CHAR_OPEN_PAREN = 40
const CHAR_CLOSE_PAREN = 41
const CHAR_BACKSLASH = 92

/**
 * 创建行内 LaTeX 数学扩展：`$...$`、同一行内的 `$$...$$`，开启 `brackets` 时同时支持 `\(...\)`。
 *
 * 单个 `$` 两侧都不得贴空白，避免把货币金额误判为公式；`\(...\)` 允许首尾空白。
 * 两种定界符都不跨行，内部内容原样保留，转义定界符不参与闭合判定。
 */
export function createMathInline(brackets: boolean): InlineExtension {
  const triggers = brackets ? '$\\' : '$'
  return {
    triggers,
    reuseOpeners: triggers,
    matchTriggers: triggers,
    match(source, index, context, closed) {
      const code = source.charCodeAt(index)
      if (code === CHAR_DOLLAR) {
        const double = source.charCodeAt(index + 1) === CHAR_DOLLAR
        const contentStart = index + (double ? 2 : 1)
        if (contentStart >= source.length) return null
        if (!double && isWhitespace(source.charCodeAt(contentStart))) return null

        const close = findDollarClosing(source, contentStart, double)
        if (close === -2) return null
        if (close === -1) {
          if (context.inlineUnclosed !== 'optimistic') return null
          let contentEnd = source.length
          // 末尾单个美元符是半个闭合串，按补全处理且不进入可见内容。
          if (
            source.charCodeAt(contentEnd - 1) === CHAR_DOLLAR &&
            !isEscaped(source, contentEnd - 1)
          ) {
            contentEnd--
          }
          if (contentEnd <= contentStart) return null
          if (!double && isWhitespace(source.charCodeAt(contentEnd - 1))) return null
          const unclosedValue = source.slice(contentStart, contentEnd)
          if (unclosedValue.length === 0) return null
          const unclosedNode: MathInlineNode = {
            id: context.nextId++,
            version: 0,
            closed,
            type: 'mathInline',
            value: unclosedValue,
          }
          return { node: unclosedNode, end: source.length }
        }
        if (!double && isWhitespace(source.charCodeAt(close - 1))) return null

        const value = source.slice(contentStart, close)
        if (value.length === 0) return null
        const node: MathInlineNode = {
          id: context.nextId++,
          version: 0,
          closed,
          type: 'mathInline',
          value,
        }
        return { node, end: close + (double ? 2 : 1) }
      }

      if (brackets && code === CHAR_BACKSLASH && source.charCodeAt(index + 1) === CHAR_OPEN_PAREN) {
        const contentStart = index + 2
        if (contentStart >= source.length) return null

        const close = findBracketClosing(source, contentStart)
        if (close === -2) return null
        if (close === -1) {
          if (context.inlineUnclosed !== 'optimistic') return null
          let contentEnd = source.length
          // 末尾未转义的单个反斜杠是半个闭合符 `\)`，按补全处理且不进入可见内容。
          if (
            source.charCodeAt(contentEnd - 1) === CHAR_BACKSLASH &&
            !isEscaped(source, contentEnd - 1)
          ) {
            contentEnd--
          }
          if (contentEnd <= contentStart) return null
          const unclosedNode: MathInlineNode = {
            id: context.nextId++,
            version: 0,
            closed,
            type: 'mathInline',
            value: source.slice(contentStart, contentEnd),
          }
          return { node: unclosedNode, end: source.length }
        }

        const value = source.slice(contentStart, close)
        if (value.length === 0) return null
        const node: MathInlineNode = {
          id: context.nextId++,
          version: 0,
          closed,
          type: 'mathInline',
          value,
        }
        return { node, end: close + 2 }
      }

      return null
    },
  }
}

/** 返回闭合位置 `>= 0`；遇换行返回 `-2`（不可跨行补全）；到达末尾未闭合返回 `-1`。 */
function findDollarClosing(source: string, start: number, double: boolean): number {
  let index = start
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_LF || code === CHAR_CR) return -2
    if (code === CHAR_BACKSLASH) {
      index += 2
      continue
    }
    if (code === CHAR_DOLLAR) {
      if (!double) return index
      if (source.charCodeAt(index + 1) === CHAR_DOLLAR) return index
      index++
      continue
    }
    index++
  }
  return -1
}

/** 返回闭合 `\)` 起始位置 `>= 0`；遇换行返回 `-2`；到达末尾未闭合返回 `-1`。 */
function findBracketClosing(source: string, start: number): number {
  let index = start
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_LF || code === CHAR_CR) return -2
    if (code === CHAR_BACKSLASH) {
      if (source.charCodeAt(index + 1) === CHAR_CLOSE_PAREN) return index
      index += 2
      continue
    }
    index++
  }
  return -1
}

function isWhitespace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR
}

function isEscaped(source: string, index: number): boolean {
  let slashes = 0
  let cursor = index - 1
  while (cursor >= 0 && source.charCodeAt(cursor) === CHAR_BACKSLASH) {
    slashes++
    cursor--
  }
  return slashes % 2 === 1
}
