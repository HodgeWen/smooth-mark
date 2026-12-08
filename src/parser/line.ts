const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32

/** 查找从 start 开始的下一个换行符位置，未找到时返回文本长度。 */
export function findLineBreak(source: string, start: number): number {
  const index = source.indexOf('\n', start)
  return index < 0 ? source.length : index
}

/** 去掉行尾 CR 后的内容结束位置。 */
export function lineContentEnd(source: string, lineBreak: number, start: number): number {
  return lineBreak > start && source.charCodeAt(lineBreak - 1) === CHAR_CR
    ? lineBreak - 1
    : lineBreak
}

/** 由换行符位置得到下一行起点。 */
export function nextLineStart(source: string, lineBreak: number): number {
  return lineBreak < source.length ? lineBreak + 1 : lineBreak
}

/** 由行内容结束位置得到下一行起点（兼容 CRLF / LF / 文件末尾）。 */
export function nextLineStartFromContentEnd(source: string, contentEnd: number): number {
  const length = source.length
  if (contentEnd >= length) return length
  const code = source.charCodeAt(contentEnd)
  if (code === CHAR_CR) return contentEnd + 1 < length ? contentEnd + 2 : length
  if (code === CHAR_LF) return contentEnd + 1
  return contentEnd
}

export function isSpaceOrTab(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB
}

/** 行内是否只有空白。 */
export function isBlankLine(source: string, start: number, end: number): boolean {
  for (let index = start; index < end; index++) {
    if (!isSpaceOrTab(source.charCodeAt(index))) return false
  }
  return true
}

/** 计算行首缩进列数，制表符按所在绝对列的 4 列制表位展开。 */
export function leadingIndent(source: string, start: number, end: number, baseColumn = 0): number {
  let index = start
  let columns = 0
  let current = baseColumn
  while (index < end) {
    const code = source.charCodeAt(index)
    if (code === CHAR_SPACE) {
      columns++
      current++
    } else if (code === CHAR_TAB) {
      const width = 4 - (current & 3)
      columns += width
      current += width
    } else {
      break
    }
    index++
  }
  return columns
}

/** 跳过至多 columns 列行首缩进，返回内容起始位置。 */
export function skipIndent(source: string, start: number, end: number, columns: number): number {
  let index = start
  let removed = 0
  while (index < end && removed < columns) {
    const code = source.charCodeAt(index)
    if (code === CHAR_SPACE) {
      removed++
    } else if (code === CHAR_TAB) {
      const next = removed + 4 - (removed & 3)
      index++
      removed = next
      continue
    } else {
      break
    }
    index++
  }
  return index
}

/**
 * 一次扫描同时给出行首缩进列数与越过至多 3 列后的内容起点。
 *
 * 结果写入共享临时对象：调用方在下一个缩进测量前消费完毕，
 * 期间不发生递归扫描，免去每行两次缩进遍历与结果对象分配。
 */
const indentResult = { indent: 0, contentStart: 0 }

export function measureIndent(
  source: string,
  start: number,
  end: number,
  baseColumn = 0,
): { indent: number; contentStart: number } {
  let index = start
  let columns = 0
  let current = baseColumn
  let skipped = start
  let removed = 0
  while (index < end) {
    const code = source.charCodeAt(index)
    if (code === CHAR_SPACE) {
      columns++
      current++
      if (removed < 3) {
        removed++
        index++
        skipped = index
        continue
      }
      index++
      continue
    }
    if (code === CHAR_TAB) {
      const width = 4 - (current & 3)
      columns += width
      current += width
      index++
      if (removed < 3) {
        removed += 4 - (removed & 3)
        skipped = index
      }
      continue
    }
    break
  }
  indentResult.indent = columns
  indentResult.contentStart = skipped
  return indentResult
}

/** 跳过全部行首空白，返回内容起始位置。 */
export function skipWhitespace(source: string, start: number, end: number): number {
  let index = start
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++
  return index
}

/** 从 start 起按列消费空白后的位置与实际列。 */
export interface ConsumedIndent {
  /** 消费后的字符索引。 */
  start: number
  /** 消费后所在的相对列；制表符跨越目标列时会大于目标。 */
  column: number
}

/**
 * 按相对列消费空白，制表符按绝对列展开。
 *
 * 结果写入共享临时对象：调用方都在下一次消费/测量前消费完毕，
 * 期间不发生递归扫描，免去每行一次结果对象分配。
 */
const consumedResult = { start: 0, column: 0 }

export function consumeIndent(
  source: string,
  start: number,
  end: number,
  column: number,
  columns: number,
  baseColumn = 0,
): ConsumedIndent {
  let index = start
  let current = baseColumn + column
  let remaining = columns
  while (index < end && remaining > 0) {
    const code = source.charCodeAt(index)
    if (code === CHAR_SPACE) {
      current++
      remaining--
    } else if (code === CHAR_TAB) {
      const width = 4 - (current & 3)
      current += width
      remaining -= width
    } else {
      break
    }
    index++
  }
  consumedResult.start = index
  consumedResult.column = current - baseColumn
  return consumedResult
}

/** 从 start 起消费全部空白后的位置与实际列。 */
const whitespaceResult = { start: 0, column: 0 }

export function measureWhitespace(
  source: string,
  start: number,
  end: number,
  column: number,
  baseColumn = 0,
): ConsumedIndent {
  let index = start
  let current = baseColumn + column
  while (index < end) {
    const code = source.charCodeAt(index)
    if (code === CHAR_SPACE) {
      current++
    } else if (code === CHAR_TAB) {
      current += 4 - (current & 3)
    } else {
      break
    }
    index++
  }
  whitespaceResult.start = index
  whitespaceResult.column = current - baseColumn
  return whitespaceResult
}

/**
 * 提取容器内容：把剥离后跨越边界的空白补成空格，其余字符原样保留。
 * 内容中的制表符由递归扫描携带的绝对列基线继续展开。
 */
export function extractContent(
  source: string,
  start: number,
  end: number,
  actualColumn: number,
  contentColumn: number,
): string {
  return actualColumn > contentColumn
    ? ' '.repeat(actualColumn - contentColumn) + source.slice(start, end)
    : source.slice(start, end)
}

/** 去掉行尾空格与制表符，返回新的结束位置。 */
export function trimLineEnd(source: string, start: number, end: number): number {
  let index = end
  while (index > start && isSpaceOrTab(source.charCodeAt(index - 1))) index--
  return index
}

/** 去掉字符串首尾空格与制表符。 */
export function trimSpace(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && isSpaceOrTab(value.charCodeAt(start))) start++
  while (end > start && isSpaceOrTab(value.charCodeAt(end - 1))) end--
  return start === 0 && end === value.length ? value : value.slice(start, end)
}
