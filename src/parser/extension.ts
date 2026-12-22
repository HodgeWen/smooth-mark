import type { InlineNode } from '../model'
import type { ParseContext, ScanState } from './state'

/** 块级扩展解析器；用于表格等需要独占块级的可选语法。 */
export interface BlockExtension {
  /** 可能触发行首块解析的字符；省略表示每行都尝试。 */
  triggers?: string
  /** triggers 是否可在行内任意位置出现；默认只看行首字符。 */
  triggerAnywhere?: boolean
  /** 当前行是否开始一个扩展块；只做匹配，不产生节点。 */
  canStart(state: ScanState, start: number, lineEnd: number, nextStart: number): boolean
  /** 解析已由 `canStart` 确认的扩展块，返回块结束后的下一位置。 */
  parse(state: ScanState, start: number, lineEnd: number, nextStart: number): number
}

/** 行内扩展匹配结果。 */
export interface InlineExtensionMatch {
  node: InlineNode
  /** 匹配结束后的源码位置。 */
  end: number
}

/** 行内扩展解析器；在每个行内扫描位置优先尝试。 */
export interface InlineExtension {
  /** 扩展自身语法必然出现的触发字符；扫描在每个该字符处尝试 `match`。 */
  triggers?: string
  /**
   * 声明惰性分片追加快路径不可能命中该扩展。
   *
   * 惰性分片只含字母、数字、空白与惰性标点（再减去各扩展声明的 `triggers`
   * 与 `reuseOpeners` 字符）。未声明时，没有 `triggers` 的扩展会让整个直接
   * 追加快路径禁用，声明了 `triggers` 的扩展由 stream 把触发字符从惰性集合
   * 中剔除。可能匹配普通文本的扩展必须显式声明并自行保证边界
   * （GFM 自动链接由 stream 的尾词风险检查兜底）。
   */
  fastAppendSafe?: boolean
  /**
   * 失败匹配后仍可能被后续输入补全的触发字符。
   *
   * 流式行内解析会在这些字符处保留稳定前缀检查点之前的内容；
   * 未声明时按扩展的全部 `triggers` 处理，没有触发字符则保守地视为任意候选。
   */
  reuseOpeners?: string
  /**
   * 可能预示匹配起点的字符；并入行内扫描查找表，命中时调用 `checkCandidate`
   * 确认。确认失败则继续直扫，普通文本不因此被二次扫描。不得与 `triggers`
   * 重叠（重叠字符按 `triggers` 语义处理即可，候选确认只会多做一次否定判断）。
   */
  candidateTriggers?: string
  /**
   * 在 `candidateTriggers` 字符处确认候选。
   *
   * 返回候选匹配的起点：通常就是 `position`，也可能回退到窗口内更早的位置
   * （如邮箱本地部分起点），但不得小于 `index`；确认失败返回 -1，扫描继续直扫。
   */
  checkCandidate?(this: void, source: string, position: number, index: number): number
  /**
   * `match` 可能返回非 null 的全部起始字符。
   *
   * 行内扫描据此跳过不可能命中的停点（换行、与扩展无关的核心特殊字符），
   * 省去每次停点的匹配分发。未声明时保守地视为任意字符都可能命中；
   * 含非 ASCII 起始字符时同样按未声明处理（查找表只覆盖 ASCII）。
   */
  matchTriggers?: string
  /**
   * 候选起点可能落在核心特殊字符之前、而确认依据（如邮箱的 `@`）在其后的语法，
   * 声明这些核心特殊字符；扫描在它们处停下时先调用 `checkAhead` 跨停点确认。
   * 例如 `_` 既是核心定界符又是邮箱本地字符，`a_b@x.com` 的候选起点 `a`
   * 在 `_` 之前，需越过 `_` 看到 `@` 才能确认。
   */
  aheadTriggers?: string
  /** 在 `aheadTriggers` 停点处跨停点确认候选；返回候选起点或 -1，约定同 `checkCandidate`。 */
  checkAhead?(this: void, source: string, position: number, index: number): number
  match(
    source: string,
    index: number,
    context: ParseContext,
    closed: boolean,
  ): InlineExtensionMatch | null
}

/** 任务列表标记匹配结果。 */
export interface TaskListMatch {
  checked: boolean
  /** 去掉任务标记后的列表项首行内容。 */
  content: string
}

/** 任务列表扩展；仅作用于列表项的首个段落文本。 */
export interface TaskListExtension {
  /** 可能触发的首字符；省略时每个列表项都尝试。 */
  triggers?: string
  match(text: string): TaskListMatch | null
}

/** 内部扩展实现结构；对外经不透明句柄 `ParserExtension` 隐藏内部扫描状态。 */
export interface InternalParserExtension {
  block?: BlockExtension
  inline?: InlineExtension
  taskList?: TaskListExtension
}

/** 按注册顺序返回首个声明当前行可开始的块级扩展。 */
export function matchBlockExtension(
  state: ScanState,
  start: number,
  lineEnd: number,
  nextStart: number,
): BlockExtension | null {
  const source = state.source
  for (const extension of state.context.extensions) {
    const block = extension.block
    if (block === undefined) continue
    if (!blockMayStart(state, source, block, start, lineEnd)) continue
    if (block.canStart(state, start, lineEnd, nextStart)) return block
  }
  return null
}

/** 按扩展声明的触发字符快速跳过不可能命中的行。 */
function blockMayStart(
  state: ScanState,
  source: string,
  block: BlockExtension,
  start: number,
  lineEnd: number,
): boolean {
  const triggers = block.triggers
  if (triggers === undefined) return true
  if (block.triggerAnywhere === true) {
    if (triggers.length === 1 && (state.anywhereNext === -2 || state.anywhereChar === triggers)) {
      if (state.anywhereNext === -2 || (state.anywhereNext >= 0 && state.anywhereNext < start)) {
        state.anywhereNext = source.indexOf(triggers, start)
        state.anywhereChar = triggers
      }
      return state.anywhereNext >= 0 && state.anywhereNext < lineEnd
    }
    // 限定在行内扫描：indexOf 会越过行尾继续向前，令无触发字符的行多扫全文。
    for (let index = 0; index < triggers.length; index++) {
      const code = triggers.charCodeAt(index)
      for (let cursor = start; cursor < lineEnd; cursor++) {
        if (source.charCodeAt(cursor) === code) return true
      }
    }
    return false
  }
  return includesTriggerCode(triggers, source.charCodeAt(start))
}

function includesTriggerCode(triggers: string, code: number): boolean {
  for (let index = 0; index < triggers.length; index++) {
    if (triggers.charCodeAt(index) === code) return true
  }
  return false
}

/** 按注册顺序返回首个命中的行内扩展。 */
export function matchInlineExtension(
  source: string,
  index: number,
  context: ParseContext,
  closed: boolean,
): InlineExtensionMatch | null {
  for (const inline of context.inlineExtensions) {
    const match = inline.match(source, index, context, closed)
    if (match !== null) return match
  }
  return null
}

/** 按注册顺序返回首个命中的任务列表标记。 */
export function matchTaskList(context: ParseContext, text: string): TaskListMatch | null {
  const first = text.charCodeAt(0)
  for (const extension of context.extensions) {
    const taskList = extension.taskList
    if (taskList === undefined) continue
    const triggers = taskList.triggers
    if (triggers !== undefined && (Number.isNaN(first) || !includesTriggerCode(triggers, first))) {
      continue
    }
    const match = taskList.match(text)
    if (match !== null) return match
  }
  return null
}
