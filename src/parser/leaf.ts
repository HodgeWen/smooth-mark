import type { CodeBlockNode, HeadingNode, ParagraphNode, ThematicBreakNode } from '../model'
import { matchBlockExtension } from './extension'
import { parseInline } from './inline'
import type { LinkDefinition } from './link-definition'
import {
  consumeIndent,
  findLineBreak,
  isBlankLine,
  leadingIndent,
  lineContentEnd,
  measureIndent,
  nextLineStart,
  skipWhitespace,
  trimSpace,
} from './line'
import { stashScannedLine } from './state'
import type { FenceOpening } from './marker'
import {
  isContainerInterrupt,
  isFenceClosing,
  isThematicBreak,
  matchAtxHeading,
  matchFenceOpening,
  matchSetextUnderline,
} from './marker'
import type { ScanState } from './state'
import { setNodeSource } from './node-source'
import { baseAt } from './state'

/** 段落是流式的活跃叶，其行内容需由后续行扫描继续填充。 */
export function parseParagraph(
  state: ScanState,
  start: number,
  firstLineEnd: number,
  firstNextStart: number,
): number {
  const source = state.source
  const hasExtensions = state.context.extensions.length > 0
  let value = source.slice(skipWhitespace(source, start, firstLineEnd), firstLineEnd)
  let lineStart = firstNextStart

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      pushParagraph(state, value, true)
      stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
      return lineStart
    }

    // 惰性续行按定义只能是段落文本，不能重新解释为任何新块或 Setext。
    if (state.lazyStarts?.has(lineStart)) {
      value += '\n' + source.slice(skipWhitespace(source, lineStart, lineEnd), lineEnd)
      lineStart = nextStart
      continue
    }

    const { indent, contentStart } = measureIndent(
      source,
      lineStart,
      lineEnd,
      baseAt(state, lineStart),
    )

    if (indent < 4) {
      if (hasExtensions && matchBlockExtension(state, contentStart, lineEnd, nextStart) !== null) {
        pushParagraph(state, value, true)
        stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
        return lineStart
      }
      const setextLevel = matchSetextUnderline(source, contentStart, lineEnd)
      if (setextLevel !== 0) {
        pushHeading(state, setextLevel, trimSpace(value), state.closed || lineBreak < source.length)
        return nextStart
      }
      if (
        matchAtxHeading(source, contentStart, lineEnd) ||
        matchFenceOpening(source, contentStart, lineEnd, indent) ||
        isThematicBreak(source, contentStart, lineEnd) ||
        isContainerInterrupt(source, contentStart, lineEnd, indent, baseAt(state, lineStart))
      ) {
        pushParagraph(state, value, true)
        stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
        return lineStart
      }
    }

    value += '\n' + source.slice(skipWhitespace(source, lineStart, lineEnd), lineEnd)
    lineStart = nextStart
  }

  pushParagraph(state, value, state.closed)
  return source.length
}

export function parseFencedCode(state: ScanState, opening: FenceOpening, start: number): number {
  const source = state.source
  let value = ''
  let lineStart = start
  let closed = state.closed

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)
    if (
      isFenceClosing(
        source,
        lineStart,
        lineEnd,
        opening.marker,
        opening.size,
        baseAt(state, lineStart),
      )
    ) {
      closed = state.closed || lineBreak < source.length
      lineStart = nextStart
      break
    }
    if (opening.indent > 0) {
      const stripped = consumeIndent(
        source,
        lineStart,
        lineEnd,
        0,
        opening.indent,
        baseAt(state, lineStart),
      )
      const residual = stripped.column - opening.indent
      value +=
        (residual > 0 ? ' '.repeat(residual) : '') + source.slice(stripped.start, lineEnd) + '\n'
    } else {
      value += source.slice(lineStart, lineEnd) + '\n'
    }
    lineStart = nextStart
  }

  pushCodeBlock(state, value, opening.info, true, closed)
  return lineStart
}

export function parseIndentedCode(state: ScanState, start: number): number {
  const source = state.source
  let value = ''
  let pendingBlankLines = 0
  let lineStart = start
  let closed = state.closed

  while (lineStart < source.length) {
    const lineBreak = findLineBreak(source, lineStart)
    const lineEnd = lineContentEnd(source, lineBreak, lineStart)
    const nextStart = nextLineStart(source, lineBreak)

    if (isBlankLine(source, lineStart, lineEnd)) {
      pendingBlankLines++
      lineStart = nextStart
      continue
    }
    if (leadingIndent(source, lineStart, lineEnd, baseAt(state, lineStart)) < 4) {
      closed = true
      stashScannedLine(state, lineStart, lineBreak, lineEnd, nextStart)
      break
    }

    while (pendingBlankLines > 0) {
      value += '\n'
      pendingBlankLines--
    }
    const stripped = consumeIndent(source, lineStart, lineEnd, 0, 4, baseAt(state, lineStart))
    const residual = stripped.column - 4
    value +=
      (residual > 0 ? ' '.repeat(residual) : '') + source.slice(stripped.start, lineEnd) + '\n'
    lineStart = nextStart
  }

  if (pendingBlankLines > 0) state.consumedBlank = true
  pushCodeBlock(state, value, '', false, closed)
  return lineStart
}

export function pushHeading(
  state: ScanState,
  level: HeadingNode['level'],
  value: string,
  closed: boolean,
): void {
  const node: HeadingNode = {
    id: state.context.nextId++,
    version: 0,
    closed,
    type: 'heading',
    level,
    children: parseInline(value, state.context, {
      closed,
      streamReuse: state.context.trackStreamState,
    }),
  }
  if (state.context.trackStreamState && !closed) setNodeSource(node, value)
  state.nodes.push(node)
}

export function pushParagraph(state: ScanState, value: string, closed: boolean): void {
  const node: ParagraphNode = {
    id: state.context.nextId++,
    version: 0,
    closed,
    type: 'paragraph',
    children: parseInline(value, state.context, {
      closed,
      streamReuse: state.context.trackStreamState,
    }),
  }
  if (state.context.trackStreamState) setNodeSource(node, value)
  state.nodes.push(node)
}

export function pushCodeBlock(
  state: ScanState,
  value: string,
  info: string,
  fenced: boolean,
  closed: boolean,
): void {
  const node: CodeBlockNode = {
    id: state.context.nextId++,
    version: 0,
    closed,
    type: 'codeBlock',
    value,
    info,
    fenced,
  }
  state.nodes.push(node)
}

export function pushThematicBreak(state: ScanState, closed: boolean): void {
  const node: ThematicBreakNode = {
    id: state.context.nextId++,
    version: 0,
    closed,
    type: 'thematicBreak',
  }
  state.nodes.push(node)
}

export function registerDefinition(state: ScanState, definition: LinkDefinition): void {
  if (state.context.definitions.has(definition.label)) return
  state.context.definitions.set(definition.label, definition)
  state.context.definitionOrder.push(definition)
  if (state.context.trackStreamState) {
    state.context.definitionOwners.push(state.context.definitionOwner)
  }
}
