import type {
  BlockNode,
  BlockquoteNode,
  DecodeEntity,
  InlineUnclosedPolicy,
  ListItemNode,
  ListNode,
} from '../model'
import { mapChildStarts, setBlockBounds, takeBlockResume } from './block-bounds'
import { matchTaskList } from './extension'
import type { ParserExtension } from './extension'
import {
  consumeIndent,
  extractContent,
  findLineBreak,
  isBlankLine,
  leadingIndent,
  lineContentEnd,
  measureIndent,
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
import { stashScannedLine } from './state'
import type { LooseTracker, ParseContext, ScanBlocks, ScanState } from './state'

interface InnerSource {
  source: string
  /** 由容器剥离出的惰性续行起点，供内层段落跳过 Setext 判定。 */
  lazyStarts: Set<number> | null
  /** 内层各行逻辑 0 列对应的文档绝对列。 */
  lineBases: Map<number, number> | null
}

interface CollectedItem {
  /** 项目内容重组后的内层源码与行基线。 */
  inner: InnerSource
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
  const resume =
    start === state.resumeAt ? takeBlockResume<BlockquoteNode>(state, 'blockquote') : null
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
  // 行内容增量拼接（行间 '\n'），供 buildSource 免于每次重新 join。
  let built = ''
  const lazyLines: boolean[] = []
  const lineBases: number[] = []
  const lineStarts: number[] = []
  let trailingBreak = false
  let lineStart = start
  if (resume !== null) {
    node.children = resume.node.children.slice(0, resume.from)
    // 窗口首行的续解析源码起点 = 真实偏移 − 平移量，引用块 opening 为空即源码 0 处。
    lineStart = resume.childStarts[resume.from] - resume.shift
  }
  let terminated = false
  let innerDirty = true
  let lazyOpen = false
  let inner = buildSource(lines, built, lazyLines, lineBases, trailingBreak)

  let lineBreak = 0
  let lineEnd = 0
  let nextStart = 0
  while (lineStart < source.length) {
    lineBreak = findLineBreak(source, lineStart)
    lineEnd = lineContentEnd(source, lineBreak, lineStart)
    nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      terminated = true
      break
    }

    if (state.lazyStarts?.has(lineStart) === true) {
      if (innerDirty) {
        inner = buildSource(lines, built, lazyLines, lineBases, trailingBreak)
        lazyOpen = hasOpenParagraph(state, scan, inner)
        innerDirty = false
      }
      if (!lazyOpen) {
        terminated = true
        break
      }
      const lazyText = source.slice(lineStart, lineEnd)
      lines.push(lazyText)
      built = lines.length === 1 ? lazyText : built + '\n' + lazyText
      lazyLines.push(true)
      lineBases.push(baseAt(state, lineStart))
      lineStarts.push(lineStart)
      trailingBreak = lineBreak < source.length
      lineStart = nextStart
      continue
    }

    const lineBase = baseAt(state, lineStart)
    const { indent, contentStart } = measureIndent(source, lineStart, lineEnd, lineBase)
    if (indent <= 3) {
      const marker = matchBlockquoteMarker(source, contentStart, lineEnd, indent, lineBase)
      if (marker !== null) {
        const text = extractContent(
          source,
          marker.contentStart,
          lineEnd,
          marker.contentColumn,
          marker.contentBaseColumn,
        )
        lines.push(text)
        built = lines.length === 1 ? text : built + '\n' + text
        lazyLines.push(state.lazyStarts?.has(lineStart) === true)
        lineBases.push(lineBase + marker.contentBaseColumn)
        lineStarts.push(lineStart)
        trailingBreak = lineBreak < source.length
        innerDirty = true
        lineStart = nextStart
        continue
      }
    }

    if (innerDirty) {
      inner = buildSource(lines, built, lazyLines, lineBases, trailingBreak)
      lazyOpen = hasOpenParagraph(state, scan, inner)
      innerDirty = false
    }
    if (!lazyOpen || interruptsLazyContinuation(source, lineStart, lineEnd, lineBase)) {
      terminated = true
      break
    }

    const lazyText = source.slice(skipWhitespace(source, lineStart, lineEnd), lineEnd)
    lines.push(lazyText)
    built = lines.length === 1 ? lazyText : built + '\n' + lazyText
    lazyLines.push(true)
    lineBases.push(lineBase)
    lineStarts.push(lineStart)
    trailingBreak = lineBreak < source.length
    lineStart = nextStart
  }

  const innerClosed = terminated || state.closed
  if (terminated && lineStart < source.length) {
    // terminated 行已在本循环扫描过，挂行界供本层循环头复用。
    stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
  }
  inner = buildSource(lines, built, lazyLines, lineBases, trailingBreak)
  const innerStarts = scan(
    state.context,
    inner.source,
    innerClosed,
    node.children,
    null,
    inner.lazyStarts,
    inner.lineBases,
  )
  node.closed = innerClosed
  const windowStarts = mapChildStarts(innerStarts, lines, lineStarts)
  if (resume === null) {
    setBlockBounds(node, windowStarts)
  } else {
    // 前缀坐标保持不动，原地截断后追加窗口子块的真实偏移；新旧节点共享同一个数组。
    const starts = resume.childStarts
    starts.length = resume.from
    for (const value of windowStarts) starts.push(value + resume.shift)
    setBlockBounds(node, starts)
  }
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
  const hinted = start === state.resumeAt ? takeBlockResume<ListNode>(state, 'list') : null
  // 窗口首行必须仍匹配同类列表标记，否则提示已过期，按无提示完整解析。
  const resume = hinted !== null && !windowMarkerMatches(state, start, first) ? null : hinted
  const node: ListNode = {
    id: state.context.nextId++,
    version: 0,
    closed: false,
    type: 'list',
    ordered: first.ordered,
    // 窗口首行上的编号不是列表起始编号，起始编号取自旧节点。
    start: resume !== null ? resume.node.start : first.ordered ? first.start : 1,
    tight: true,
    children: [],
  }
  state.nodes.push(node)

  let lineStart = start
  let marker = first
  // 窗口之前的项目对松紧的贡献已经体现在旧节点上。
  let loose = resume !== null ? !resume.node.tight : false
  let closed = state.closed
  let childStarts: number[]
  let shift = 0
  if (resume !== null) {
    // 窗口首行的续解析源码起点 = 真实偏移 − 平移量，列表 opening 为空即源码 0 处。
    shift = resume.shift
    childStarts = resume.childStarts
    lineStart = childStarts[resume.from] - shift
    node.children = resume.node.children.slice(0, resume.from)
    childStarts.length = resume.from
  } else {
    childStarts = []
  }

  while (true) {
    childStarts.push(lineStart + shift)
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
    scan(
      state.context,
      collected.inner.source,
      item.closed,
      item.children,
      tracker,
      collected.inner.lazyStarts,
      collected.inner.lineBases,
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
  setBlockBounds(node, childStarts)
  return lineStart
}

/** 续解析提示要求窗口首行仍是与进入 `parseList` 时同类的列表标记。 */
function windowMarkerMatches(state: ScanState, start: number, first: ListMarker): boolean {
  const source = state.source
  const lineBreak = findLineBreak(source, start)
  const lineEnd = lineContentEnd(source, lineBreak, start)
  const base = baseAt(state, start)
  const { indent, contentStart } = measureIndent(source, start, lineEnd, base)
  const marker = matchListMarker(source, contentStart, lineEnd, indent, base)
  return marker !== null && sameListKind(marker, first)
}

function collectListItem(
  state: ScanState,
  start: number,
  marker: ListMarker,
  scan: ScanBlocks,
): CollectedItem {
  const source = state.source
  const lines: string[] = []
  // 行内容增量拼接（行间 '\n'），供 buildSource 免于每次重新 join。
  let built = ''
  const lazyLines: boolean[] = []
  const lineBases: number[] = []
  const firstBase = baseAt(state, start) + marker.contentIndent
  // 上一轮同类标记的衔接行若带有行界（如空项目 probe 后的继续），直接复用。
  let lineBreak: number
  let lineEnd: number
  let nextStart: number
  const cachedLine = state.scannedLine
  if (cachedLine !== null && cachedLine.start === start) {
    lineBreak = cachedLine.lineBreak
    lineEnd = cachedLine.lineEnd
    nextStart = cachedLine.nextStart
    state.scannedLine = null
  } else {
    lineBreak = findLineBreak(source, start)
    lineEnd = lineContentEnd(source, lineBreak, start)
    nextStart = nextLineStart(source, lineBreak)
  }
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
  built = firstText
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
    inner: buildSource(lines, built, lazyLines, lineBases, trailingBreak),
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
            stashScannedLine(
              state,
              probeStart,
              probeBreak,
              probeEnd,
              nextLineStart(source, probeBreak),
            )
            return finish(candidate, true, true)
          }
        }
      }
      stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
      return finish(null, false, true)
    }
  }

  while (lineStart < source.length) {
    lineBreak = findLineBreak(source, lineStart)
    lineEnd = lineContentEnd(source, lineBreak, lineStart)
    nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      if (blankPending === 0 && !blankInOpenBlock) {
        const inner = buildSource(lines, built, lazyLines, lineBases, trailingBreak)
        blankInOpenBlock = endsWithOpenFence(state, scan, inner)
      }
      lines.push('')
      built += '\n'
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
        hasOpenParagraph(state, scan, buildSource(lines, built, lazyLines, lineBases, trailingBreak))
      ) {
        const lazyText = source.slice(lineStart, lineEnd)
        lines.push(lazyText)
        built = lines.length === 1 ? lazyText : built + '\n' + lazyText
        lazyLines.push(true)
        lineBases.push(baseAt(state, lineStart))
        trailingBreak = lineBreak < source.length
        lineStart = nextStart
        continue
      }
      stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
      return finish(null, false, true)
    }

    const lineBase = baseAt(state, lineStart)
    const indent = leadingIndent(source, lineStart, lineEnd, lineBase)
    if (indent < marker.contentIndent && indent <= 3) {
      if (isThematicBreak(source, lineStart, lineEnd)) {
        stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
        return finish(null, false, true)
      }
    }

    if (indent >= marker.contentIndent) {
      const contentBase = lineBase + marker.contentIndent
      const stripped = consumeIndent(
        source,
        lineStart,
        lineEnd,
        0,
        marker.contentIndent,
        lineBase,
      )
      const text = extractContent(
        source,
        stripped.start,
        lineEnd,
        stripped.column,
        marker.contentIndent,
      )
      lines.push(text)
      built = lines.length === 1 ? text : built + '\n' + text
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
      stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
      return finish(candidate, blankPending > 0, true)
    }

    if (blankPending === 0) {
      if (innerDirty) {
        lazyOpen = hasOpenParagraph(
          state,
          scan,
          buildSource(lines, built, lazyLines, lineBases, trailingBreak),
        )
        innerDirty = false
      }
      if (lazyOpen && !interruptsLazyContinuation(source, lineStart, lineEnd, lineBase)) {
        const lazyText = source.slice(skipWhitespace(source, lineStart, lineEnd), lineEnd)
        lines.push(lazyText)
        built = lines.length === 1 ? lazyText : built + '\n' + lazyText
        lazyLines.push(true)
        lineBases.push(lineBase)
        trailingBreak = lineBreak < source.length
        lineStart = nextStart
        continue
      }
    }

    stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
    return finish(null, false, true)
  }

  return finish(null, false, false)
}

