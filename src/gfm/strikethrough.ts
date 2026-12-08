import type { InlineExtension } from '../parser'
import { parseInline } from '../parser/inline'

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_BACKSLASH = 92
const CHAR_TILDE = 126

/**
 * GFM 删除线：成对的双波浪线 `~~text~~`。
 *
 * 只接受恰好两个波浪线组成的定界符；未闭合或开启/闭合侧贴空白时按字面文本处理。
 */
export const strikethrough: InlineExtension = {
  nextCandidate(source, index) {
    const found = source.indexOf('~', index)
    return found < 0 ? source.length : found
  },
  match(source, index, context, closed) {
    if (source.charCodeAt(index) !== CHAR_TILDE) return null
    if (source.charCodeAt(index + 1) !== CHAR_TILDE) return null
    if (source.charCodeAt(index + 2) === CHAR_TILDE) return null
    if (index > 0 && source.charCodeAt(index - 1) === CHAR_TILDE) return null
    if (isWhitespace(source.charCodeAt(index + 2))) return null

    const close = findClosing(source, index + 2)
    if (close < 0) {
      if (context.inlineUnclosed !== 'optimistic') return null
      let contentEnd = source.length
      // 末尾单个波浪线是半个闭合串，按补全处理且不进入可见内容。
      if (
        source.charCodeAt(contentEnd - 1) === CHAR_TILDE &&
        source.charCodeAt(contentEnd - 2) !== CHAR_TILDE
      ) {
        contentEnd--
      }
      if (contentEnd <= index + 2) return null
      const children = parseInline(source.slice(index + 2, contentEnd), context, {
        closed,
        trimTrailingWhitespace: false,
      })
      return {
        node: {
          id: context.nextId++,
          version: 0,
          closed,
          type: 'strikethrough',
          children,
        },
        end: source.length,
      }
    }
    const children = parseInline(source.slice(index + 2, close), context, {
      closed,
      trimTrailingWhitespace: false,
    })
    return {
      node: {
        id: context.nextId++,
        version: 0,
        closed,
        type: 'strikethrough',
        children,
      },
      end: close + 2,
    }
  },
}

/** 从内容起点查找未转义且前侧非空白的闭合 `~~`。 */
function findClosing(source: string, start: number): number {
  let index = start
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_BACKSLASH) {
      index += 2
      continue
    }
    if (
      code === CHAR_TILDE &&
      source.charCodeAt(index + 1) === CHAR_TILDE &&
      !isWhitespace(source.charCodeAt(index - 1))
    ) {
      return index
    }
    index++
  }
  return -1
}

function isWhitespace(code: number): boolean {
  return (
    code === CHAR_SPACE ||
    code === CHAR_TAB ||
    code === CHAR_LF ||
    code === CHAR_CR ||
    Number.isNaN(code)
  )
}
