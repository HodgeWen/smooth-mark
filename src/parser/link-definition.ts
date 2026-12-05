import type { DecodeEntity } from '../model'
import { decodeEscapesAndEntities } from './escape'
import {
  findLineBreak,
  isBlankLine,
  isSpaceOrTab,
  lineContentEnd,
  nextLineStart,
  nextLineStartFromContentEnd,
  skipIndent,
  skipWhitespace,
} from './line'

/** 已登记的链接引用定义。 */
export interface LinkDefinition {
  /** 规范化后的标签：Unicode case fold 并折叠空白。 */
  label: string
  destination: string
  title: string | null
}

export interface LinkDefinitionMatch {
  definition: LinkDefinition
  /** 定义消耗的最后一行之后的行起点。 */
  nextStart: number
}

interface ParsedTitle {
  value: string
  end: number
  lineEnd: number
}

const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_TAB = 9
const CHAR_BACKSLASH = 92
const CHAR_OPEN_BRACKET = 91
const CHAR_CLOSE_BRACKET = 93
const CHAR_COLON = 58
const CHAR_LT = 60
const CHAR_GT = 62
const CHAR_DOUBLE_QUOTE = 34
const CHAR_SINGLE_QUOTE = 39
const CHAR_OPEN_PAREN = 40
const CHAR_CLOSE_PAREN = 41
const MAX_LABEL_LENGTH = 999

/**
 * 从块起点尝试解析链接引用定义。
 *
 * `start` 已越过不超过 3 列的块缩进；标签允许跨行，
 * 目标与标题可紧随冒号或另起一行，续行缩进不受块缩进限制。
 */
export function matchLinkDefinition(
  source: string,
  start: number,
  decodeEntity: DecodeEntity | null = null,
): LinkDefinitionMatch | null {
  if (source.charCodeAt(start) !== CHAR_OPEN_BRACKET) return null

  let index = start + 1
  const labelStart = index
  let labelEnd = -1
  let escaped = false
  let hasContent = false
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (escaped) {
      escaped = false
      if (!isLabelWhitespace(code)) hasContent = true
      index++
      continue
    }
    if (code === CHAR_BACKSLASH) {
      escaped = true
      hasContent = true
      index++
      continue
    }
    if (code === CHAR_OPEN_BRACKET) return null
    if (code === CHAR_CLOSE_BRACKET) {
      labelEnd = index
      break
    }
    if (isLabelWhitespace(code)) {
      if (
        (code === CHAR_LF || (code === CHAR_CR && source.charCodeAt(index + 1) !== CHAR_LF)) &&
        followingLineIsBlank(source, index)
      ) {
        return null
      }
    } else {
      hasContent = true
    }
    index++
  }
  if (labelEnd < 0 || !hasContent) return null
  if (labelEnd - labelStart > MAX_LABEL_LENGTH) return null
  if (source.charCodeAt(labelEnd + 1) !== CHAR_COLON) return null

  index = labelEnd + 2
  const colonBreak = findLineBreak(source, index)
  let contentEnd = lineContentEnd(source, colonBreak, index)
  let lineAfter = nextLineStart(source, colonBreak)

  while (index < contentEnd && isSpaceOrTab(source.charCodeAt(index))) index++

  // 目标可以换到下一行，但中间不能有空行；续行可任意缩进。
  if (index === contentEnd) {
    if (lineAfter >= source.length) return null
    const nextBreak = findLineBreak(source, lineAfter)
    const nextEnd = lineContentEnd(source, nextBreak, lineAfter)
    if (isBlankLine(source, lineAfter, nextEnd)) return null
    index = skipWhitespace(source, lineAfter, nextEnd)
    contentEnd = nextEnd
    lineAfter = nextLineStart(source, nextBreak)
  }

  let destination: string
  if (source.charCodeAt(index) === CHAR_LT) {
    const destinationStart = ++index
    let closed = false
    let destinationEscaped = false
    while (index < contentEnd) {
      const code = source.charCodeAt(index)
      if (destinationEscaped) {
        destinationEscaped = false
        index++
        continue
      }
      if (code === CHAR_BACKSLASH) {
        destinationEscaped = true
        index++
        continue
      }
      if (code === CHAR_GT) {
        closed = true
        break
      }
      if (code === CHAR_LT) return null
      index++
    }
    if (!closed) return null
    destination = decodeEscapesAndEntities(source.slice(destinationStart, index), decodeEntity)
    index++
  } else {
    const destinationStart = index
    let depth = 0
    while (index < contentEnd) {
      const code = source.charCodeAt(index)
      if (isSpaceOrTab(code) || code < 32 || code === 127) break
      if (
        code === CHAR_BACKSLASH &&
        index + 1 < contentEnd &&
        isAsciiPunctuation(source.charCodeAt(index + 1))
      ) {
        index += 2
        continue
      }
      if (code === CHAR_OPEN_PAREN) {
        depth++
      } else if (code === CHAR_CLOSE_PAREN) {
        if (depth === 0) return null
        depth--
      }
      index++
    }
    if (index === destinationStart || depth !== 0) return null
    destination = decodeEscapesAndEntities(source.slice(destinationStart, index), decodeEntity)
  }

  const afterDestination = index
  while (index < contentEnd && isSpaceOrTab(source.charCodeAt(index))) index++

  let title: string | null = null
  if (index < contentEnd) {
    const code = source.charCodeAt(index)
    if (code !== CHAR_DOUBLE_QUOTE && code !== CHAR_SINGLE_QUOTE && code !== CHAR_OPEN_PAREN) {
      return null
    }
    if (index === afterDestination) return null
    const parsed = parseTitle(source, index, contentEnd, decodeEntity)
    if (!parsed) return null
    title = parsed.value
    contentEnd = parsed.lineEnd
    lineAfter = nextLineStartFromContentEnd(source, contentEnd)
  } else if (lineAfter > contentEnd) {
    // 标题可选择另起一行；解析失败时定义在目标行结束。
    const nextBreak = findLineBreak(source, lineAfter)
    const nextEnd = lineContentEnd(source, nextBreak, lineAfter)
    if (!isBlankLine(source, lineAfter, nextEnd)) {
      const titleStart = skipWhitespace(source, lineAfter, nextEnd)
      const code = source.charCodeAt(titleStart)
      if (code === CHAR_DOUBLE_QUOTE || code === CHAR_SINGLE_QUOTE || code === CHAR_OPEN_PAREN) {
        const parsed = parseTitle(source, titleStart, nextEnd, decodeEntity)
        if (parsed) {
          title = parsed.value
          contentEnd = parsed.lineEnd
          lineAfter = nextLineStartFromContentEnd(source, contentEnd)
        }
      }
    }
  }

  return {
    definition: {
      label: normalizeLabel(source.slice(labelStart, labelEnd)),
      destination,
      title,
    },
    nextStart: lineAfter,
  }
}

