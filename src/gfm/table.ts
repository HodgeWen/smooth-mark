import type { TableAlignment, TableCellNode, TableNode, TableRowNode } from '../model'
import { setBlockBounds, takeBlockResume } from '../parser/block-bounds'
import type { BlockExtension } from '../parser/extension'
import { parseInline } from '../parser/inline'
import {
  findLineBreak,
  isBlankLine,
  isSpaceOrTab,
  leadingIndent,
  lineContentEnd,
  nextLineStart,
  skipIndent,
  trimSpace,
} from '../parser/line'
import {
  isThematicBreak,
  matchAtxHeading,
  matchBlockquoteMarker,
  matchFenceOpening,
  matchListMarker,
} from '../parser/marker'
import { baseAt } from '../parser/state'
import { setNodeSource } from '../parser/node-source'
import type { ScanState } from '../parser/state'

const CHAR_COLON = 58
const CHAR_BACKSLASH = 92
const CHAR_PIPE = 124
const CHAR_MINUS = 45

interface TableOpening {
  header: string[]
  align: (TableAlignment | null)[]
  /** 分隔行之后的正文起点。 */
  bodyStart: number
}

/**
 * GFM 表格块。
 *
 * 表头与分隔行同时完整时才能确认表格；表头与已换行的正文行在节点层立即闭合，
 * 仅最后一行未换行的正文保持活跃，流式重算由通用节点对账沿用原引用。
 */
export const tableBlock: BlockExtension = {
  triggers: '|',
  triggerAnywhere: true,
  canStart(state, start, lineEnd, nextStart) {
    return matchTableOpening(state, start, lineEnd, nextStart) !== null
  },
  parse(state, start, lineEnd, nextStart) {
    const opening = matchTableOpening(state, start, lineEnd, nextStart)
    if (opening === null) return nextStart

    const source = state.source
    // beginBlock 记录的是行起点，此处 start 已剥离行首缩进，回退同行空白得到行起点。
    let blockStart = start
    while (blockStart > 0 && isSpaceOrTab(source.charCodeAt(blockStart - 1))) blockStart--
    const hinted = blockStart === state.resumeAt ? takeBlockResume<TableNode>(state, 'table') : null
    // 表头行永远位于复用前缀里，窗口不可能从表头开始。
    const resume = hinted !== null && hinted.from >= 1 ? hinted : null

    const node: TableNode = {
      id: state.context.nextId++,
      version: 0,
      closed: false,
      type: 'table',
      align: opening.align,
      children: [],
    }
    let childStarts: number[]
    let lineStart: number
    let shift = 0
    if (resume === null) {
      childStarts = [blockStart]
      lineStart = opening.bodyStart
      node.children.push(createRow(state, opening.header, opening.align, true, true))
    } else {
      // 窗口首行的续解析源码起点 = 真实偏移 − 平移量，恰好是两行 opening 之后。
      shift = resume.shift
      childStarts = resume.childStarts
      lineStart = childStarts[resume.from] - shift
      node.children = resume.node.children.slice(0, resume.from)
      childStarts.length = resume.from
    }
    let closed = state.closed
    while (lineStart < source.length) {
      const lineBreak = findLineBreak(source, lineStart)
      const lineEnd = lineContentEnd(source, lineBreak, lineStart)
      if (isBlankLine(source, lineStart, lineEnd)) {
        closed = true
        break
      }
      const nextStart = nextLineStart(source, lineBreak)
      if (startsBlock(state, lineStart, lineEnd)) {
        closed = true
        break
      }
      const contentStart = skipIndent(source, lineStart, lineEnd, 3)
      const cells = splitRow(source, contentStart, lineEnd)
      const rowClosed = state.closed || lineBreak < source.length
      childStarts.push(lineStart + shift)
      node.children.push(createRow(state, cells, opening.align, false, rowClosed))
      lineStart = nextStart
    }

    node.closed = closed
    setBlockBounds(node, childStarts)
    state.nodes.push(node)
    return lineStart
  },
}

function matchTableOpening(
  state: ScanState,
  start: number,
  lineEnd: number,
  nextStart: number,
): TableOpening | null {
  const source = state.source
  if (nextStart >= source.length) return null
  if (!containsPipe(source, start, lineEnd)) return null

  const delimiterBreak = findLineBreak(source, nextStart)
  const delimiterEnd = lineContentEnd(source, delimiterBreak, nextStart)
  // 分隔行尚未换行时后续分片仍可能改写它，暂不确认表格。
  if (!state.closed && delimiterBreak >= source.length) return null
  const indent = leadingIndent(source, nextStart, delimiterEnd, baseAt(state, nextStart))
  if (indent >= 4) return null
  const delimiterStart = skipIndent(source, nextStart, delimiterEnd, 3)
  if (!containsPipe(source, delimiterStart, delimiterEnd)) return null

  const header = splitRow(source, start, lineEnd)
  const align = parseAlignments(splitRow(source, delimiterStart, delimiterEnd))
  if (align === null || header.length === 0 || align.length !== header.length) return null
  return {
    header,
    align,
    bodyStart: nextLineStart(source, delimiterBreak),
  }
}

