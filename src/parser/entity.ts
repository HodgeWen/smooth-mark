import type { DecodeEntity } from '../model'

/** 内置高频 HTML 命名实体；完整 HTML5 实体大表不在范围内。 */
const NAMED_ENTITIES = new Map<string, string>([
  ["amp", '&'],
  ["lt", '<'],
  ["gt", '>'],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", '\u00a0'],
  ["ensp", '\u2002'],
  ["emsp", '\u2003'],
  ["thinsp", '\u2009'],
  ["copy", '\u00a9'],
  ["reg", '\u00ae'],
  ["trade", '\u2122'],
  ["hellip", '\u2026'],
  ["mdash", '\u2014'],
  ["ndash", '\u2013'],
  ["lsquo", '\u2018'],
  ["rsquo", '\u2019'],
  ["ldquo", '\u201c'],
  ["rdquo", '\u201d'],
  ["laquo", '\u00ab'],
  ["raquo", '\u00bb'],
  ["times", '\u00d7'],
  ["divide", '\u00f7'],
  ["plusmn", '\u00b1'],
  ["deg", '\u00b0'],
  ["micro", '\u00b5'],
  ["para", '\u00b6'],
  ["sect", '\u00a7'],
  ["middot", '\u00b7'],
  ["bull", '\u2022'],
  ["dagger", '\u2020'],
  ["Dagger", '\u2021'],
  ["permil", '\u2030'],
  ["prime", '\u2032'],
  ["Prime", '\u2033'],
  ["larr", '\u2190'],
  ["rarr", '\u2192'],
  ["uarr", '\u2191'],
  ["darr", '\u2193'],
  ["harr", '\u2194'],
  ["lArr", '\u21d0'],
  ["rArr", '\u21d2'],
  ["uArr", '\u21d1'],
  ["dArr", '\u21d3'],
  ["hArr", '\u21d4'],
  ["forall", '\u2200'],
  ["exist", '\u2203'],
  ["empty", '\u2205'],
  ["nabla", '\u2207'],
  ["isin", '\u2208'],
  ["notin", '\u2209'],
  ["ni", '\u220b'],
  ["prod", '\u220f'],
  ["sum", '\u2211'],
  ["minus", '\u2212'],
  ["lowast", '\u2217'],
  ["radic", '\u221a'],
  ["prop", '\u221d'],
  ["infin", '\u221e'],
  ["ang", '\u2220'],
  ["and", '\u2227'],
  ["or", '\u2228'],
  ["cap", '\u2229'],
  ["cup", '\u222a'],
  ["int", '\u222b'],
  ["there4", '\u2234'],
  ["sim", '\u223c'],
  ["cong", '\u2245'],
  ["asymp", '\u2248'],
  ["ne", '\u2260'],
  ["equiv", '\u2261'],
  ["le", '\u2264'],
  ["ge", '\u2265'],
  ["sub", '\u2282'],
  ["sup", '\u2283'],
  ["nsub", '\u2284'],
  ["sube", '\u2286'],
  ["supe", '\u2287'],
  ["oplus", '\u2295'],
  ["otimes", '\u2297'],
  ["perp", '\u22a5'],
  ["sdot", '\u22c5'],
  ["lceil", '\u2308'],
  ["rceil", '\u2309'],
  ["lfloor", '\u230a'],
  ["rfloor", '\u230b'],
  ["loz", '\u25ca'],
  ["spades", '\u2660'],
  ["clubs", '\u2663'],
  ["hearts", '\u2665'],
  ["diams", '\u2666'],
])

const CHAR_SEMICOLON = 59
const CHAR_HASH = 35
const MAX_NAMED_ENTITY_LENGTH = 32
const MAX_DECIMAL_DIGITS = 7
const MAX_HEX_DIGITS = 6
const REPLACEMENT_CHARACTER = '\ufffd'

export interface EntityMatch {
  /** 解码后的替换文本。 */
  value: string
  /** 实体结束后的下一个字符位置。 */
  end: number
}

/**
 * 从 `start` 的 `&` 开始匹配一个字符引用。
 *
 * 命名字符引用先查内置表，未命中时交给外部钩子；两者都不认识或语法不完整时
 * 返回 null，由调用方保留原始文本。
 */
export function matchEntity(
  source: string,
  start: number,
  decodeEntity?: DecodeEntity | null,
): EntityMatch | null {
  if (source.charCodeAt(start + 1) === CHAR_HASH) {
    return matchNumericReference(source, start)
  }
  return matchNamedReference(source, start, decodeEntity)
}

function matchNumericReference(source: string, start: number): EntityMatch | null {
  let index = start + 2
  let hex = false
  const marker = source.charCodeAt(index)
  if (marker === 120 || marker === 88) {
    hex = true
    index++
  }

  const digitsStart = index
  const maxDigits = hex ? MAX_HEX_DIGITS : MAX_DECIMAL_DIGITS
  while (index < source.length && index - digitsStart < maxDigits) {
    const code = source.charCodeAt(index)
    if (hex ? isHexDigit(code) : isDecimalDigit(code)) {
      index++
    } else {
      break
    }
  }
  const digitCount = index - digitsStart
  if (digitCount === 0 || source.charCodeAt(index) !== CHAR_SEMICOLON) return null

  const value = Number.parseInt(source.slice(digitsStart, index), hex ? 16 : 10)
  return { value: decodeCodePoint(value), end: index + 1 }
}

function matchNamedReference(
  source: string,
  start: number,
  decodeEntity?: DecodeEntity | null,
): EntityMatch | null {
  let index = start + 1
  const nameStart = index
  while (index < source.length && index - nameStart < MAX_NAMED_ENTITY_LENGTH) {
    const code = source.charCodeAt(index)
    if (!isAsciiLetter(code) && !isDecimalDigit(code)) break
    index++
  }
  const nameLength = index - nameStart
  if (nameLength < 2 || source.charCodeAt(index) !== CHAR_SEMICOLON) return null

  const name = source.slice(nameStart, index)
  const builtin = NAMED_ENTITIES.get(name)
  const decoded = builtin !== undefined ? builtin : decodeEntity?.(name)
  if (decoded === null || decoded === undefined) return null
  return { value: decoded, end: index + 1 }
}

function decodeCodePoint(value: number): string {
  if (value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
    return REPLACEMENT_CHARACTER
  }
  return String.fromCodePoint(value)
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isDecimalDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

function isHexDigit(code: number): boolean {
  return isDecimalDigit(code) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102)
}