/** 当前行结束位置之后的一行是否为空行；用于拒绝跨空行的标签。 */
function followingLineIsBlank(source: string, lineEnding: number): boolean {
  let index = lineEnding + 1
  if (source.charCodeAt(lineEnding) === CHAR_CR && source.charCodeAt(index) === CHAR_LF) index++
  while (index < source.length && isSpaceOrTab(source.charCodeAt(index))) index++
  return (
    index >= source.length ||
    source.charCodeAt(index) === CHAR_LF ||
    source.charCodeAt(index) === CHAR_CR
  )
}

function isLabelWhitespace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR
}

function parseTitle(
  source: string,
  start: number,
  lineEnd: number,
  decodeEntity: DecodeEntity | null,
): ParsedTitle | null {
  const opener = source.charCodeAt(start)
  const closer = opener === CHAR_OPEN_PAREN ? CHAR_CLOSE_PAREN : opener
  let segmentStart = start + 1
  let index = segmentStart
  let value = ''
  let currentEnd = lineEnd

  while (true) {
    let escaped = false
    while (index < currentEnd) {
      const code = source.charCodeAt(index)
      if (escaped) {
        escaped = false
        index++
        continue
      }
      if (code === CHAR_BACKSLASH) {
        escaped = true
        index++
        continue
      }
      if (code === closer) {
        value += source.slice(segmentStart, index)
        let after = index + 1
        while (after < currentEnd && isSpaceOrTab(source.charCodeAt(after))) after++
        if (after < currentEnd) return null
        return {
          value: decodeEscapesAndEntities(value, decodeEntity),
          end: index + 1,
          lineEnd: currentEnd,
        }
      }
      index++
    }

    const nextStart = nextLineStartFromContentEnd(source, currentEnd)
    if (nextStart >= source.length) return null
    const nextBreak = findLineBreak(source, nextStart)
    const nextEnd = lineContentEnd(source, nextBreak, nextStart)
    if (isBlankLine(source, nextStart, nextEnd)) return null
    value += source.slice(segmentStart, currentEnd) + '\n'
    currentEnd = nextEnd
    index = skipIndent(source, nextStart, nextEnd, 3)
    segmentStart = index
  }
}

export function normalizeLabel(value: string): string {
  let result = ''
  let pendingSpace = false
  let index = 0
  while (index < value.length) {
    const code = value.charCodeAt(index)
    if (code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR) {
      pendingSpace = result.length > 0
      index++
      continue
    }
    if (pendingSpace) {
      result += ' '
      pendingSpace = false
    }
    result += value[index]
    index++
  }
  return caseFold(result)
}

/**
 * 近似 Unicode case fold。
 *
 * 单次小写无法让 `ẞ` 与 `SS` 归一，借助大小写往返覆盖常见展开；
 * 不做反转义：标签匹配基于原文，`\!` 与 `!` 不相等。
 */
function caseFold(value: string): string {
  return value.toLowerCase().toUpperCase().toLowerCase()
}

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  )
}
