import type {
  AutolinkNode,
  BreakNode,
  CodeSpanNode,
  EmphasisNode,
  ImageNode,
  InlineNode,
  LinkNode,
  StrongNode,
  TextNode,
} from '../model'
import { matchEntity } from './entity'
import { decodeEscapesAndEntities, isAsciiPunctuation } from './escape'
import { matchInlineExtension } from './extension'
import {
  findLinkLabelEnd,
  isLinkWhitespace,
  matchAutolink,
  matchInlineLink,
  matchReferenceLabel,
} from './link-inline'
import { normalizeLabel } from './link-definition'
import type { ParseContext } from './state'
import {
  CODE_AHEAD,
  CODE_CANDIDATE,
  CODE_MATCHABLE,
  CODE_REUSE_OPENER,
  CODE_SPECIAL,
  CODE_TRIGGER,
} from './state'
import { cloneInlineWithClosed, type InlineReuseCheckpoint, type InlineReuseHint } from './reuse'

export interface InlineParseOptions {
  /** 所属块是否已闭合；未闭合块的行内节点同样保持 `closed=false`。 */
  closed?: boolean
  /** 是否修剪块尾源码字面空白；解析链接/图片标签内容时关闭。 */
  trimTrailingWhitespace?: boolean
  /** 顶层叶子解析时复用上一次的稳定前缀（仅流式引擎使用）。 */
  streamReuse?: boolean
}

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_AMPERSAND = 38
const CHAR_EXCLAMATION = 33
const CHAR_ASTERISK = 42
const CHAR_BACKSLASH = 92
const CHAR_BACKTICK = 96
const CHAR_UNDERSCORE = 95
const CHAR_OPEN_BRACKET = 91
const CHAR_OPEN_PAREN = 40
const CHAR_CLOSE_PAREN = 41
const CHAR_LT = 60
const CHAR_GT = 62
const CHAR_DOUBLE_QUOTE = 34
const CHAR_SINGLE_QUOTE = 39
const MAX_LABEL_LENGTH = 999

/** 非 ASCII 字符的空白/标点判定；定界符边界才会走到这里。 */
const UNICODE_WHITESPACE = /^\s$/u
const UNICODE_PUNCTUATION_OR_SYMBOL = /^[\p{P}\p{S}]$/u

interface DelimiterRun {
  /** 42 (`*`) 或 95 (`_`)。 */
  char: number
  /** 尚未消费的定界符数量。 */
  length: number
  /** 原始连续定界符数量，用于 CommonMark 的 3 倍数规则。 */
  originalLength: number
  canOpen: boolean
  canClose: boolean
  /** 对应文本节点，未匹配部分最终按字面量保留。 */
  node: TextNode
  prev: DelimiterRun | null
  next: DelimiterRun | null
}

interface CodeSpanBounds {
  contentStart: number
  contentEnd: number
  end: number
}

/**
 * 单遍扫描块内原始文本，产出合并后的行内节点。
 *
 * 强调采用 CommonMark 定界符栈与左右侧判定；未匹配的定界符按字面文本保留。
 * 链接解析从 `context.definitions` 取当前已登记的引用定义。
 *
 * 流式复用提示不能按序号取：续解析窗口滑动后叶子序号整体前移，上一轮窗口外的
 * 叶子会占用本轮的序号，按序号取必然错位。因此从当前下标向后找第一条通过
 * 闭合、定义数与源码前缀三项校验的提示，对齐的整块解析第一条即命中。
 */
