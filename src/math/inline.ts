import type { MathInlineNode } from '../model'
import type { InlineExtension } from '../parser/extension'

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_DOLLAR = 36
const CHAR_BACKSLASH = 92

/**
 * 行内 LaTeX 数学：`$...$` 与同一行内的 `$$...$$`。
 *
 * 单个 `$` 两侧都不得贴空白，避免把货币金额误判为公式；内容不跨行。
 * 定界符之间内容原样保留，转义 `\$` 不参与闭合判定。
 */
export const mathInline: InlineExtension = {
  match(source, index, context, closed) {
    if (source.charCodeAt(index) !== CHAR_DOLLAR) return null
    const double = source.charCodeAt(index + 1) === CHAR_DOLLAR
    const contentStart = index + (double ? 2 : 1)
    if (contentStart >= source.length) return null
    if (!double && isWhitespace(source.charCodeAt(contentStart))) return null

    const close = findClosing(source, contentStart, double)
    if (close < 0) return null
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
  },
}

function findClosing(source: string, start: number, double: boolean): number {
  let index = start
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_LF || code === CHAR_CR) return -1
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

function isWhitespace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR
}
