import type { BlockNode, BlockquoteNode, ListItemNode, ListNode } from '../model'
import { matchTaskList } from './extension'
import {
  consumeIndent,
  extractContent,
  findLineBreak,
  isBlankLine,
  leadingIndent,
  lineContentEnd,
  nextLineStart,
  skipIndent,
  skipWhitespace,
} from './line'
import {
  isThematicBreak,
  matchAtxHeading,
  matchBlockquoteMarker,
  matchFenceOpening,
  matchListMarker,
  sameListKind,
} from './marker'
import type { ListMarker } from './marker'
import { createContext } from './state'
import { baseAt } from './state'
import type { LooseTracker, ScanBlocks, ScanState } from './state'

interface InnerSource {
  source: string
  /** 由容器剥离出的惰性续行起点，供内层段落跳过 Setext 判定。 */
  lazyStarts: Set<number> | null
  /** 内层各行逻辑 0 列对应的文档绝对列。 */
  lineBases: Map<number, number>
}

interface CollectedItem {
  lines: string[]
  lazyLines: boolean[]
  lineBases: number[]
  trailingBreak: boolean
  /** 项目结束后下一行的起点。 */
  next: number
  /** 下一行是同类列表项时返回其标记。 */
  sibling: ListMarker | null
  /** 项目末尾、下一项之前存在空行。 */
  blankBeforeNext: boolean
  /** 项目结束时末尾存在被消费的空行。 */
  trailingBlank: boolean
  /** 是否因遇到后续行而确定结束（false 表示消费到文本末尾）。 */
  endedByLine: boolean
  /** 任务列表状态；普通列表项为 null。 */
  checked: boolean | null
}

/**
 * 解析引用块：剥离 `>` 前缀后递归扫描内部块。
 *
 * 无 `>` 的非空行仅在其能续接内部开放段落时作为惰性续行收编；
 * 空行或新块起始行会终结引用。惰性行向内层标记，避免把 `===`
 * 这类行误判为 Setext 下划线。
 */
export function parseBlockquote(state: ScanState, start: number, scan: ScanBlocks): number {
  const source = state.source
  const node: BlockquoteNode = {
    id: state.context.nextId++,
    version: 0,
    closed: false,
    type: 'blockquote',
    children: [],
  }
  state.nodes.push(node)

  const lines: string[] = []
  const lazyLines: boolean[] = []
  const lineBases: number[] = []
  let trailingBreak = false
  let lineStart = start
  let terminated = false
  let innerDirty = true
  let lazyOpen = false
  let inner = buildSource(lines, lazyLines, lineBases, trailingBreak)

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      terminated = true
      break
    }

    if (state.lazyStarts?.has(lineStart) === true) {
      if (innerDirty) {
        inner = buildSource(lines, lazyLines, lineBases, trailingBreak)
        lazyOpen = hasOpenParagraph(state, scan, inner)
        innerDirty = false
      }
      if (!lazyOpen) {
        terminated = true
        break
      }
      lines.push(source.slice(lineStart, lineEnd))
      lazyLines.push(true)
      lineBases.push(baseAt(state, lineStart))
      trailingBreak = lineBreak < source.length
      lineStart = nextStart
      continue
    }

    const lineBase = baseAt(state, lineStart)
    const indent = leadingIndent(source, lineStart, lineEnd, lineBase)
    const contentStart = skipIndent(source, lineStart, lineEnd, 3)
    if (indent <= 3) {
      const marker = matchBlockquoteMarker(source, contentStart, lineEnd, indent, lineBase)
      if (marker !== null) {
        lines.push(
          extractContent(
            source,
            marker.contentStart,
            lineEnd,
            marker.contentColumn,
            marker.contentBaseColumn,
          ),
        )
        lazyLines.push(state.lazyStarts?.has(lineStart) === true)
        lineBases.push(lineBase + marker.contentBaseColumn)
        trailingBreak = lineBreak < source.length
        innerDirty = true
        lineStart = nextStart
        continue
      }
    }

    if (innerDirty) {
      inner = buildSource(lines, lazyLines, lineBases, trailingBreak)
      lazyOpen = hasOpenParagraph(state, scan, inner)
      innerDirty = false
    }
    if (!lazyOpen || interruptsLazyContinuation(source, lineStart, lineEnd, lineBase)) {
      terminated = true
      break
    }

    lines.push(source.slice(skipWhitespace(source, lineStart, lineEnd), lineEnd))
    lazyLines.push(true)
    lineBases.push(lineBase)
    trailingBreak = lineBreak < source.length
    lineStart = nextStart
  }

  const innerClosed = terminated || state.closed
  inner = buildSource(lines, lazyLines, lineBases, trailingBreak)
  scan(
    state.context,
    inner.source,
    innerClosed,
    node.children,
    null,
    inner.lazyStarts,
    inner.lineBases,
  )
  node.closed = innerClosed
  return lineStart
}