export function parseInline(
  source: string,
  context: ParseContext,
  options: InlineParseOptions = {},
): InlineNode[] {
  const closed = options.closed ?? true
  const trimTrailing = options.trimTrailingWhitespace ?? true
  /** 策略开启时对未闭合语法按缓冲区末尾补全，块闭合后保持同一解释。 */
  const optimistic = context.inlineUnclosed === 'optimistic'
  const inlineExtensions = context.inlineExtensions
  const streamReuse = options.streamReuse === true && context.trackStreamState
  let reused: InlineReuseHint | null = null
  if (streamReuse && context.inlineReuse !== null) {
    const hints = context.inlineReuse
    for (let index = context.inlineReuseIndex; index < hints.length; index++) {
      const hint = hints[index]!
      if (
        hint.definitions !== context.definitionOrder.length ||
        !source.startsWith(hint.source) ||
        (hint.closed !== closed && !(closed && !hint.closed))
      ) {
        continue
      }
      reused = hint
      context.inlineReuseIndex = index + 1
      break
    }
  }
  if (reused !== null && reused.source.length === source.length) {
    if (reused.closed !== closed) {
      // open 提示在终态闭合时复用同一源码结构，但节点必须切换为 closed=true：冷路径深克隆。
      const copies = cloneInlineWithClosed(reused.nodes, closed)
      if (streamReuse) {
        context.capturedInlineReuse?.push({
          source,
          closed,
          definitions: reused.definitions,
          inertAppendSafe: reused.inertAppendSafe,
          nodes: copies,
          checkpoints: reused.checkpoints,
          readonlyNodes: false,
        })
      }
      return copies
    }
    const shared = reused.nodes.slice()
    if (streamReuse) {
      context.capturedInlineReuse?.push({
        source,
        closed,
        definitions: reused.definitions,
        inertAppendSafe: reused.inertAppendSafe,
        nodes: shared,
        checkpoints: reused.checkpoints,
        readonlyNodes: true,
      })
    }
    return shared
  }
  const checkpoint = reused === null ? null : reuseCheckpoint(reused, source.length)
  /** 热路径共享的前缀节点数组与数量；扫描/收尾修改这些节点前必须浅拷贝边界节点。 */
  let sharedNodes: readonly InlineNode[] | null = null
  let sharedCount = 0
  let nodes: InlineNode[]
  if (checkpoint === null) {
    nodes = []
  } else if (closed && !reused!.closed) {
    nodes = cloneInlineWithClosed(reused!.nodes.slice(0, checkpoint.nodeCount), true)
  } else {
    nodes = reused!.nodes.slice(0, checkpoint.nodeCount)
    sharedNodes = reused!.nodes
    sharedCount = checkpoint.nodeCount
  }
  /** 稳定前缀检查点；仅流式复用记录，非流式解析保持 null 不分配。 */
  let checkpoints: InlineReuseCheckpoint[] | null =
    checkpoint === null || reused === null
      ? null
      : reused.checkpoints.slice(0, reused.checkpoints.indexOf(checkpoint) + 1)
  const length = source.length
  let buffer = ''
  let index = checkpoint === null ? 0 : checkpoint.sourceLength
  let tail: DelimiterRun | null = null
  /** 当前文本缓冲末尾连续的源码字面空格/制表符数量，块尾只修剪这些字符。 */
  let trailingLiteralWhitespace = 0
  /** 已出现无法从当前字符预判的未闭合构造，不能再记录稳定前缀。 */
  let dirty = false
  /** 末尾节点由行内扩展产出；其结束位置可能随后续文本延伸（如裸链接吸收 `.`），之后的位置不是稳定前缀。 */
  let afterExtension = false

  while (index < length) {
    // 循环体内不定义闭包：让 buffer/index 等热点变量保持在局部寄存器。
    if (
      streamReuse &&
      !dirty &&
      buffer.length === 0 &&
      (tail === null || !hasOpenDelimiter(tail))
    ) {
      const last = nodes[nodes.length - 1]
      if (last === undefined || (last.type !== 'text' && !afterExtension)) {
        const list = (checkpoints ??= [])
        const previous = list[list.length - 1]
        if (previous === undefined || previous.sourceLength !== index) {
          mergeTextNodes(nodes, sharedNodes, sharedCount)
          list.push({ sourceLength: index, nodeCount: nodes.length })
        }
      }
    }
    // 本轮若由核心语法或文本推进，末尾节点就不再来自扩展。
    afterExtension = false
    const stop = nextInlineStop(source, index, context)
    if (stop > index) {
      buffer += source.slice(index, stop)
      let trailing = 0
      for (let cursor = stop - 1; cursor >= index; cursor--) {
        const code = source.charCodeAt(cursor)
        if (code !== CHAR_SPACE && code !== CHAR_TAB) break
        trailing++
      }
      trailingLiteralWhitespace = trailing
      index = stop
      continue
    }

    const code = source.charCodeAt(index)
    if (inlineExtensions.length > 0) {
      const bits = code < 128 ? context.inlineCodes[code]! : 0
      if ((bits & CODE_MATCHABLE) !== 0) {
        const extension = matchInlineExtension(source, index, context, closed)
        if (extension !== null) {
          buffer = flushTextBuffer(nodes, context, buffer, closed)
          trailingLiteralWhitespace = 0
          nodes.push(extension.node)
          afterExtension = true
          index = extension.end
          continue
        }
      }
      if (context.inlineReuseUnrestricted || (bits & CODE_REUSE_OPENER) !== 0) {
        dirty = true
      }
    }
    switch (code) {
      case CHAR_BACKTICK: {
        const span = matchCodeSpan(source, index)
        if (span === null) {
          const runEnd = scanBacktickRun(source, index)
          if (optimistic) {
            const unclosed = matchUnclosedCodeSpan(source, index)
            if (unclosed !== null) {
              dirty = true
              buffer = flushTextBuffer(nodes, context, buffer, closed)
              trailingLiteralWhitespace = 0
              nodes.push(
                createCodeSpanNode(context, unclosedCodeSpanValue(source, unclosed), closed),
              )
              index = unclosed.end
              continue
            }
          }
          dirty = true
          buffer += source.slice(index, runEnd)
          trailingLiteralWhitespace = 0
          index = runEnd
          continue
        }
        buffer = flushTextBuffer(nodes, context, buffer, closed)
        trailingLiteralWhitespace = 0
        nodes.push(createCodeSpanNode(context, codeSpanValue(source, span), closed))
        index = span.end
        continue
      }
      case CHAR_OPEN_BRACKET: {
        const link = parseLinkOrImage(source, index, context, closed, false)
        if (link !== null) {
          if (link.unclosed) dirty = true
          buffer = flushTextBuffer(nodes, context, buffer, closed)
          trailingLiteralWhitespace = 0
          nodes.push(link.node)
          index = link.end
          continue
        }
        dirty = true
        buffer += '['
        trailingLiteralWhitespace = 0
        index++
        continue
      }
      case CHAR_EXCLAMATION:
        if (index + 1 < length && source.charCodeAt(index + 1) === CHAR_OPEN_BRACKET) {
          const image = parseLinkOrImage(source, index + 1, context, closed, true)
          if (image !== null) {
            if (image.unclosed) dirty = true
            buffer = flushTextBuffer(nodes, context, buffer, closed)
            trailingLiteralWhitespace = 0
            nodes.push(image.node)
            index = image.end
            continue
          }
          dirty = true
          buffer += '!['
          trailingLiteralWhitespace = 0
          index += 2
          continue
        }
        break
      case CHAR_LT: {
        const autolink = matchAutolink(source, index)
        if (autolink !== null) {
          buffer = flushTextBuffer(nodes, context, buffer, closed)
          trailingLiteralWhitespace = 0
          nodes.push(createAutolinkNode(context, autolink.destination, autolink.value, closed))
          index = autolink.end
          continue
        }
        dirty = true
        buffer += '<'
        trailingLiteralWhitespace = 0
        index++
        continue
      }
      case CHAR_BACKSLASH: {
        const next = index + 1
        if (next < length && source.charCodeAt(next) === CHAR_LF) {
          buffer = flushTextBuffer(nodes, context, buffer, closed)
          trailingLiteralWhitespace = 0
          nodes.push(createBreakNode(context, closed))
          index = next + 1
          continue
        }
        if (next < length && isAsciiPunctuation(source.charCodeAt(next))) {
          buffer += source[next]
          trailingLiteralWhitespace = 0
          index = next + 1
          continue
        }
        buffer += '\\'
        trailingLiteralWhitespace = 0
        index++
        continue
      }
      case CHAR_AMPERSAND: {
        const entity = matchEntity(source, index, context.decodeEntity)
        if (entity !== null) {
          buffer += entity.value
          trailingLiteralWhitespace = 0
          index = entity.end
          continue
        }
        dirty = true
        buffer += '&'
        trailingLiteralWhitespace = 0
        index++
        continue
      }
      case CHAR_ASTERISK:
      case CHAR_UNDERSCORE: {
        const runEnd = scanDelimiterRun(source, index, code)
        buffer = flushTextBuffer(nodes, context, buffer, closed)
        trailingLiteralWhitespace = 0
        if (optimistic && runEnd === length) {
          const opener = findTrailingOpener(tail, code)
          const runLength = runEnd - index
          if (
            opener !== null &&
            runLength < opener.length &&
            delimiterFlanking(source, index, runEnd, code).canClose
          ) {
            // 末尾不足长度的闭合串视为最终闭合串的前半段，按开启符剩余长度补全。
            dirty = true
            const closer = createSyntheticCloser(context, code, opener.length, closed, tail)
            nodes.push(closer.node)
            tail = closer
            tail = processEmphasis(nodes, closer, context, closed)
            index = runEnd
            continue
          }
        }
        const node = createTextNode(context, source.slice(index, runEnd), closed)
        nodes.push(node)
        const delimiter = createDelimiter(source, index, runEnd, code, node, tail)
        tail = delimiter
        if (delimiter.canClose) tail = processEmphasis(nodes, delimiter, context, closed)
        index = runEnd
        continue
      }
      case CHAR_LF: {
        const spaces = countPrecedingSpaces(source, index)
        if (spaces > 0) buffer = buffer.slice(0, buffer.length - spaces)
        trailingLiteralWhitespace = 0
        if (spaces >= 2) {
          buffer = flushTextBuffer(nodes, context, buffer, closed)
          nodes.push(createBreakNode(context, closed))
        } else {
          buffer += '\n'
        }
        index++
        continue
      }
      case CHAR_SPACE:
      case CHAR_TAB:
        buffer += source[index]
        trailingLiteralWhitespace++
        index++
        continue
    }

    buffer += source[index]
    trailingLiteralWhitespace = 0
    index++
  }

  if (trimTrailing && trailingLiteralWhitespace > 0) {
    buffer = buffer.slice(0, buffer.length - trailingLiteralWhitespace)
  }
  buffer = flushTextBuffer(nodes, context, buffer, closed)
  const hadTail = tail !== null
  if (optimistic) closeOpenDelimiters(context, nodes, tail, closed)
  mergeTextNodes(nodes, sharedNodes, sharedCount)
  if (streamReuse) {
    context.capturedInlineReuse?.push({
      source,
      closed,
      definitions: context.definitionOrder.length,
      inertAppendSafe: !dirty && !hadTail && !afterExtension,
      nodes,
      checkpoints: checkpoints ?? [],
      readonlyNodes: sharedNodes !== null && sharedCount > 0,
    })
  }
  return nodes
}

