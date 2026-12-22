import type { ContainerNode, ParserExtension } from '../model'
import { mapChildStarts, setBlockBounds, takeBlockResume } from '../parser/block-bounds'
import type { BlockExtension, InternalParserExtension } from '../parser/extension'
import {
  findLineBreak,
  isSpaceOrTab,
  leadingIndent,
  lineContentEnd,
  nextLineStart,
  skipIndent,
  trimLineEnd,
} from '../parser/line'
import type { FenceOpening } from '../parser/marker'
import { isFenceClosing, matchFenceOpening } from '../parser/marker'
import type { ScanState } from '../parser/state'
import { baseAt } from '../parser/state'

/** 自定义块级容器规则。 */
export interface ContainerRule {
  /** 容器定界符，默认 `:::`。 */
  delimiter?: string
  /** 容器名称校验函数；返回 false 时该行按普通文本处理。 */
  validateName?: (name: string) => boolean
  /**
   * 参数提取函数；入参为名称之后的空白分隔令牌，返回 null 时该行按普通文本处理。
   *
   * 默认解析 `key=value`，值可用单/双引号包裹以包含空白。
   */
  extractParams?: (tokens: readonly string[]) => Record<string, string> | null
}

interface ResolvedContainerRule {
  delimiter: string
  validateName: (name: string) => boolean
  extractParams: ((tokens: readonly string[]) => Record<string, string> | null) | null
}

interface ContainerFence {
  /** 定界符之后的载荷；null 表示不带载荷的闭合定界符行。 */
  payload: string | null
}

interface ContainerOpening {
  name: string
  title: string | null
  params: Record<string, string>
}

interface InnerBody {
  source: string
  lineBases: Map<number, number>
}

const CHAR_DOUBLE_QUOTE = 34
const CHAR_SINGLE_QUOTE = 39

const DEFAULT_DELIMITER = ':::'
const DEFAULT_NAME = /^[A-Za-z][A-Za-z0-9._-]*$/
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/

/**
 * 创建自定义块级容器扩展。
 *
 * 默认语法为 `::: name key=value` 起始、单独一行 `:::` 闭合；容器可同名或异名嵌套，
 * 未闭合时延续到输入结束。未开启该扩展时 `:::` 按普通段落文本处理。
 */
export function container(rule: ContainerRule = {}): ParserExtension {
  const resolved: ResolvedContainerRule = {
    delimiter:
      rule.delimiter === undefined || rule.delimiter === '' ? DEFAULT_DELIMITER : rule.delimiter,
    validateName: rule.validateName ?? ((name) => DEFAULT_NAME.test(name)),
    extractParams: rule.extractParams ?? null,
  }
  const block: BlockExtension = {
    triggers: resolved.delimiter.charAt(0),
    canStart(state, start, lineEnd) {
      return matchOpening(state.source, start, lineEnd, resolved) !== null
    },
    parse(state, start, lineEnd, nextStart) {
      return parseContainer(state, start, lineEnd, nextStart, resolved)
    },
  }
  const extension: InternalParserExtension = { block }
  return extension as unknown as ParserExtension
}

