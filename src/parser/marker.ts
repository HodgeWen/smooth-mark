import { consumeIndent, isSpaceOrTab, measureWhitespace, trimLineEnd } from './line'

/** ATX 标题的匹配结果。 */
export interface AtxHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6
  contentStart: number
  contentEnd: number
}

/** 围栏代码块起始行。 */
export interface FenceOpening {
  marker: number
  size: number
  indent: number
  info: string
}

/** 列表标记与该项目内容起始位置。 */
export interface ListMarker {
  ordered: boolean
  /** 有序列表的起始编号；无序列表固定为 1。 */
  start: number
  /** 无序列表的标记字符或有序列表的定界符（`.` / `)`）。 */
  delimiter: number
  /** 标记所在行首缩进列数。 */
  indent: number
  /** 项目内容需要保持的缩进列数，即内容起始的逻辑列。 */
  contentIndent: number
  /** 标记行上内容起始偏移；空项目等于行尾。 */
  contentStart: number
  /** 内容起始字符所在的实际绝对列；制表符跨越缩进边界时大于 `contentIndent`。 */
  contentColumn: number
  /** 标记后没有内容（可含空白）。 */
  blank: boolean
}

/** 引用块标记剥离结果。 */
export interface BlockquoteMarker {
  /** 内容起始偏移。 */
  contentStart: number
  /** 内容起始字符所在的实际绝对列。 */
  contentColumn: number
  /** 内容起始的逻辑列；与 `contentColumn` 的差值为需要补成空格的残列。 */
  contentBaseColumn: number
}

const CHAR_HASH = 35
const CHAR_BACKTICK = 96
const CHAR_TILDE = 126
const CHAR_ASTERISK = 42
const CHAR_MINUS = 45
const CHAR_PLUS = 43
const CHAR_UNDERSCORE = 95
const CHAR_EQUALS = 61
const CHAR_GT = 62
const CHAR_DOT = 46
const CHAR_CLOSE_PAREN = 41
const CHAR_DIGIT_0 = 48
const CHAR_DIGIT_9 = 57

export function matchAtxHeading(source: string, start: number, end: number): AtxHeading | null {
  let index = start
  let level = 0
  while (index < end && source.charCodeAt(index) === CHAR_HASH && level < 7) {
    level++
    index++
  }
  if (level === 0 || level > 6) return null
  if (index < end && !isSpaceOrTab(source.charCodeAt(index))) return null
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++

  let contentEnd = trimLineEnd(source, index, end)
  let tail = contentEnd
  while (tail > index && source.charCodeAt(tail - 1) === CHAR_HASH) tail--
  if (tail < contentEnd && (tail === index || isSpaceOrTab(source.charCodeAt(tail - 1)))) {
    contentEnd = tail
    while (contentEnd > index && isSpaceOrTab(source.charCodeAt(contentEnd - 1))) contentEnd--
  }
  return { level: level as AtxHeading['level'], contentStart: index, contentEnd }
}

export function matchFenceOpening(
  source: string,
  start: number,
  end: number,
  indent: number,
): FenceOpening | null {
  const marker = source.charCodeAt(start)
  if (marker !== CHAR_BACKTICK && marker !== CHAR_TILDE) return null
  let index = start
  while (index < end && source.charCodeAt(index) === marker) index++
  const size = index - start
  if (size < 3) return null
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++
  const infoStart = index
  const infoEnd = trimLineEnd(source, infoStart, end)
  if (marker === CHAR_BACKTICK) {
    for (let cursor = infoStart; cursor < infoEnd; cursor++) {
      if (source.charCodeAt(cursor) === CHAR_BACKTICK) return null
    }
  }
  return { marker, size, indent, info: source.slice(infoStart, infoEnd) }
}

export function isFenceClosing(
  source: string,
  start: number,
  end: number,
  marker: number,
  size: number,
  baseColumn = 0,
): boolean {
  let index = start
  let indent = 0
  let current = baseColumn
  while (index < end) {
    const code = source.charCodeAt(index)
    if (code === 32) {
      indent++
      current++
    } else if (code === 9) {
      const width = 4 - (current & 3)
      indent += width
      current += width
    } else {
      break
    }
    if (indent > 3) return false
    index++
  }
  let count = 0
  while (index < end && source.charCodeAt(index) === marker) {
    count++
    index++
  }
  if (count < size) return false
  while (index < end) {
    if (!isSpaceOrTab(source.charCodeAt(index))) return false
    index++
  }
  return true
}

export function isThematicBreak(source: string, start: number, end: number): boolean {
  let marker = 0
  let count = 0
  for (let index = start; index < end; index++) {
    const code = source.charCodeAt(index)
    if (code === 32 || code === 9) continue
    if (marker === 0) {
      if (code !== CHAR_ASTERISK && code !== CHAR_MINUS && code !== CHAR_UNDERSCORE) return false
      marker = code
    } else if (code !== marker) {
      return false
    }
    count++
  }
  return count >= 3
}