/** 把累计文本缓冲落为文本节点；返回空串供调用方回写 `buffer`。 */
function flushTextBuffer(
  nodes: InlineNode[],
  context: ParseContext,
  buffer: string,
  closed: boolean,
): string {
  if (buffer.length !== 0) nodes.push(createTextNode(context, buffer, closed))
  return ''
}

/**
 * 选择可安全续接的检查点。
 *
 * 旧源码末尾的强调/删除线闭合符会随追加文本改变左右侧判定，裸链接也会继续延伸，
 * 因此这些节点位于末尾时退回更早的检查点。
 */
function reuseCheckpoint(hint: InlineReuseHint, newLength: number): InlineReuseCheckpoint | null {
  const checkpoints = hint.checkpoints
  for (let position = checkpoints.length - 1; position >= 0; position--) {
    const checkpoint = checkpoints[position]!
    if (checkpoint.sourceLength > newLength) continue
    if (checkpoint.sourceLength === 0 && checkpoint.nodeCount === 0) return null
    if (checkpoint.sourceLength === hint.source.length && checkpoint.nodeCount > 0) {
      const last = hint.nodes[checkpoint.nodeCount - 1]
      if (last !== undefined && sensitiveAtEnd(last)) continue
    }
    return checkpoint
  }
  return null
}