function createRow(
  state: ScanState,
  cells: readonly string[],
  align: readonly (TableAlignment | null)[],
  header: boolean,
  closed: boolean,
): TableRowNode {
  const children: TableCellNode[] = []
  for (let index = 0; index < align.length; index++) {
    const cellAlign = align[index]
    // 去首尾空白内联：每个单元格一次，trimSpace 的调用开销可观。
    let cell = cells[index] ?? ''
    let start = 0
    let end = cell.length
    while (start < end && isSpaceOrTab(cell.charCodeAt(start))) start++
    while (end > start && isSpaceOrTab(cell.charCodeAt(end - 1))) end--
    if (start !== 0 || end !== cell.length) cell = cell.slice(start, end)
    const source = unescapePipes(cell)
    const cellNode: TableCellNode = {
      id: state.context.nextId++,
      version: 0,
      closed,
      type: 'tableCell',
      align: cellAlign,
      children: parseInline(source, state.context, {
        closed,
        streamReuse: state.context.trackStreamState,
      }),
    }
    if (state.context.trackStreamState && !closed) setNodeSource(cellNode, source)
    children.push(cellNode)
  }
  return {
    id: state.context.nextId++,
    version: 0,
    closed,
    type: 'tableRow',
    header,
    children,
  }
}

/** 按未转义竖线拆分一行；首尾各一个可选竖线不计入空单元格。 */
function splitRow(source: string, start: number, end: number): string[] {
  let first = start
  let last = end
  while (first < last && isSpaceOrTab(source.charCodeAt(first))) first++
  while (last > first && isSpaceOrTab(source.charCodeAt(last - 1))) last--

  if (source.charCodeAt(first) === CHAR_PIPE) first++
  if (
    last > first &&
    source.charCodeAt(last - 1) === CHAR_PIPE &&
    !isEscaped(source, last - 1, first)
  ) {
    last--
  }

  const cells: string[] = []
  let cellStart = first
  let escaped = false
  for (let index = first; index < last; index++) {
    const code = source.charCodeAt(index)
    if (code === CHAR_BACKSLASH) {
      escaped = !escaped
      continue
    }
    if (code === CHAR_PIPE && !escaped) {
      cells.push(source.slice(cellStart, index))
      cellStart = index + 1
    }
    escaped = false
  }
  cells.push(source.slice(cellStart, last))
  return cells
}

/**
 * 还原单元格内被转义的竖线。
 *
 * GFM 在行内解析前统一去掉 `\|` 的转义反斜杠，因此代码跨度内也得到字面 `|`；
 * 仅去掉紧邻竖线的一个反斜杠，其余转义仍交给行内解析器处理。
 */
function unescapePipes(value: string): string {
  if (value.indexOf('|') < 0) return value
  let result = ''
  let index = 0
  while (index < value.length) {
    if (value.charCodeAt(index) === CHAR_BACKSLASH && value.charCodeAt(index + 1) === CHAR_PIPE) {
      result += '|'
      index += 2
      continue
    }
    result += value[index]
    index++
  }
  return result
}

/** 分隔行单元格必须只含连字符与可选两侧冒号，至少一个连字符。 */
function parseAlignments(cells: readonly string[]): (TableAlignment | null)[] | null {
  const align: (TableAlignment | null)[] = []
  for (const raw of cells) {
    const cell = trimSpace(raw)
    let start = 0
    let end = cell.length
    let left = false
    let right = false
    if (cell.charCodeAt(start) === CHAR_COLON) {
      left = true
      start++
    }
    if (end > start && cell.charCodeAt(end - 1) === CHAR_COLON) {
      right = true
      end--
    }
    if (end <= start) return null
    for (let index = start; index < end; index++) {
      if (cell.charCodeAt(index) !== CHAR_MINUS) return null
    }
    align.push(left && right ? 'center' : left ? 'left' : right ? 'right' : null)
  }
  return align
}

function containsPipe(source: string, start: number, end: number): boolean {
  let escaped = false
  for (let index = start; index < end; index++) {
    const code = source.charCodeAt(index)
    if (code === CHAR_BACKSLASH) {
      escaped = !escaped
      continue
    }
    if (code === CHAR_PIPE && !escaped) return true
    escaped = false
  }
  return false
}

function isEscaped(source: string, index: number, start: number): boolean {
  let count = 0
  for (let cursor = index - 1; cursor >= start; cursor--) {
    if (source.charCodeAt(cursor) !== CHAR_BACKSLASH) break
    count++
  }
  return count % 2 === 1
}

/** 表格正文遇到空行或其他块起始语法即结束。 */
function startsBlock(state: ScanState, lineStart: number, lineEnd: number): boolean {
  const source = state.source
  const base = baseAt(state, lineStart)
  const indent = leadingIndent(source, lineStart, lineEnd, base)
  if (indent >= 4) return true
  const contentStart = skipIndent(source, lineStart, lineEnd, 3)
  if (matchAtxHeading(source, contentStart, lineEnd)) return true
  if (matchFenceOpening(source, contentStart, lineEnd, indent)) return true
  if (isThematicBreak(source, contentStart, lineEnd)) return true
  if (matchBlockquoteMarker(source, contentStart, lineEnd, indent, base) !== null) return true
  return matchListMarker(source, contentStart, lineEnd, indent, base) !== null
}