/**
 * 解析有序/无序列表。
 *
 * 每个项目的内容剥离内容缩进后递归扫描，因此嵌套列表复用同一套块扫描；
 * 列表松紧由项目内直接子块之间的空行与项目之间的空行共同决定。
 */
export function parseList(
  state: ScanState,
  start: number,
  first: ListMarker,
  scan: ScanBlocks,
): number {
  const node: ListNode = {
    id: state.context.nextId++,
    version: 0,
    closed: false,
    type: 'list',
    ordered: first.ordered,
    start: first.ordered ? first.start : 1,
    tight: true,
    children: [],
  }
  state.nodes.push(node)

  let lineStart = start
  let marker = first
  let loose = false
  let closed = state.closed

  while (true) {
    const collected = collectListItem(state, lineStart, marker, scan)
    const item: ListItemNode = {
      id: state.context.nextId++,
      version: 0,
      closed: state.closed || collected.endedByLine,
      type: 'listItem',
      checked: collected.checked,
      children: [],
    }
    node.children.push(item)

    const tracker: LooseTracker = { loose: false }
    const inner = buildSource(
      collected.lines,
      collected.lazyLines,
      collected.lineBases,
      collected.trailingBreak,
    )
    scan(
      state.context,
      inner.source,
      item.closed,
      item.children,
      tracker,
      inner.lazyStarts,
      inner.lineBases,
    )
    if (tracker.loose || collected.blankBeforeNext) loose = true

    lineStart = collected.next
    if (collected.sibling) {
      marker = collected.sibling
      continue
    }
    if (collected.trailingBlank) state.consumedBlank = true
    closed = state.closed || collected.endedByLine
    break
  }

  node.tight = !loose
  node.closed = closed
  return lineStart
}

