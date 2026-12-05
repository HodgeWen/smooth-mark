import type { InlineNode } from '../model'
import type { ParseContext, ScanState } from './state'

/** 块级扩展解析器；用于表格等需要独占块级的可选语法。 */
export interface BlockExtension {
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
  for (const extension of state.context.extensions) {
    const block = extension.block
    if (block !== undefined && block.canStart(state, start, lineEnd, nextStart)) return block
  }
  return null
}

/** 按注册顺序返回首个命中的行内扩展。 */
export function matchInlineExtension(
  source: string,
  index: number,
  context: ParseContext,
  closed: boolean,
): InlineExtensionMatch | null {
  for (const extension of context.extensions) {
    const inline = extension.inline
    if (inline === undefined) continue
    const match = inline.match(source, index, context, closed)
    if (match !== null) return match
  }
  return null
}

/** 按注册顺序返回首个命中的任务列表标记。 */
export function matchTaskList(context: ParseContext, text: string): TaskListMatch | null {
  for (const extension of context.extensions) {
    const match = extension.taskList?.match(text)
    if (match !== undefined && match !== null) return match
  }
  return null
}