/** 末尾节点是否可能因追加文本而重解释或继续延伸。 */
function sensitiveAtEnd(node: InlineNode): boolean {
  switch (node.type) {
    case 'emphasis':
    case 'strong':
    case 'strikethrough':
    case 'autolink':
    case 'mathInline':
      return true
    default:
      return false
  }
}

function hasOpenDelimiter(tail: DelimiterRun | null): boolean {
  for (let run = tail; run !== null; run = run.prev) {
    if (run.length > 0 && run.canOpen) return true
  }
  return false
}

/**
 * 返回下一个需要逐字符处理的位置。
 *
 * 普通 ASCII 文本连续段可整体切片；扩展触发字符、候选字符与核心特殊字符
 * 并入同一张位标记查找表，扫描单遍完成。候选触发字符处由 `checkCandidate`
 * 就地确认：确认失败继续直扫，确认命中的候选起点（可能回退到窗口内更早位置）
 * 成为停点。
 */
function nextInlineStop(source: string, index: number, context: ParseContext): number {
  if (context.inlineUnrestricted) return index
  const length = source.length
  const codes = context.inlineCodes
  let stop = index
  while (stop < length) {
    const code = source.charCodeAt(stop)
    const bits = code < 128 ? codes[code]! : 0
    if ((bits & CODE_SPECIAL) === 0) {
      stop++
      continue
    }
    if ((bits & CODE_CANDIDATE) === 0) {
      // 候选起点可能停点之前（如邮箱本地部分跨 `_`），先跨停点确认再真正停下。
      if ((bits & CODE_AHEAD) !== 0) {
        const ahead = context.inlineAheadExtensions
        const candidate =
          ahead.length === 1
            ? ahead[0]!.checkAhead!(source, stop, index)
            : confirmInline(ahead, source, stop, index, true)
        if (candidate >= 0) return candidate <= index ? index : candidate
      }
      break
    }
    const candidates = context.inlineCandidates
    const candidate =
      candidates.length === 1
        ? candidates[0]!.checkCandidate!(source, stop, index)
        : confirmInline(candidates, source, stop, index, false)
    if (candidate >= 0) return candidate <= index ? index : candidate
    if ((bits & CODE_TRIGGER) !== 0) break
    stop++
  }
  return stop
}

/** 依次询问多个扩展的候选或跨停点确认，返回最早的候选起点；全部否定返回 -1。 */
function confirmInline(
  extensions: ParseContext['inlineCandidates'],
  source: string,
  position: number,
  index: number,
  ahead: boolean,
): number {
  let best = -1
  for (let entry = 0; entry < extensions.length; entry++) {
    const extension = extensions[entry]!
    const found = ahead
      ? extension.checkAhead!(source, position, index)
      : extension.checkCandidate!(source, position, index)
    if (found >= 0 && (best < 0 || found < best)) best = found
  }
  return best
}

function matchCodeSpan(source: string, start: number): CodeSpanBounds | null {
  const openEnd = scanBacktickRun(source, start)
  const runLength = openEnd - start
  let search = openEnd
  while (search < source.length) {
    const tick = source.indexOf('`', search)
    if (tick < 0) return null
    const closeEnd = scanBacktickRun(source, tick)
    if (closeEnd - tick === runLength) {
      return { contentStart: openEnd, contentEnd: tick, end: closeEnd }
    }
    search = closeEnd
  }
  return null
}

/**
 * 乐观补全未闭合的行内代码：把反引号串之后的内容视为代码，直到缓冲区末尾。
 *
 * 末尾若只有长度不足的半个闭合串，则整个片段视作闭合标记而不进入代码内容。
 */