function buildSource(
  lines: string[],
  built: string,
  lazyLines: boolean[],
  bases: number[],
  trailingBreak: boolean,
): InnerSource {
  // built 由调用方在收行时增量拼接（行间 '\n'，与 lines 保持一致），免去每次
  // 调用对全部行的重新 join；仅尾部换行按需补上。
  const source =
    (lines.length === 0 ? '' : built) +
    (trailingBreak || (lines.length > 0 && lines[lines.length - 1] === '') ? '\n' : '')
  // 没有制表符时列基线不参与缩进计算，无需构造逐行 Map。
  if (source.indexOf('\t') < 0) {
    let lazyStarts: Set<number> | null = null
    let offset = 0
    for (let index = 0; index < lines.length; index++) {
      if (lazyLines[index]) {
        if (!lazyStarts) lazyStarts = new Set()
        lazyStarts.add(offset)
      }
      offset += lines[index]!.length + (index < lines.length - 1 ? 1 : 0)
    }
    return { source, lazyStarts, lineBases: null }
  }
  const lineBases = new Map<number, number>()
  let lazyStarts: Set<number> | null = null
  let offset = 0
  for (let index = 0; index < lines.length; index++) {
    lineBases.set(offset, bases[index] ?? 0)
    if (lazyLines[index]) {
      if (!lazyStarts) lazyStarts = new Set()
      lazyStarts.add(offset)
    }
    offset += lines[index]!.length + (index < lines.length - 1 ? 1 : 0)
  }
  return { source, lazyStarts, lineBases }
}