function collectListItem(
  state: ScanState,
  start: number,
  marker: ListMarker,
  scan: ScanBlocks,
): CollectedItem {
  const source = state.source
  const lines: string[] = []
  const lazyLines: boolean[] = []
  const lineBases: number[] = []
  const firstBase = baseAt(state, start) + marker.contentIndent
  let lineBreak = findLineBreak(source, start)
  let lineEnd = lineContentEnd(source, lineBreak, start)
  let nextStart = nextLineStart(source, lineBreak)
  let firstText = extractContent(
    source,
    marker.contentStart,
    lineEnd,
    marker.contentColumn,
    marker.contentIndent,
  )
  let checked: boolean | null = null
  if (state.context.extensions.length > 0) {
    const task = matchTaskList(state.context, firstText)
    if (task !== null) {
      checked = task.checked
      firstText = task.content
    }
  }
  lines.push(firstText)
  lazyLines.push(state.lazyStarts?.has(start) === true)
  lineBases.push(firstBase)
  let trailingBreak = lineBreak < source.length
  let lineStart = nextStart
  let blankPending = 0
  let blankInOpenBlock = false
  let innerDirty = true
  let lazyOpen = false

  const finish = (
    sibling: ListMarker | null,
    blankBeforeNext: boolean,
    endedByLine: boolean,
  ): CollectedItem => ({
    lines,
    lazyLines,
    lineBases,
    trailingBreak,
    next: lineStart,
    sibling,
    blankBeforeNext,
    trailingBlank: blankPending > 0,
    endedByLine,
    checked,
  })

  // 空项目后若紧跟空行，项目立即结束；仅同类列表标记可继续该列表。
  if (lines[0] === '' && lineStart < source.length) {
    let probeBreak = findLineBreak(source, lineStart)
    let probeEnd = lineContentEnd(source, probeBreak, lineStart)
    if (isBlankLine(source, lineStart, probeEnd)) {
      let probeStart = lineStart
      while (probeStart < source.length) {
        probeBreak = findLineBreak(source, probeStart)
        probeEnd = lineContentEnd(source, probeBreak, probeStart)
        if (!isBlankLine(source, probeStart, probeEnd)) break
        probeStart = nextLineStart(source, probeBreak)
      }
      if (probeStart < source.length) {
        const probeBase = baseAt(state, probeStart)
        const probeIndent = leadingIndent(source, probeStart, probeEnd, probeBase)
        if (probeIndent <= 3) {
          const probeContentStart = skipIndent(source, probeStart, probeEnd, 3)
          const candidate = matchListMarker(
            source,
            probeContentStart,
            probeEnd,
            probeIndent,
            probeBase,
          )
          if (candidate !== null && sameListKind(candidate, marker)) {
            lineStart = probeStart
            return finish(candidate, true, true)
          }
        }
      }
      return finish(null, false, true)
    }
  }

  while (lineStart < source.length) {
    lineBreak = findLineBreak(source, lineStart)
    lineEnd = lineContentEnd(source, lineBreak, lineStart)
    nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      if (blankPending === 0 && !blankInOpenBlock) {
        const inner = buildSource(lines, lazyLines, lineBases, trailingBreak)
        blankInOpenBlock = endsWithOpenFence(state, scan, inner)
      }
      lines.push('')
      lazyLines.push(false)
      lineBases.push(baseAt(state, lineStart))
      trailingBreak = lineBreak < source.length
      if (!blankInOpenBlock) blankPending++
      innerDirty = true
      lineStart = nextStart
      continue
    }

    blankInOpenBlock = false

    if (state.lazyStarts?.has(lineStart) === true) {
      if (
        blankPending === 0 &&
        hasOpenParagraph(state, scan, buildSource(lines, lazyLines, lineBases, trailingBreak))
      ) {
        lines.push(source.slice(lineStart, lineEnd))
        lazyLines.push(true)
        lineBases.push(baseAt(state, lineStart))
        trailingBreak = lineBreak < source.length
        lineStart = nextStart
        continue
      }
      return finish(null, false, true)
    }

    const lineBase = baseAt(state, lineStart)
    const indent = leadingIndent(source, lineStart, lineEnd, lineBase)
    if (indent < marker.contentIndent && indent <= 3) {
      if (isThematicBreak(source, lineStart, lineEnd)) {
        return finish(null, false, true)
      }
    }

    if (indent >= marker.contentIndent) {
      const contentBase = lineBase + marker.contentIndent
      const stripped = consumeIndent(source, lineStart, lineEnd, 0, marker.contentIndent, lineBase)
      const text = extractContent(
        source,
        stripped.start,
        lineEnd,
        stripped.column,
        marker.contentIndent,
      )
      lines.push(text)
      lazyLines.push(state.lazyStarts?.has(lineStart) === true)
      lineBases.push(contentBase)
      trailingBreak = lineBreak < source.length
      blankPending = 0
      innerDirty = true
      lineStart = nextStart
      continue
    }

    const contentStart = indent <= 3 ? skipIndent(source, lineStart, lineEnd, 3) : -1
    const candidate =
      contentStart >= 0 ? matchListMarker(source, contentStart, lineEnd, indent, lineBase) : null
    if (candidate !== null && sameListKind(candidate, marker)) {
      return finish(candidate, blankPending > 0, true)
    }

    if (blankPending === 0) {
      if (innerDirty) {
        lazyOpen = hasOpenParagraph(
          state,
          scan,
          buildSource(lines, lazyLines, lineBases, trailingBreak),
        )
        innerDirty = false
      }
      if (lazyOpen && !interruptsLazyContinuation(source, lineStart, lineEnd, lineBase)) {
        lines.push(source.slice(skipWhitespace(source, lineStart, lineEnd), lineEnd))
        lazyLines.push(true)
        lineBases.push(lineBase)
        trailingBreak = lineBreak < source.length
        lineStart = nextStart
        continue
      }
    }

    return finish(null, false, true)
  }

  return finish(null, false, false)
}

