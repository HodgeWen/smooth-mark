import type { InlineExtension } from '../parser'

const CHAR_EXCLAMATION = 33
const CHAR_DOUBLE_QUOTE = 34
const CHAR_AMPERSAND = 38
const CHAR_OPEN_PAREN = 40
const CHAR_CLOSE_PAREN = 41
const CHAR_ASTERISK = 42
const CHAR_PLUS = 43
const CHAR_COMMA = 44
const CHAR_MINUS = 45
const CHAR_DOT = 46
const CHAR_COLON = 58
const CHAR_SEMICOLON = 59
const CHAR_QUESTION = 63
const CHAR_AT = 64
const CHAR_UNDERSCORE = 95
const CHAR_BACKTICK = 96
const CHAR_TILDE = 126
const CHAR_DIGIT_0 = 48
const CHAR_DIGIT_9 = 57
const CHAR_UPPER_H = 72
const CHAR_UPPER_A = 65
const CHAR_UPPER_W = 87
const CHAR_UPPER_Z = 90
const CHAR_LOWER_A = 97
const CHAR_LOWER_H = 104
const CHAR_LOWER_W = 119
const CHAR_LOWER_Z = 122

/**
 * 单遍扫描下一个自动链接候选位置。
 *
 * `includeTilde` 用于 GFM 组合扩展，把删除线起始的 `~` 一并纳入，
 * 避免两个扩展各自扫描同一段文本。
 *
 * 从左到右逐字符扫描零临时分配：URL 前缀首字符、`~` 与邮箱本地部分
 * 起点按位置先后统一判定，先出现者胜。
 */
export function nextAutolinkCandidate(source: string, index: number, includeTilde = false): number {
  const length = source.length
  for (let position = index; position < length; position++) {
    const code = source.charCodeAt(position)
    if (includeTilde && code === CHAR_TILDE) return position
    if (
      (code === CHAR_LOWER_H ||
        code === CHAR_UPPER_H ||
        code === CHAR_LOWER_W ||
        code === CHAR_UPPER_W) &&
      !isWordBefore(source, position)
    ) {
      if (
        startsWithIgnoreCase(source, position, 'http://') ||
        startsWithIgnoreCase(source, position, 'https://') ||
        startsWithIgnoreCase(source, position, 'www.')
      ) {
        return position
      }
    }
    if (code === CHAR_AT) {
      let localStart = position
      while (localStart > 0 && isEmailLocalChar(source.charCodeAt(localStart - 1))) localStart--
      if (localStart >= index && localStart < position && !isWordBefore(source, localStart)) {
        return localStart
      }
    }
  }
  return length
}

/** GFM 扩展自动链接：裸 URL、`www.` 与邮箱。 */
export const autolink: InlineExtension = {
  nextCandidate(source, index) {
    return nextAutolinkCandidate(source, index)
  },
  match(source, index, context, closed) {
    const target = matchExtendedAutolink(source, index)
    if (target === null) return null
    return {
      node: {
        id: context.nextId++,
        version: 0,
        closed,
        type: 'autolink',
        destination: target.destination,
        value: target.value,
      },
      end: target.end,
    }
  },
}

interface AutolinkTarget {
  destination: string
  value: string
  end: number
}

function matchExtendedAutolink(source: string, index: number): AutolinkTarget | null {
  const code = source.charCodeAt(index)
  if (code === 104 || code === 72) {
    const url = matchUrl(source, index)
    if (url !== null) return url
  } else if (code === 119 || code === 87) {
    const www = matchWww(source, index)
    if (www !== null) return www
  }
  return matchEmail(source, index)
}

function matchUrl(source: string, index: number): AutolinkTarget | null {
  if (isWordBefore(source, index)) return null
  let prefix = 0
  if (startsWithIgnoreCase(source, index, 'https://')) prefix = 8
  else if (startsWithIgnoreCase(source, index, 'http://')) prefix = 7
  else return null

  const contentStart = index + prefix
  const end = scanUrlEnd(source, contentStart)
  const value = source.slice(index, end)
  if (value.length <= prefix) return null
  return { destination: value, value, end }
}

function matchWww(source: string, index: number): AutolinkTarget | null {
  if (isWordBefore(source, index)) return null
  if (!startsWithIgnoreCase(source, index, 'www.')) return null
  const domainStart = index + 4
  if (!isAsciiAlnum(source.charCodeAt(domainStart))) return null

  const end = scanUrlEnd(source, domainStart)
  const value = source.slice(index, end)
  return { destination: `http://${value}`, value, end }
}