/** 返回 Setext 下划线对应的标题级别；不是下划线时返回 0。 */
export function matchSetextUnderline(source: string, start: number, end: number): 1 | 2 | 0 {
  if (start >= end) return 0
  const marker = source.charCodeAt(start)
  if (marker !== CHAR_EQUALS && marker !== CHAR_MINUS) return 0
  let index = start
  while (index < end && source.charCodeAt(index) === marker) index++
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++
  if (index < end) return 0
  return marker === CHAR_EQUALS ? 1 : 2
}

/**
 * `start` 已越过不超过 3 列的块缩进；`column` 为该位置的绝对列。
 * 返回剥离 `>` 与一个可选空白后的内容起点及列信息。
 */
export function matchBlockquoteMarker(
  source: string,
  start: number,
  end: number,
  column: number,
  baseColumn = 0,
): BlockquoteMarker | null {
  if (source.charCodeAt(start) !== CHAR_GT) return null
  let index = start + 1
  let current = baseColumn + column + 1
  let base = current
  if (index < end) {
    const code = source.charCodeAt(index)
    if (code === 32) {
      index++
      current++
      base = current
    } else if (code === 9) {
      // 制表符展开后只有一列属于标记定界符，其余列作为内容前导空白。
      const width = 4 - (current & 3)
      index++
      current += width
      base = baseColumn + column + 2
    }
  }
  return {
    contentStart: index,
    contentColumn: current - baseColumn,
    contentBaseColumn: base - baseColumn,
  }
}

/**
 * 解析列表标记。
 *
 * `start` 已越过不超过 3 列的块缩进；标记后必须是空白或行尾。
 * 标记后 1～4 列空白属于内容缩进，超过 4 列时只有 1 列作为缩进，
 * 其余空白留给内容（可形成缩进代码块）。列宽按标记所在绝对列展开。
 */
export function matchListMarker(
  source: string,
  start: number,
  end: number,
  indent: number,
  baseColumn = 0,
): ListMarker | null {
  const first = source.charCodeAt(start)
  let index: number
  let ordered: boolean
  let startNumber = 1
  let delimiter: number

  if (first === CHAR_MINUS || first === CHAR_PLUS || first === CHAR_ASTERISK) {
    ordered = false
    delimiter = first
    index = start + 1
  } else if (first >= CHAR_DIGIT_0 && first <= CHAR_DIGIT_9) {
    ordered = true
    startNumber = 0
    let digits = 0
    index = start
    while (index < end) {
      const code = source.charCodeAt(index)
      if (code < CHAR_DIGIT_0 || code > CHAR_DIGIT_9) break
      digits++
      if (digits > 9) return null
      startNumber = startNumber * 10 + (code - CHAR_DIGIT_0)
      index++
    }
    if (index >= end) return null
    delimiter = source.charCodeAt(index)
    if (delimiter !== CHAR_DOT && delimiter !== CHAR_CLOSE_PAREN) return null
    index++
  } else {
    return null
  }

  if (index < end && !isSpaceOrTab(source.charCodeAt(index))) return null

  const markerEndColumn = indent + (index - start)
  let blank = true
  let contentIndent = markerEndColumn + 1
  let contentStart = end
  let contentColumn = contentIndent

  if (index < end) {
    const whitespace = measureWhitespace(source, index, end, markerEndColumn, baseColumn)
    if (whitespace.start < end) {
      blank = false
      const columns = whitespace.column - markerEndColumn
      if (columns <= 4) {
        contentIndent = markerEndColumn + columns
        contentStart = whitespace.start
        contentColumn = whitespace.column
      } else {
        const consumed = consumeIndent(source, index, end, markerEndColumn, 1, baseColumn)
        contentIndent = markerEndColumn + 1
        contentStart = consumed.start
        contentColumn = consumed.column
      }
    }
  }

  return {
    ordered,
    start: startNumber,
    delimiter,
    indent,
    contentIndent,
    contentStart,
    contentColumn,
    blank,
  }
}

export function sameListKind(a: ListMarker, b: ListMarker): boolean {
  return a.ordered === b.ordered && a.delimiter === b.delimiter
}

/** 该列表项目是否能中断一个已有段落。 */
export function canInterruptParagraph(marker: ListMarker): boolean {
  if (marker.blank) return false
  return !marker.ordered || marker.start === 1
}

/** 行首容器语法是否可中断段落（标题/围栏/分隔线另行判断）。 */
export function isContainerInterrupt(
  source: string,
  contentStart: number,
  end: number,
  indent: number,
  baseColumn = 0,
): boolean {
  if (matchBlockquoteMarker(source, contentStart, end, indent, baseColumn) !== null) return true
  const marker = matchListMarker(source, contentStart, end, indent, baseColumn)
  return marker !== null && canInterruptParagraph(marker)
}
