import type { DecodeEntity } from '../model'
import { decodeEscapesAndEntities } from './escape'

export interface InlineLinkTarget {
  destination: string
  title: string | null
  /** 闭合 `)` 之后的位置。 */
  end: number
}

export interface ReferenceLabelMatch {
  /** 原样切片，未做转义与空白规范化。 */
  raw: string
  /** 闭合 `]` 之后的位置。 */
  end: number
}

export interface AutolinkTarget {
  destination: string
  value: string
  /** 闭合 `>` 之后的位置。 */
  end: number
}

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_DOUBLE_QUOTE = 34
const CHAR_SINGLE_QUOTE = 39
const CHAR_BACKSLASH = 92
const CHAR_BACKTICK = 96
const CHAR_OPEN_BRACKET = 91
const CHAR_CLOSE_BRACKET = 93
const CHAR_OPEN_PAREN = 40
const CHAR_CLOSE_PAREN = 41
const CHAR_LT = 60
const CHAR_GT = 62
const CHAR_MINUS = 45
const CHAR_DOT = 46
const MAX_LABEL_LENGTH = 999
/** scheme 总长 2–32：字母开头 + 至少 1 个 scheme 字符（冒号下标即 scheme 长）。 */
const MAX_SCHEME_LENGTH = 32
const MAX_DOMAIN_LABEL_LENGTH = 63

/**
 * 从 `[` 起查找平衡的闭合 `]`。
 *
 * 反斜杠转义、行内代码与自动链接内部的括号不参与配对；
 * 未闭合时返回 -1。
 */
export function findLinkLabelEnd(source: string, open: number): number {
  const length = source.length
  let index = open + 1
  let depth = 0
  while (index < length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_BACKSLASH) {
      index += 2
      continue
    }
    if (code === CHAR_BACKTICK) {
      const spanEnd = matchCodeSpanEnd(source, index)
      index = spanEnd < 0 ? scanRunEnd(source, index, CHAR_BACKTICK) : spanEnd
      continue
    }
    if (code === CHAR_LT) {
      const autolink = matchAutolink(source, index)
      index = autolink === null ? index + 1 : autolink.end
      continue
    }
    if (code === CHAR_OPEN_BRACKET) {
      depth++
      index++
      continue
    }
    if (code === CHAR_CLOSE_BRACKET) {
      if (depth === 0) return index
      depth--
      index++
      continue
    }
    index++
  }
  return -1
}

/** 解析引用式链接的后续标签 `[...]`；标签内不允许未转义方括号。 */
export function matchReferenceLabel(source: string, start: number): ReferenceLabelMatch | null {
  if (source.charCodeAt(start) !== CHAR_OPEN_BRACKET) return null
  const labelStart = start + 1
  let index = labelStart
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_BACKSLASH) {
      index += 2
      continue
    }
    if (code === CHAR_OPEN_BRACKET) return null
    if (code === CHAR_CLOSE_BRACKET) {
      const raw = source.slice(labelStart, index)
      if (raw.length > MAX_LABEL_LENGTH) return null
      return { raw, end: index + 1 }
    }
    index++
  }
  return null
}

/**
 * 解析 `(...)` 形式的行内链接目标与可选标题。
 *
 * 目标支持尖括号形式与裸形式（含平衡括号、反斜杠转义）；
 * 目标与标题之间必须存在空白，标题闭合后仅允许空白再接 `)`。
 */
export function matchInlineLink(
  source: string,
  start: number,
  decodeEntity: DecodeEntity | null,
): InlineLinkTarget | null {
  const length = source.length
  let index = skipLinkWhitespace(source, start + 1)
  let destination: string

  if (source.charCodeAt(index) === CHAR_LT) {
    const angle = matchAngleDestination(source, index)
    if (angle === null) return null
    destination = angle.value
    index = angle.end
  } else {
    const bare = matchBareDestination(source, index)
    if (bare === null) return null
    destination = bare.value
    index = bare.end
  }

  const afterDestination = index
  index = skipLinkWhitespace(source, index)
  if (index >= length) return null

  if (source.charCodeAt(index) === CHAR_CLOSE_PAREN) {
    return {
      destination: decodeEscapesAndEntities(destination, decodeEntity),
      title: null,
      end: index + 1,
    }
  }
  if (index === afterDestination) return null

  const title = matchTitle(source, index)
  if (title === null) return null
  index = skipLinkWhitespace(source, title.end)
  if (source.charCodeAt(index) !== CHAR_CLOSE_PAREN) return null
  return {
    destination: decodeEscapesAndEntities(destination, decodeEntity),
    title: decodeEscapesAndEntities(title.value, decodeEntity),
    end: index + 1,
  }
}

/** `<scheme:...>` 与 `<email>` 形式的 CommonMark 自动链接。 */
export function matchAutolink(source: string, start: number): AutolinkTarget | null {
  if (source.charCodeAt(start) !== CHAR_LT) return null
  let index = start + 1
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_GT) break
    if (code === CHAR_LT || code <= CHAR_SPACE || code === 127) return null
    index++
  }
  if (index >= source.length) return null

  const value = source.slice(start + 1, index)
  const end = index + 1
  if (isUriSchemeValue(value)) return { destination: value, value, end }
  if (isEmailValue(value)) return { destination: `mailto:${value}`, value, end }
  return null
}