function parseContainer(
  state: ScanState,
  start: number,
  lineEnd: number,
  nextStart: number,
  rule: ResolvedContainerRule,
): number {
  const source = state.source
  const opening = matchOpening(source, start, lineEnd, rule)
  if (opening === null) return nextStart

  const node: ContainerNode = {
    id: state.context.nextId++,
    version: 0,
    closed: false,
    type: 'container',
    name: opening.name,
    title: opening.title,
    params: opening.params,
    children: [],
  }
  state.nodes.push(node)

  // beginBlock 记录的是行起点，此处 start 已剥离行首缩进，回退同行空白得到行起点。
  let blockStart = start
  while (blockStart > 0 && isSpaceOrTab(source.charCodeAt(blockStart - 1))) blockStart--
  const resume =
    blockStart === state.resumeAt ? takeBlockResume<ContainerNode>(state, 'container') : null

  const lines: string[] = []
  const bases: number[] = []
  const lineStarts: number[] = []
  let trailingBreak = false
  let lineStart = nextStart
  if (resume !== null) {
    node.children = resume.node.children.slice(0, resume.from)
    // 窗口首行的续解析源码起点 = 真实偏移 − 平移量，恰好是 opening 之后。
    lineStart = resume.childStarts[resume.from] - resume.shift
  }
  let lineBreak = 0
  let contentEnd = 0
  let base = 0
  let terminated = false
  let depth = 0
  let codeFence: FenceOpening | null = null
  const pushLine = (): void => {
    lines.push(source.slice(lineStart, contentEnd))
    bases.push(base)
    lineStarts.push(lineStart)
    trailingBreak = lineBreak < source.length
  }

  while (lineStart < source.length) {
    lineBreak = findLineBreak(source, lineStart)
    contentEnd = lineContentEnd(source, lineBreak, lineStart)
    const next = nextLineStart(source, lineBreak)
    const lineClosed = state.closed || lineBreak < source.length
    base = baseAt(state, lineStart)

    if (codeFence !== null) {
      if (isFenceClosing(source, lineStart, contentEnd, codeFence.marker, codeFence.size, base)) {
        codeFence = null
      }
    } else {
      const indent = leadingIndent(source, lineStart, contentEnd, base)
      if (indent < 4) {
        const contentStart = skipIndent(source, lineStart, contentEnd, 3)
        const fenceOpening = matchFenceOpening(source, contentStart, contentEnd, indent)
        if (fenceOpening !== null) {
          codeFence = fenceOpening
        } else {
          const fence = matchContainerFence(source, contentStart, contentEnd, rule.delimiter)
          if (fence !== null && fence.payload === null) {
            if (!lineClosed) {
              // 未换行的裸定界符仍可能被后续分片改写成开启行，暂按内容保留。
              pushLine()
              lineStart = next
              continue
            }
            if (depth === 0) {
              terminated = true
              lineStart = next
              break
            }
            depth--
          } else if (
            fence !== null &&
            matchOpening(source, contentStart, contentEnd, rule) !== null
          ) {
            depth++
          }
        }
      }
    }

    pushLine()
    lineStart = next
  }

  const innerClosed = terminated || state.closed
  const body = buildBody(lines, bases, trailingBreak)
  const innerStarts = scanBody(state, body, innerClosed, node)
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

function scanBody(
  state: ScanState,
  body: InnerBody,
  closed: boolean,
  node: ContainerNode,
): number[] {
  // 直接复用块扫描器递归解析容器内容；内部闭合同样沿共享对账逻辑冻结。
  return state.scan(state.context, body.source, closed, node.children, null, null, body.lineBases)
}

function buildBody(
  lines: readonly string[],
  bases: readonly number[],
  trailingBreak: boolean,
): InnerBody {
  let source = ''
  const lineBases = new Map<number, number>()
  for (let index = 0; index < lines.length; index++) {
    if (index > 0) source += '\n'
    lineBases.set(source.length, bases[index] ?? 0)
    source += lines[index]
  }
  if (trailingBreak || (lines.length > 0 && lines[lines.length - 1] === '')) {
    source += '\n'
  }
  return { source, lineBases }
}

function matchOpening(
  source: string,
  start: number,
  end: number,
  rule: ResolvedContainerRule,
): ContainerOpening | null {
  const fence = matchContainerFence(source, start, end, rule.delimiter)
  if (fence === null || fence.payload === null) return null

  const payload = fence.payload
  let nameEnd = 0
  while (nameEnd < payload.length && !isSpaceOrTab(payload.charCodeAt(nameEnd))) nameEnd++
  if (nameEnd === 0) return null
  const name = payload.slice(0, nameEnd)
  if (!rule.validateName(name)) return null

  let restStart = nameEnd
  while (restStart < payload.length && isSpaceOrTab(payload.charCodeAt(restStart))) restStart++
  const rest = restStart < payload.length ? payload.slice(restStart) : ''

  if (rule.extractParams !== null) {
    const tokens = rest === '' ? [] : tokenize(rest)
    if (tokens === null) return null
    const params = rule.extractParams(tokens)
    if (params === null) return null
    return { name, title: null, params }
  }

  if (rest === '') return { name, title: null, params: {} }
  const { params, title } = parseDefaultParamsAndTitle(rest)
  return { name, title, params }
}

/** 从载荷尾部依次读取前导 `key=value` 参数，遇到首个非参数片段即视为自由标题。 */
function parseDefaultParamsAndTitle(rest: string): {
  params: Record<string, string>
  title: string | null
} {
  const entries: [string, string][] = []
  let cursor = 0
  const length = rest.length

  while (cursor < length) {
    const paramStart = cursor
    let keyEnd = cursor
    while (keyEnd < length) {
      const code = rest.charCodeAt(keyEnd)
      if (code === 61 /* = */ || isSpaceOrTab(code)) break
      keyEnd++
    }
    if (keyEnd <= paramStart || keyEnd >= length || rest.charCodeAt(keyEnd) !== 61) break
    const key = rest.slice(paramStart, keyEnd)
    if (!PARAM_KEY.test(key)) break

    const valueStart = keyEnd + 1
    let value: string
    if (
      valueStart < length &&
      (rest.charCodeAt(valueStart) === CHAR_DOUBLE_QUOTE ||
        rest.charCodeAt(valueStart) === CHAR_SINGLE_QUOTE)
    ) {
      const quote = rest[valueStart]!
      const closeQuote = rest.indexOf(quote, valueStart + 1)
      if (
        closeQuote < 0 ||
        (closeQuote + 1 < length && !isSpaceOrTab(rest.charCodeAt(closeQuote + 1)))
      ) {
        break
      }
      value = rest.slice(valueStart + 1, closeQuote)
      cursor = closeQuote + 1
    } else {
      let valueEnd = valueStart
      let hasQuote = false
      while (valueEnd < length) {
        const code = rest.charCodeAt(valueEnd)
        if (isSpaceOrTab(code)) break
        if (code === CHAR_DOUBLE_QUOTE || code === CHAR_SINGLE_QUOTE) {
          hasQuote = true
          break
        }
        valueEnd++
      }
      if (hasQuote) break
      value = rest.slice(valueStart, valueEnd)
      cursor = valueEnd
    }

    entries.push([key, value])
    while (cursor < length && isSpaceOrTab(rest.charCodeAt(cursor))) cursor++
  }

  return {
    params: entries.length === 0 ? {} : Object.fromEntries(entries),
    title: cursor < length ? rest.slice(cursor) : null,
  }
}

function matchContainerFence(
  source: string,
  start: number,
  end: number,
  delimiter: string,
): ContainerFence | null {
  if (!source.startsWith(delimiter, start)) return null
  let index = start + delimiter.length
  // 定界符后必须是空白或行尾，避免把更长标记或普通文本误判为容器。
  if (index < end && !isSpaceOrTab(source.charCodeAt(index))) return null
  while (index < end && isSpaceOrTab(source.charCodeAt(index))) index++
  if (index >= end) return { payload: null }
  return { payload: source.slice(index, trimLineEnd(source, index, end)) }
}

/** 按空白切分载荷，引号内的空白保留在同一个令牌中。 */
function tokenize(payload: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let quote = 0
  for (let index = 0; index < payload.length; index++) {
    const code = payload.charCodeAt(index)
    if (quote !== 0) {
      current += payload[index]
      if (code === quote) quote = 0
      continue
    }
    if (code === CHAR_DOUBLE_QUOTE || code === CHAR_SINGLE_QUOTE) {
      quote = code
      current += payload[index]
      continue
    }
    if (isSpaceOrTab(code)) {
      if (current !== '') {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += payload[index]
  }
  if (quote !== 0) return null
  if (current !== '') tokens.push(current)
  return tokens
}