/**
 * 探测扫描专用的上下文，按解析选项身份复用。
 *
 * 探测只判定开放块形态，不消费定义与节点 id 的具体值；探测扫描之间嵌套复用
 * 同一上下文是安全的（原始 `scanBlocks` 不重置任何状态，定义只增不清）。
 */
interface ProbeContextCache {
  decodeEntity: DecodeEntity | null
  extensions: readonly ParserExtension[]
  inlineUnclosed: InlineUnclosedPolicy
  context: ParseContext
}

let probeContextCache: ProbeContextCache | null = null

function probeContextFor(state: ScanState): ParseContext {
  const decodeEntity = state.context.decodeEntity
  const extensions = state.context.extensions
  const inlineUnclosed = state.context.inlineUnclosed
  const cached = probeContextCache
  if (
    cached !== null &&
    cached.decodeEntity === decodeEntity &&
    cached.extensions === extensions &&
    cached.inlineUnclosed === inlineUnclosed
  ) {
    return cached.context
  }
  const context = createContext(decodeEntity, extensions, inlineUnclosed)
  probeContextCache = { decodeEntity, extensions, inlineUnclosed, context }
  return context
}

/** 判断当前内容最右侧的开放块是否为可被空行延续的未闭合围栏。 */
function endsWithOpenFence(state: ScanState, scan: ScanBlocks, inner: InnerSource): boolean {
  const nodes: BlockNode[] = []
  scan(
    probeContextFor(state),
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
    probeContextFor(state),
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