function buildSource(
  lines: string[],
  lazyLines: boolean[],
  bases: number[],
  trailingBreak: boolean,
): InnerSource {
  let source = ''
  const lineBases = new Map<number, number>()
  let lazyStarts: Set<number> | null = null
  for (let index = 0; index < lines.length; index++) {
    if (index > 0) source += '\n'
    lineBases.set(source.length, bases[index] ?? 0)
    if (lazyLines[index]) {
      if (!lazyStarts) lazyStarts = new Set()
      lazyStarts.add(source.length)
    }
    source += lines[index]
  }
  if (trailingBreak || (lines.length > 0 && lines[lines.length - 1] === '')) {
    source += '\n'
  }
  return { source, lazyStarts, lineBases }
}

/** 判断当前内容最右侧的开放块是否为可被空行延续的未闭合围栏。 */
function endsWithOpenFence(state: ScanState, scan: ScanBlocks, inner: InnerSource): boolean {
  const nodes: BlockNode[] = []
  scan(
    createContext(
      state.context.decodeEntity,
      state.context.extensions,
      state.context.inlineUnclosed,
    ),
    inner.source,
    false,
    nodes,
    null,
    inner.lazyStarts,
    inner.lineBases,
  )
  return hasOpenFenceOutsideBlockquote(nodes)
}

/** 空行不能延续块引用，因此引用内的未闭合围栏不会被空行吸收。 */
function hasOpenFenceOutsideBlockquote(nodes: BlockNode[]): boolean {
  let block = nodes[nodes.length - 1]
  while (block) {
    if (block.type === 'blockquote') return false
    if (block.type === 'listItem') {
      block = block.children[block.children.length - 1]
      continue
    }
    if (block.type === 'list') {
      const item = block.children[block.children.length - 1]
      block = item.children[item.children.length - 1]
      continue
    }
    return block.type === 'codeBlock' && block.fenced && !block.closed
  }
  return false
}

/** 惰性续行只允许延续开放段落；任何外层块起始语法都会优先闭合容器。 */
function interruptsLazyContinuation(
  source: string,
  start: number,
  end: number,
  baseColumn: number,
): boolean {
  const indent = leadingIndent(source, start, end, baseColumn)
  if (indent >= 4) return false
  const contentStart = skipIndent(source, start, end, 3)
  if (matchAtxHeading(source, contentStart, end)) return true
  if (matchFenceOpening(source, contentStart, end, indent)) return true
  if (isThematicBreak(source, contentStart, end)) return true
  if (matchBlockquoteMarker(source, contentStart, end, indent, baseColumn) !== null) return true
  return matchListMarker(source, contentStart, end, indent, baseColumn) !== null
}

function hasOpenParagraph(state: ScanState, scan: ScanBlocks, inner: InnerSource): boolean {
  const nodes: BlockNode[] = []
  scan(
    createContext(
      state.context.decodeEntity,
      state.context.extensions,
      state.context.inlineUnclosed,
    ),
    inner.source,
    false,
    nodes,
    null,
    inner.lazyStarts,
    inner.lineBases,
  )
  return endsWithOpenParagraph(nodes)
}

/** 沿最右侧容器链查找未闭合段落。 */
function endsWithOpenParagraph(nodes: BlockNode[]): boolean {
  const block = rightmostBlock(nodes)
  return block !== null && block.type === 'paragraph' && !block.closed
}

/** 沿最右侧容器链取最右叶子块。 */
function rightmostBlock(nodes: BlockNode[]): BlockNode | null {
  let block = nodes[nodes.length - 1]
  while (block) {
    if (block.type === 'blockquote' || block.type === 'listItem') {
      block = block.children[block.children.length - 1]
      continue
    }
    if (block.type === 'list') {
      const item = block.children[block.children.length - 1]
      block = item.children[item.children.length - 1]
      continue
    }
    return block
  }
  return null
}