function matchUnclosedCodeSpan(source: string, start: number): CodeSpanBounds | null {
  const openEnd = scanBacktickRun(source, start)
  if (openEnd >= source.length) return null
  const openLength = openEnd - start
  let lastTick = -1
  let search = openEnd
  while (true) {
    const tick = source.indexOf('`', search)
    if (tick < 0) break
    lastTick = tick
    search = scanBacktickRun(source, tick)
  }
  if (lastTick >= 0 && search === source.length) {
    const closeLength = search - lastTick
    // 只有短于开启串的末尾片段才是半个闭合串；更长的串不能闭合，按内容处理。
    if (closeLength < openLength) {
      return { contentStart: openEnd, contentEnd: lastTick, end: source.length }
    }
  }
  return { contentStart: openEnd, contentEnd: source.length, end: source.length }
}

/**
 * 未闭合行内代码的乐观值：先保留全部内容（含边界空格），
 * 待真实闭合后再按 CommonMark 规则修剪，避免回收已输出字符。
 */
function unclosedCodeSpanValue(source: string, span: CodeSpanBounds): string {
  const content = source.slice(span.contentStart, span.contentEnd)
  return content.indexOf('\n') < 0 ? content : content.replaceAll('\n', ' ')
}

/** 自栈尾向前查找同字符且仍可开启的定界符。 */
function findTrailingOpener(tail: DelimiterRun | null, char: number): DelimiterRun | null {
  let run = tail
  while (run !== null) {
    if (run.char === char && run.length > 0 && run.canOpen) return run
    run = run.prev
  }
  return null
}

/** 构造只用于补全解析的虚拟闭合定界符，其文本不会进入输出。 */
function createSyntheticCloser(
  context: ParseContext,
  char: number,
  length: number,
  closed: boolean,
  prev: DelimiterRun | null,
): DelimiterRun {
  return {
    char,
    length,
    originalLength: length,
    canOpen: false,
    canClose: true,
    node: createTextNode(context, '', closed),
    prev,
    next: null,
  }
}

/** 乐观模式下闭合所有仍可开启的未匹配定界符，模拟补全后的嵌套结构。 */
function closeOpenDelimiters(
  context: ParseContext,
  nodes: InlineNode[],
  tail: DelimiterRun | null,
  closed: boolean,
): void {
  const openers: DelimiterRun[] = []
  for (let run = tail; run !== null; run = run.prev) {
    if (run.length > 0 && run.canOpen) openers.push(run)
  }
  // 由内向外补全，避免外层先包裹后把内层开启符移出顶层节点列表。
  for (const opener of openers) {
    if (opener.length === 0) continue
    const openerIndex = nodes.indexOf(opener.node)
    // 开启符之后没有任何内容时不产生空强调节点。
    if (openerIndex < 0 || openerIndex >= nodes.length - 1) continue
    const closer = createSyntheticCloser(context, opener.char, opener.length, closed, opener)
    nodes.push(closer.node)
    processEmphasis(nodes, closer, context, closed)
  }
}

/** 行内代码内容：换行转空格，首尾同为空格且并非全空格时各去一个。 */
function codeSpanValue(source: string, span: CodeSpanBounds): string {
  const content = source.slice(span.contentStart, span.contentEnd)
  let value = content.indexOf('\n') < 0 ? content : content.replaceAll('\n', ' ')
  if (
    value.length >= 2 &&
    value.charCodeAt(0) === CHAR_SPACE &&
    value.charCodeAt(value.length - 1) === CHAR_SPACE
  ) {
    let onlySpaces = true
    for (let index = 1; index < value.length - 1; index++) {
      if (value.charCodeAt(index) !== CHAR_SPACE) {
        onlySpaces = false
        break
      }
    }
    if (!onlySpaces) value = value.slice(1, -1)
  }
  return value
}

function createDelimiter(
  source: string,
  start: number,
  end: number,
  char: number,
  node: TextNode,
  prev: DelimiterRun | null,
): DelimiterRun {
  const flanking = delimiterFlanking(source, start, end, char)
  const delimiter: DelimiterRun = {
    char,
    length: end - start,
    originalLength: end - start,
    canOpen: flanking.canOpen,
    canClose: flanking.canClose,
    node,
    prev,
    next: null,
  }
  if (prev !== null) prev.next = delimiter
  return delimiter
}

/**
 * 按定界符两侧字符计算可开启/可闭合状态。
 *
 * 结果写入共享临时对象：两处调用都在下一次解析动作前消费完毕，
 * 期间不发生递归解析，避免每次定界符运行分配结果对象。
 */
const flankingResult = { canOpen: false, canClose: false }

