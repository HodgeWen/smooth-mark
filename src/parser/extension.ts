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
  /** 可在行内任意位置触发的字符；与 `nextCandidate` 配合声明扩展的候选位置。 */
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
   * 返回 `index` 之后下一个可能匹配的位置。
   *
   * 没有 `triggers` 也没有本方法时，行内扫描会退回逐字符尝试。
   */
  nextCandidate?(this: void, source: string, index: number): number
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

/** 一组可选语法扩展；基础语法不依赖任何具体实现。 */
export interface ParserExtension {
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
    if (!blockMayStart(source, block, start, lineEnd)) continue
    if (block.canStart(state, start, lineEnd, nextStart)) return block
  }
  return null
}

/** 按扩展声明的触发字符快速跳过不可能命中的行。 */
function blockMayStart(
  source: string,
  block: BlockExtension,
  start: number,
  lineEnd: number,
): boolean {
  const triggers = block.triggers
  if (triggers === undefined) return true
  if (block.triggerAnywhere === true) {
    for (let index = 0; index < triggers.length; index++) {
      const found = source.indexOf(triggers[index]!, start)
      if (found >= 0 && found < lineEnd) return true
    }
    return false
  }
  const first = source[start]
  return first !== undefined && triggers.includes(first)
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
  const first = text.charAt(0)
  for (const extension of context.extensions) {
    const taskList = extension.taskList
    if (taskList === undefined) continue
    const triggers = taskList.triggers
    if (triggers !== undefined && (first === '' || !triggers.includes(first))) continue
    const match = taskList.match(text)
    if (match !== null) return match
  }
  return null
}