function scanUrlEnd(source: string, start: number): number {
  let end = start
  while (end < source.length) {
    const code = source.charCodeAt(end)
    if (
      code <= 32 ||
      code === 60 ||
      code === 62 ||
      code === CHAR_DOUBLE_QUOTE ||
      code === CHAR_BACKTICK
    ) {
      break
    }
    end++
  }
  return trimTrailingPunctuation(source, start, end)
}

function matchEmail(source: string, index: number): AutolinkTarget | null {
  if (!isEmailLocalChar(source.charCodeAt(index))) return null
  if (index > 0 && isEmailLocalChar(source.charCodeAt(index - 1))) return null

  let at = index + 1
  while (at < source.length && isEmailLocalChar(source.charCodeAt(at))) at++
  if (source.charCodeAt(at) !== CHAR_AT || at === index) return null

  let end = at + 1
  let labelStart = end
  let dots = 0
  while (end < source.length) {
    const code = source.charCodeAt(end)
    if (isDomainChar(code)) {
      end++
      continue
    }
    if (code === CHAR_DOT) {
      if (end === labelStart || !isDomainChar(source.charCodeAt(end + 1))) break
      dots++
      end++
      labelStart = end
      continue
    }
    break
  }
  if (dots === 0 || end === labelStart) return null
  const last = source.charCodeAt(end - 1)
  if (last === CHAR_MINUS || last === CHAR_UNDERSCORE) return null

  const value = source.slice(index, end)
  return { destination: `mailto:${value}`, value, end }
}

/** 裁剪 GFM 指定的 URL 尾部标点、失衡 `)` 与实体式 `&...;` 后缀。 */
function trimTrailingPunctuation(source: string, start: number, end: number): number {
  while (end > start) {
    const code = source.charCodeAt(end - 1)
    if (isTrailingPunctuation(code)) {
      end--
      continue
    }
    if (code === CHAR_CLOSE_PAREN) {
      if (
        countChar(source, start, end, CHAR_CLOSE_PAREN) >
        countChar(source, start, end, CHAR_OPEN_PAREN)
      ) {
        end--
        continue
      }
      break
    }
    if (code === CHAR_SEMICOLON) {
      end = trimEntitySuffix(source, start, end)
      continue
    }
    break
  }
  return end
}

function isTrailingPunctuation(code: number): boolean {
  return (
    code === CHAR_QUESTION ||
    code === CHAR_EXCLAMATION ||
    code === CHAR_DOT ||
    code === CHAR_COMMA ||
    code === CHAR_COLON ||
    code === CHAR_ASTERISK ||
    code === CHAR_UNDERSCORE ||
    code === CHAR_TILDE
  )
}

/** 结尾为 `&` + 字母数字 + `;` 时连实体一起排除，否则只排除分号。 */
function trimEntitySuffix(source: string, start: number, end: number): number {
  let cursor = end - 2
  let hasName = false
  while (cursor >= start && isAsciiAlnum(source.charCodeAt(cursor))) {
    hasName = true
    cursor--
  }
  if (hasName && cursor >= start && source.charCodeAt(cursor) === CHAR_AMPERSAND) return cursor
  return end - 1
}

function countChar(source: string, start: number, end: number, char: number): number {
  let count = 0
  for (let index = start; index < end; index++) {
    if (source.charCodeAt(index) === char) count++
  }
  return count
}

function startsWithIgnoreCase(source: string, start: number, value: string): boolean {
  if (start + value.length > source.length) return false
  for (let index = 0; index < value.length; index++) {
    const code = source.charCodeAt(start + index)
    const expected = value.charCodeAt(index)
    if (toLower(code) !== expected) return false
  }
  return true
}

function toLower(code: number): number {
  return code >= CHAR_UPPER_A && code <= CHAR_UPPER_Z ? code + 32 : code
}

function isWordBefore(source: string, index: number): boolean {
  if (index === 0) return false
  const code = source.charCodeAt(index - 1)
  return isAsciiAlnum(code) || code === CHAR_UNDERSCORE
}

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= CHAR_DIGIT_0 && code <= CHAR_DIGIT_9) ||
    (code >= CHAR_UPPER_A && code <= CHAR_UPPER_Z) ||
    (code >= CHAR_LOWER_A && code <= CHAR_LOWER_Z)
  )
}

/** GFM 邮箱本地部分：字母数字或 `.`、`-`、`_`、`+`。 */
function isEmailLocalChar(code: number): boolean {
  return (
    isAsciiAlnum(code) ||
    code === CHAR_DOT ||
    code === CHAR_MINUS ||
    code === CHAR_UNDERSCORE ||
    code === CHAR_PLUS
  )
}

/** GFM 邮箱域名部分：字母数字或 `-`、`_`；句点单独处理。 */
function isDomainChar(code: number): boolean {
  return isAsciiAlnum(code) || code === CHAR_MINUS || code === CHAR_UNDERSCORE
}