function delimiterFlanking(
  source: string,
  start: number,
  end: number,
  char: number,
): { canOpen: boolean; canClose: boolean } {
  const before = start === 0 ? CHAR_SPACE : codePointBefore(source, start)
  const after = end === source.length ? CHAR_SPACE : (source.codePointAt(end) ?? CHAR_SPACE)
  const beforeWhitespace = isWhitespace(before)
  const beforePunctuation = isPunctuation(before)
  const afterWhitespace = isWhitespace(after)
  const afterPunctuation = isPunctuation(after)
  const leftFlanking =
    !afterWhitespace && (!afterPunctuation || beforeWhitespace || beforePunctuation)
  const rightFlanking =
    !beforeWhitespace && (!beforePunctuation || afterWhitespace || afterPunctuation)
  flankingResult.canOpen =
    char === CHAR_ASTERISK ? leftFlanking : leftFlanking && (!rightFlanking || beforePunctuation)
  flankingResult.canClose =
    char === CHAR_ASTERISK ? rightFlanking : rightFlanking && (!leftFlanking || afterPunctuation)
  return flankingResult
}

/** 反复用当前闭合定界符配对可开启的同字符定界符，返回新的栈尾。 */
function processEmphasis(
  nodes: InlineNode[],
  closer: DelimiterRun,
  context: ParseContext,
  closed: boolean,
): DelimiterRun | null {
  let tail: DelimiterRun | null = closer
  while (closer.length > 0) {
    const opener = findOpener(closer)
    if (opener === null) break
    tail = matchEmphasis(nodes, opener, closer, context, closed)
    if (closer.length === 0) break
  }
  return tail
}

function findOpener(closer: DelimiterRun): DelimiterRun | null {
  let opener = closer.prev
  while (opener !== null) {
    if (opener.char === closer.char && opener.canOpen && !violatesRuleOfThree(opener, closer)) {
      return opener
    }
    opener = opener.prev
  }
  return null
}

/**
 * 当定界符两侧都可能是开启/闭合时，长度之和不能是 3 的倍数，
 * 除非两侧原始长度自身都是 3 的倍数。
 */
function violatesRuleOfThree(opener: DelimiterRun, closer: DelimiterRun): boolean {
  if (!closer.canOpen && !opener.canClose) return false
  return (
    (opener.originalLength + closer.originalLength) % 3 === 0 &&
    (opener.originalLength % 3 !== 0 || closer.originalLength % 3 !== 0)
  )
}

function matchEmphasis(
  nodes: InlineNode[],
  opener: DelimiterRun,
  closer: DelimiterRun,
  context: ParseContext,
  closed: boolean,
): DelimiterRun | null {
  const use = opener.length >= 2 && closer.length >= 2 ? 2 : 1
  // opener 一定在 closer 之前且相距不远，从 closer 下标反向找，省去全数组前扫。
  const closerIndex = nodes.indexOf(closer.node)
  const openerIndex = nodes.lastIndexOf(opener.node, closerIndex)

  opener.length -= use
  closer.length -= use

  // 合并提取中间节点与替换被消费的定界符，避免多次 splice 搬移数组尾部。
  const middle = closerIndex - openerIndex - 1
  const children = middle > 0 ? mergeTextNodes(nodes.slice(openerIndex + 1, closerIndex)) : []

  let spliceStart = openerIndex
  if (opener.length > 0) {
    opener.node.value = delimiterText(opener.char, opener.length)
    spliceStart = openerIndex + 1
  }
  let spliceEnd = closerIndex + 1
  if (closer.length > 0) {
    closer.node.value = delimiterText(closer.char, closer.length)
    spliceEnd = closerIndex
  }
  const deleteCount = spliceEnd - spliceStart
  if (children.length > 0) {
    nodes.splice(spliceStart, deleteCount, createEmphasisNode(context, children, use === 2, closed))
  } else {
    nodes.splice(spliceStart, deleteCount)
  }

  opener.next = closer
  closer.prev = opener

  if (opener.length === 0) unlinkDelimiter(opener)
  const tailAfter = closer.length === 0 ? closer.prev : closer
  if (closer.length === 0) unlinkDelimiter(closer)
  return tailAfter
}

function unlinkDelimiter(delimiter: DelimiterRun): void {
  if (delimiter.prev !== null) delimiter.prev.next = delimiter.next
  if (delimiter.next !== null) delimiter.next.prev = delimiter.prev
  delimiter.prev = null
  delimiter.next = null
}

function mergeTextNodes(
  nodes: InlineNode[],
  sharedNodes: readonly InlineNode[] | null = null,
  sharedCount = 0,
): InlineNode[] {
  let write = 0
  for (let read = 0; read < nodes.length; read++) {
    const node = nodes[read]
    if (node.type === 'text' && write > 0) {
      const previous = nodes[write - 1]
      if (previous.type === 'text') {
        const value = previous.value + node.value
        if (
          sharedNodes !== null &&
          write - 1 < sharedCount &&
          previous === sharedNodes[write - 1]
        ) {
          // 合并落入共享前缀边界：先复制文本节点，避免原地改写旧提示快照里的对象。
          nodes[write - 1] = { ...previous, value }
        } else {
          previous.value = value
        }
        continue
      }
    }
    nodes[write++] = node
  }
  nodes.length = write
  return nodes
}

