import type { DecodeEntity } from '../model'
import { matchEntity } from './entity'

const CHAR_AMPERSAND = 38
const CHAR_BACKSLASH = 92

/**
 * 按源码顺序处理反斜杠转义与实体引用。
 *
 * 单遍解码保证 `\&amp;` 等被转义的 `&` 不会再次按实体展开。
 */
export function decodeEscapesAndEntities(raw: string, decodeEntity: DecodeEntity | null): string {
  if (raw.indexOf('\\') < 0 && raw.indexOf('&') < 0) return raw
  let value = ''
  let index = 0
  while (index < raw.length) {
    const code = raw.charCodeAt(index)
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(raw.charCodeAt(index + 1))) {
      value += raw[index + 1]
      index += 2
      continue
    }
    if (code === CHAR_AMPERSAND) {
      const entity = matchEntity(raw, index, decodeEntity)
      if (entity !== null) {
        value += entity.value
        index = entity.end
        continue
      }
    }
    value += raw[index]
    index++
  }
  return value
}

/** ASCII 标点（CommonMark 可转义字符类），供各解析模块共用。 */
export function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  )
}