/** value 是否以 `scheme:` 开头：字母开头、2–32 个 scheme 字符后接第一个冒号。 */
function isUriSchemeValue(value: string): boolean {
  const colon = value.indexOf(':')
  if (colon < 2 || colon > MAX_SCHEME_LENGTH) return false
  const first = value.charCodeAt(0)
  if (!isAsciiLetter(first)) return false
  for (let index = 1; index < colon; index++) {
    const code = value.charCodeAt(index)
    const ok =
      isAsciiLetter(code) ||
      (code >= 48 && code <= 57) ||
      code === 43 || // +
      code === CHAR_DOT ||
      code === CHAR_MINUS
    if (!ok) return false
  }
  return true
}

/** value 是否是完整的 `<local@domain>` 邮箱形态。 */
function isEmailValue(value: string): boolean {
  const at = value.indexOf('@')
  if (at < 1 || at >= value.length - 1) return false
  for (let index = 0; index < at; index++) {
    if (!isEmailLocalClass(value.charCodeAt(index))) return false
  }
  let index = scanDomainLabel(value, at + 1)
  if (index < 0) return false
  while (index < value.length) {
    if (value.charCodeAt(index) !== CHAR_DOT) return false
    index = scanDomainLabel(value, index + 1)
    if (index < 0) return false
  }
  return true
}

/** 邮箱本地部分允许的字符：字母数字与 `.!#$%&'*+/=?^\`{|}~-`。 */
function isEmailLocalClass(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === CHAR_DOT ||
    code === CHAR_MINUS ||
    code === 33 || // !
    code === 35 || // #
    code === 36 || // $
    code === 37 || // %
    code === 38 || // &
    code === 39 || // '
    code === 42 || // *
    code === 43 || // +
    code === 47 || // /
    code === 61 || // =
    code === 63 || // ?
    code === 94 || // ^
    code === 95 || // _
    code === 96 || // `
    code === 123 || // {
    code === 124 || // |
    code === 125 || // }
    code === 126 // ~
  )
}

/** 扫描一个域名标签：字母数字开头结尾、可含 `-`，最长 63；失败返回 -1。 */
function scanDomainLabel(value: string, start: number): number {
  const length = value.length
  let index = start
  if (index >= length || !isAsciiAlnum(value.charCodeAt(index))) return -1
  index++
  let lastAlnum = index
  while (index < length) {
    const code = value.charCodeAt(index)
    if (isAsciiAlnum(code)) {
      index++
      lastAlnum = index
      continue
    }
    if (code === CHAR_MINUS) {
      index++
      continue
    }
    break
  }
  if (index - start > MAX_DOMAIN_LABEL_LENGTH) return -1
  return lastAlnum === index ? index : -1
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isAsciiAlnum(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57)
}

function matchAngleDestination(
  source: string,
  start: number,
): { value: string; end: number } | null {
  const length = source.length
  let index = start + 1
  while (index < length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_GT) return { value: source.slice(start + 1, index), end: index + 1 }
    if (code === CHAR_LF || code === CHAR_CR || code === CHAR_LT) return null
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(source.charCodeAt(index + 1))) {
      index += 2
      continue
    }
    index++
  }
  return null
}

function matchBareDestination(
  source: string,
  start: number,
): { value: string; end: number } | null {
  const length = source.length
  let index = start
  let depth = 0
  while (index < length) {
    const code = source.charCodeAt(index)
    if (isLinkWhitespace(code)) break
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(source.charCodeAt(index + 1))) {
      index += 2
      continue
    }
    if (code === CHAR_OPEN_PAREN) {
      depth++
    } else if (code === CHAR_CLOSE_PAREN) {
      if (depth === 0) break
      depth--
    } else if (code < 32 || code === 127) {
      break
    }
    index++
  }
  // 未平衡的括号无法组成合法目标，交由调用方按整体解析失败处理。
  // 转义原样保留，统一由 decodeEscapesAndEntities 解码，可整段切片。
  return depth === 0 ? { value: source.slice(start, index), end: index } : null
}

function matchTitle(source: string, start: number): { value: string; end: number } | null {
  const opener = source.charCodeAt(start)
  if (opener !== CHAR_DOUBLE_QUOTE && opener !== CHAR_SINGLE_QUOTE && opener !== CHAR_OPEN_PAREN) {
    return null
  }
  const closer = opener === CHAR_OPEN_PAREN ? CHAR_CLOSE_PAREN : opener
  const length = source.length
  let index = start + 1
  while (index < length) {
    const code = source.charCodeAt(index)
    if (code === closer) return { value: source.slice(start + 1, index), end: index + 1 }
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(source.charCodeAt(index + 1))) {
      index += 2
      continue
    }
    index++
  }
  return null
}

function matchCodeSpanEnd(source: string, start: number): number {
  const openEnd = scanRunEnd(source, start, CHAR_BACKTICK)
  const size = openEnd - start
  let search = openEnd
  while (search < source.length) {
    const tick = source.indexOf('`', search)
    if (tick < 0) return -1
    const closeEnd = scanRunEnd(source, tick, CHAR_BACKTICK)
    if (closeEnd - tick === size) return closeEnd
    search = closeEnd
  }
  return -1
}

function scanRunEnd(source: string, start: number, char: number): number {
  let index = start
  while (index < source.length && source.charCodeAt(index) === char) index++
  return index
}

function skipLinkWhitespace(source: string, start: number): number {
  let index = start
  while (index < source.length && isLinkWhitespace(source.charCodeAt(index))) index++
  return index
}

function isLinkWhitespace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR
}

function isAsciiPunctuation(code: number | undefined): boolean {
  if (code === undefined) return false
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  )
}
