import {
  findLineBreak,
  isBlankLine,
  isSpaceOrTab,
  leadingIndent,
  lineContentEnd,
  nextLineStart,
  nextLineStartFromContentEnd,
  skipIndent,
} from './line'

/** 已登记的链接引用定义。 */
export interface LinkDefinition {
  /** 规范化后的标签：折叠空白并转为小写。 */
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
 * 尝试从一行块起点解析链接引用定义。
 *
 * `start` 已越过不超过 3 列的块缩进；定义最多跨三行
 * （标签行、目标行、标题行），标题本身允许继续换行。
 */
export function matchLinkDefinition(
  source: string,
  start: number,
  firstLineEnd: number,
): LinkDefinitionMatch | null {
  if (source.charCodeAt(start) !== CHAR_OPEN_BRACKET) return null

  let index = start + 1
  const labelStart = index
  let labelEnd = -1
  let escaped = false
  while (index < firstLineEnd) {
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
    if (code === CHAR_CLOSE_BRACKET) {
      labelEnd = index
      index++
      break
    }
    if (code === CHAR_OPEN_BRACKET) return null
    index++
  }
  if (labelEnd < 0) return null
  const labelLength = labelEnd - labelStart
  if (labelLength === 0 || labelLength > MAX_LABEL_LENGTH) return null
  if (source.charCodeAt(index) !== CHAR_COLON) return null
  index++
  while (index < firstLineEnd && isSpaceOrTab(source.charCodeAt(index))) index++

  let lineEnd = firstLineEnd
  let lineAfter = nextLineStartFromContentEnd(source, lineEnd)

  // 目标可以换到下一行，但中间不能有空行。
  if (index === lineEnd) {
    if (lineAfter === lineEnd) return null
    const nextBreak = findLineBreak(source, lineAfter)
    const nextEnd = lineContentEnd(source, nextBreak, lineAfter)
    if (isBlankLine(source, lineAfter, nextEnd)) return null
    if (leadingIndent(source, lineAfter, nextEnd) >= 4) return null
    index = skipIndent(source, lineAfter, nextEnd, 3)
    lineEnd = nextEnd
    lineAfter = nextLineStart(source, nextBreak)
  }

  let destination: string
  if (source.charCodeAt(index) === CHAR_LT) {
    const destinationStart = ++index
    let closed = false
    let destinationEscaped = false
    while (index < lineEnd) {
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
    destination = unescapeBackslashes(source.slice(destinationStart, index))
    index++
  } else {
    const destinationStart = index
    while (index < lineEnd) {
      const code = source.charCodeAt(index)
      if (isSpaceOrTab(code)) break
      if (code < 32) return null
      if (code === CHAR_BACKSLASH && index + 1 < lineEnd) {
        index += 2
        continue
      }
      index++
    }
    if (index === destinationStart) return null
    destination = unescapeBackslashes(source.slice(destinationStart, index))
  }

  while (index < lineEnd && isSpaceOrTab(source.charCodeAt(index))) index++

  let title: string | null = null
  if (index < lineEnd) {
    const code = source.charCodeAt(index)
    if (code !== CHAR_DOUBLE_QUOTE && code !== CHAR_SINGLE_QUOTE && code !== CHAR_OPEN_PAREN) {
      return null
    }
    const parsed = parseTitle(source, index, lineEnd)
    if (!parsed) return null
    title = parsed.value
    lineEnd = parsed.lineEnd
    lineAfter = nextLineStartFromContentEnd(source, lineEnd)
  } else if (lineAfter > lineEnd) {
    // 标题可选择另起一行；解析失败时定义在目标行结束。
    const nextBreak = findLineBreak(source, lineAfter)
    const nextEnd = lineContentEnd(source, nextBreak, lineAfter)
    if (!isBlankLine(source, lineAfter, nextEnd)) {
      const indent = leadingIndent(source, lineAfter, nextEnd)
      if (indent < 4) {
        const titleStart = skipIndent(source, lineAfter, nextEnd, 3)
        const code = source.charCodeAt(titleStart)
        if (code === CHAR_DOUBLE_QUOTE || code === CHAR_SINGLE_QUOTE || code === CHAR_OPEN_PAREN) {
          const parsed = parseTitle(source, titleStart, nextEnd)
          if (parsed) {
            title = parsed.value
            lineEnd = parsed.lineEnd
            lineAfter = nextLineStartFromContentEnd(source, lineEnd)
          }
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

function parseTitle(source: string, start: number, lineEnd: number): ParsedTitle | null {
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
        return { value: unescapeBackslashes(value), end: index + 1, lineEnd: currentEnd }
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

function normalizeLabel(value: string): string {
  let result = ''
  let pendingSpace = false
  let index = 0
  while (index < value.length) {
    let code = value.charCodeAt(index)
    if (code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR) {
      pendingSpace = result.length > 0
      index++
      continue
    }
    if (
      code === CHAR_BACKSLASH &&
      index + 1 < value.length &&
      isAsciiPunctuation(value.charCodeAt(index + 1))
    ) {
      index++
      code = value.charCodeAt(index)
    }
    if (pendingSpace) {
      result += ' '
      pendingSpace = false
    }
    if (code >= 65 && code <= 90) code += 32
    result += String.fromCharCode(code)
    index++
  }
  return result
}

function unescapeBackslashes(value: string): string {
  if (value.indexOf('\\') < 0) return value
  let result = ''
  let index = 0
  while (index < value.length) {
    const code = value.charCodeAt(index)
    if (
      code === CHAR_BACKSLASH &&
      index + 1 < value.length &&
      isAsciiPunctuation(value.charCodeAt(index + 1))
    ) {
      index++
      result += value[index]
    } else {
      result += value[index]
    }
    index++
  }
  return result
}

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  )
}