function scanBacktickRun(source: string, start: number): number {
  let index = start
  while (index < source.length && source.charCodeAt(index) === CHAR_BACKTICK) index++
  return index
}

function scanDelimiterRun(source: string, start: number, char: number): number {
  let index = start
  while (index < source.length && source.charCodeAt(index) === char) index++
  return index
}

function countPrecedingSpaces(source: string, end: number): number {
  let count = 0
  let index = end
  while (index > 0 && source.charCodeAt(index - 1) === CHAR_SPACE) {
    count++
    index--
  }
  return count
}

/** 取 index 前一个完整 Unicode 码点，避免把代理对拆成两个码元。 */
function codePointBefore(source: string, index: number): number {
  const low = source.charCodeAt(index - 1)
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = source.charCodeAt(index - 2)
    if (high >= 0xd800 && high <= 0xdbff) {
      return (high - 0xd800) * 0x400 + (low - 0xdc00) + 0x10000
    }
  }
  return low
}

function delimiterText(char: number, length: number): string {
  return String.fromCharCode(char).repeat(length)
}

function isWhitespace(code: number): boolean {
  if (code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === 13) return true
  if (code < 0xa0) return false
  return UNICODE_WHITESPACE.test(String.fromCodePoint(code))
}

/** CommonMark 0.31.2 的标点包含 Unicode P 与 S 两类，按完整码点判定。 */
function isPunctuation(code: number): boolean {
  if (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  ) {
    return true
  }
  if (code < 0xa0) return false
  return UNICODE_PUNCTUATION_OR_SYMBOL.test(String.fromCodePoint(code))
}

function createTextNode(context: ParseContext, value: string, closed: boolean): TextNode {
  return { id: context.nextId++, version: 0, closed, type: 'text', value }
}

function createEmphasisNode(
  context: ParseContext,
  children: InlineNode[],
  strong: boolean,
  closed: boolean,
): EmphasisNode | StrongNode {
  if (strong) {
    return { id: context.nextId++, version: 0, closed, type: 'strong', children }
  }
  return { id: context.nextId++, version: 0, closed, type: 'emphasis', children }
}

function createCodeSpanNode(context: ParseContext, value: string, closed: boolean): CodeSpanNode {
  return { id: context.nextId++, version: 0, closed, type: 'codeSpan', value }
}

function createBreakNode(context: ParseContext, closed: boolean): BreakNode {
  return { id: context.nextId++, version: 0, closed, type: 'break' }
}

interface ParsedLinkNode {
  node: LinkNode | ImageNode
  /** 整个链接/图片构造之后的位置。 */
  end: number
  /** 是否通过 `optimistic` 策略补全未闭合的目标。 */
  unclosed: boolean
}

/**
 * 解析 `[text](...)`、`[text][label]`（含折叠/快捷引用）或 `![...]`。
 *
 * 引用只查当前已登记的标签；链接文本内出现嵌套链接时整体放弃外层链接。
 */
function parseLinkOrImage(
  source: string,
  bracketIndex: number,
  context: ParseContext,
  closed: boolean,
  image: boolean,
): ParsedLinkNode | null {
  const labelEnd = findLinkLabelEnd(source, bracketIndex)
  if (labelEnd < 0) return null
  const textSource = source.slice(bracketIndex + 1, labelEnd)
  const after = labelEnd + 1
  let destination = ''
  let title: string | null = null
  let end = -1
  let unclosed = false

  if (source.charCodeAt(after) === CHAR_OPEN_PAREN) {
    const inline = matchInlineLink(source, after, context.decodeEntity)
    if (inline !== null) {
      destination = inline.destination
      title = inline.title
      end = inline.end
    }
  }

  if (end < 0 && source.charCodeAt(after) === CHAR_OPEN_BRACKET) {
    const reference = matchReferenceLabel(source, after)
    if (reference !== null) {
      const definition = lookupDefinition(
        context,
        reference.raw.length === 0 ? textSource : reference.raw,
      )
      if (definition === null) return null
      destination = definition.destination
      title = definition.title
      end = reference.end
    }
  }

  if (
    end < 0 &&
    context.inlineUnclosed === 'optimistic' &&
    source.charCodeAt(after) === CHAR_OPEN_PAREN
  ) {
    // 未闭合的行内链接/图片按缓冲区末尾补全目标，闭合后节点类型保持一致。
    const target = matchUnclosedLinkTarget(source, after + 1, context.decodeEntity)
    if (target !== null) {
      destination = target.destination
      title = target.title
      end = source.length
      unclosed = true
    }
  }

  if (end < 0) {
    const definition = lookupDefinition(context, textSource)
    if (definition === null) return null
    destination = definition.destination
    title = definition.title
    end = after
  }

  const id = context.nextId++
  const children = parseInline(textSource, context, { closed, trimTrailingWhitespace: false })
  if (!image && containsNestedLink(children)) return null
  const node: LinkNode | ImageNode = image
    ? { id, version: 0, closed, type: 'image', destination, title, children }
    : { id, version: 0, closed, type: 'link', destination, title, children }
  return { node, end, unclosed }
}

