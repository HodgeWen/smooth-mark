import type { HtmlInlineNode } from '../model'
import type { InlineExtension } from '../parser/extension'

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_BANG = 33
const CHAR_DOUBLE_QUOTE = 34
const CHAR_SINGLE_QUOTE = 39
const CHAR_SLASH = 47
const CHAR_LT = 60
const CHAR_EQ = 61
const CHAR_GT = 62
const CHAR_QUESTION = 63
const CHAR_BACKTICK = 96

/**
 * 行内原始 HTML：标签、注释、处理指令、声明与 CDATA。
 *
 * 只匹配完整构造；未闭合的 `<tag` 保持字面文本。`value` 为源码原文，
 * 不做解码、白名单或消毒，也不参与其他行内语法的解释。
 */
export const htmlInline: InlineExtension = {
  triggers: '<',
  reuseOpeners: '<',
  matchTriggers: '<',
  match(source, index, context, closed) {
    if (source.charCodeAt(index) !== CHAR_LT) return null
    const end = matchInlineHtml(source, index)
    if (end < 0) return null
    const node: HtmlInlineNode = {
      id: context.nextId++,
      version: 0,
      closed,
      type: 'htmlInline',
      value: source.slice(index, end),
    }
    return { node, end }
  },
}

function matchInlineHtml(source: string, start: number): number {
  if (start + 1 >= source.length) return -1
  const second = source.charCodeAt(start + 1)

  if (second === CHAR_BANG) {
    if (startsWith(source, start, '<!--')) {
      const end = source.indexOf('-->', start + 4)
      return end < 0 ? -1 : end + 3
    }
    if (startsWith(source, start, '<![CDATA[')) {
      const end = source.indexOf(']]>', start + 9)
      return end < 0 ? -1 : end + 3
    }
    if (isAsciiLetter(source.charCodeAt(start + 2))) {
      const end = source.indexOf('>', start + 3)
      return end < 0 ? -1 : end + 1
    }
    return -1
  }

  if (second === CHAR_QUESTION) {
    const end = source.indexOf('?>', start + 2)
    return end < 0 ? -1 : end + 2
  }

  if (second === CHAR_SLASH) return matchClosingTag(source, start)
  return matchOpeningTag(source, start)
}

function matchClosingTag(source: string, start: number): number {
  let index = start + 2
  if (!isAsciiLetter(source.charCodeAt(index))) return -1
  index++
  while (isTagNameChar(source.charCodeAt(index))) index++
  while (isTagSpace(source.charCodeAt(index))) index++
  return source.charCodeAt(index) === CHAR_GT ? index + 1 : -1
}

function matchOpeningTag(source: string, start: number): number {
  let index = start + 1
  if (!isAsciiLetter(source.charCodeAt(index))) return -1
  index++
  while (isTagNameChar(source.charCodeAt(index))) index++

  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_GT) return index + 1
    if (code === CHAR_SLASH && source.charCodeAt(index + 1) === CHAR_GT) return index + 2
    if (!isTagSpace(code)) return -1
    while (isTagSpace(source.charCodeAt(index))) index++
    if (index >= source.length) return -1
    const next = source.charCodeAt(index)
    if (next === CHAR_GT) return index + 1
    if (next === CHAR_SLASH && source.charCodeAt(index + 1) === CHAR_GT) return index + 2
    if (!isAttributeNameStart(next)) return -1
    index++
    while (isAttributeNameChar(source.charCodeAt(index))) index++

    let cursor = index
    while (isTagSpace(source.charCodeAt(cursor))) cursor++
    if (source.charCodeAt(cursor) !== CHAR_EQ) continue
    cursor++
    while (isTagSpace(source.charCodeAt(cursor))) cursor++
    if (cursor >= source.length) return -1
    const quote = source.charCodeAt(cursor)
    if (quote === CHAR_DOUBLE_QUOTE || quote === CHAR_SINGLE_QUOTE) {
      const end = source.indexOf(String.fromCharCode(quote), cursor + 1)
      if (end < 0) return -1
      index = end + 1
      continue
    }

    const valueStart = cursor
    while (cursor < source.length) {
      const valueCode = source.charCodeAt(cursor)
      if (
        isTagSpace(valueCode) ||
        valueCode === CHAR_DOUBLE_QUOTE ||
        valueCode === CHAR_SINGLE_QUOTE ||
        valueCode === CHAR_EQ ||
        valueCode === CHAR_LT ||
        valueCode === CHAR_GT ||
        valueCode === CHAR_BACKTICK
      ) {
        break
      }
      cursor++
    }
    if (cursor === valueStart) return -1
    index = cursor
  }
  return -1
}

function startsWith(source: string, start: number, value: string): boolean {
  if (start + value.length > source.length) return false
  for (let index = 0; index < value.length; index++) {
    if (source.charCodeAt(start + index) !== value.charCodeAt(index)) return false
  }
  return true
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45
}

function isAttributeNameStart(code: number): boolean {
  return isAsciiLetter(code) || code === 95 || code === 58
}

function isAttributeNameChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 46 ||
    code === 58 ||
    code === 45
  )
}

function isTagSpace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR
}
