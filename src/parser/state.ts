import type { BlockNode, DecodeEntity } from '../model'
import type { LinkDefinition } from './link-definition'

/** 跨递归层级共享的解析状态。 */
export interface ParseContext {
  nextId: number
  /** 已登记的链接引用定义，按标签索引；同标签保留首次定义。 */
  definitions: Map<string, LinkDefinition>
  decodeEntity: DecodeEntity | null
}

/** 在单层块扫描中记录是否有空行分隔了两个直接子块。 */
export interface LooseTracker {
  loose: boolean
}

/** 单层块扫描状态。 */
export interface ScanState {
  context: ParseContext
  source: string
  closed: boolean
  nodes: BlockNode[]
  loose: LooseTracker | null
  /** 已输出节点后是否又遇到空行，用于松列表判定。 */
  sawBlank: boolean
  /** 上个子块是否消费了尾部空行，需在父级判定为空行分隔。 */
  consumedBlank: boolean
  /** 当前源码各逻辑行的绝对列基线，用于制表符按原始列展开。 */
  lineBases: Map<number, number> | null
  /** 由外层容器惰性续行而来的行起点；这些行不能按 Setext 下划线解释。 */
  lazyStarts: Set<number> | null
}

/** 取某行逻辑 0 列对应的文档绝对列；根级文档为 0。 */
export function baseAt(state: ScanState, lineStart: number): number {
  return state.lineBases?.get(lineStart) ?? 0
}

export type ScanBlocks = (
  context: ParseContext,
  source: string,
  closed: boolean,
  nodes: BlockNode[],
  loose?: LooseTracker | null,
  lazyStarts?: Set<number> | null,
  lineBases?: Map<number, number> | null,
) => void

export function createContext(decodeEntity: DecodeEntity | null = null): ParseContext {
  return { nextId: 0, definitions: new Map(), decodeEntity }
}