function lookupDefinition(context: ParseContext, rawLabel: string) {
  if (rawLabel.length === 0 || rawLabel.length > MAX_LABEL_LENGTH) return null
  return context.definitions.get(normalizeLabel(rawLabel)) ?? null
}

interface UnclosedLinkTarget {
  destination: string
  title: string | null
}

/**
 * 未闭合 `(` 之后的目标片段。
 *
 * 返回 null 表示目标已经出现可闭合链接的 `)`（语法完整但无效），
 * 或出现其他非法字符，应保持字面量；否则按缓冲区末尾补全目标与标题。
 */
function matchUnclosedLinkTarget(
  source: string,
  start: number,
  decodeEntity: ParseContext['decodeEntity'],
): UnclosedLinkTarget | null {
  let index = start
  while (index < source.length && isLinkWhitespace(source.charCodeAt(index))) index++

  let destination = ''
  if (source.charCodeAt(index) === CHAR_LT) {
    const angle = scanAngleTarget(source, index)
    if (angle === null) return null
    if (angle.end < 0) {
      return { destination: decodeEscapesAndEntities(angle.value, decodeEntity), title: null }
    }
    destination = decodeEscapesAndEntities(angle.value, decodeEntity)
    index = angle.end
  } else {
    const bare = scanBareTarget(source, index)
    if (bare.closed) return null
    if (bare.depth > 0 && bare.end < source.length) return null
    destination = decodeEscapesAndEntities(bare.value, decodeEntity)
    index = bare.end
  }

  if (index >= source.length) return { destination, title: null }
  while (index < source.length && isLinkWhitespace(source.charCodeAt(index))) index++
  if (index >= source.length) return { destination, title: null }
  if (source.charCodeAt(index) === CHAR_CLOSE_PAREN) return null

  const title = scanTitle(source, index)
  if (title === null) return null
  if (!title.closed) return { destination, title: null }
  index = title.end
  while (index < source.length && isLinkWhitespace(source.charCodeAt(index))) index++
  if (index >= source.length) {
    return { destination, title: decodeEscapesAndEntities(title.value, decodeEntity) }
  }
  return null
}

/** 扫描 `<...>` 目标；`end < 0` 表示尖括号尚未闭合。 */
function scanAngleTarget(source: string, start: number): { value: string; end: number } | null {
  let index = start + 1
  let value = ''
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === CHAR_GT) return { value, end: index + 1 }
    if (code === CHAR_LF || code === CHAR_CR || code === CHAR_LT) return null
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(source.charCodeAt(index + 1))) {
      value += source.slice(index, index + 2)
      index += 2
      continue
    }
    value += source[index]
    index++
  }
  return { value, end: -1 }
}

/** 扫描裸目标；`closed` 表示已遇到可闭合链接的 `)`，`depth` 为残留括号深度。 */
function scanBareTarget(
  source: string,
  start: number,
): { value: string; end: number; depth: number; closed: boolean } {
  let index = start
  let depth = 0
  let value = ''
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (isLinkWhitespace(code)) break
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(source.charCodeAt(index + 1))) {
      value += source.slice(index, index + 2)
      index += 2
      continue
    }
    if (code === CHAR_OPEN_PAREN) {
      depth++
    } else if (code === CHAR_CLOSE_PAREN) {
      if (depth === 0) return { value, end: index, depth, closed: true }
      depth--
    } else if (code < 32 || code === 127) {
      break
    }
    value += source[index]
    index++
  }
  return { value, end: index, depth, closed: false }
}

/** 扫描标题；`closed` 表示结束引号已出现。 */
function scanTitle(
  source: string,
  start: number,
): { value: string; end: number; closed: boolean } | null {
  const opener = source.charCodeAt(start)
  if (opener !== CHAR_DOUBLE_QUOTE && opener !== CHAR_SINGLE_QUOTE && opener !== CHAR_OPEN_PAREN) {
    return null
  }
  const closer = opener === CHAR_OPEN_PAREN ? CHAR_CLOSE_PAREN : opener
  let index = start + 1
  let value = ''
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === closer) return { value, end: index + 1, closed: true }
    if (code === CHAR_BACKSLASH && isAsciiPunctuation(source.charCodeAt(index + 1))) {
      value += source.slice(index, index + 2)
      index += 2
      continue
    }
    value += source[index]
    index++
  }
  return { value, end: source.length, closed: false }
}

/** 链接文本内不得再出现行内链接（包括图片 alt 中的链接）。 */
function containsNestedLink(nodes: InlineNode[]): boolean {
  for (const node of nodes) {
    if (node.type === 'link') return true
    if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'image') {
      if (containsNestedLink(node.children)) return true
    }
  }
  return false
}

function createAutolinkNode(
  context: ParseContext,
  destination: string,
  value: string,
  closed: boolean,
): AutolinkNode {
  return { id: context.nextId++, version: 0, closed, type: 'autolink', destination, value }
}
