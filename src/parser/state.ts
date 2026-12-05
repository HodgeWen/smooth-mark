import type { BlockNode, DecodeEntity, InlineUnclosedPolicy } from '../model'
import type { ParserExtension } from './extension'
import type { LinkDefinition } from './link-definition'

/** 跨递归层级共享的解析状态。 */
export interface ParseContext {
  nextId: number
  /** 已登记的链接引用定义，按标签索引；同标签保留首次定义。 */
  definitions: Map<string, LinkDefinition>
  /** 按登记顺序排列的定义；包含调用方预置的前缀定义。 */
  definitionOrder: LinkDefinition[]
  /** 与 `definitionOrder` 平行，记录登记时已完成的顶层块数量。 */
  definitionOwners: number[]
  /** 当前正在解析的顶层块完成后将拥有的块数量，供嵌套定义归属。 */
  definitionOwner: number
  decodeEntity: DecodeEntity | null
  /** 已启用的可选语法扩展。 */
  extensions: readonly ParserExtension[]
  /** 行内未闭合语法策略；块闭合后仍按同一策略解释未闭合语法。 */
  inlineUnclosed: InlineUnclosedPolicy
}

/** 在单层块扫描中记录是否有空行分隔了两个直接子块。 */
export interface LooseTracker {
  loose: boolean
}

export type ScanBlocks = (
  context: ParseContext,
  source: string,
  closed: boolean,
  nodes: BlockNode[],
  loose?: LooseTracker | null,
  lazyStarts?: Set<number> | null,
  lineBases?: Map<number, number> | null,
  starts?: number[] | null,
) => void

/** 单层块扫描状态。 */
export interface ScanState {
  context: ParseContext
  source: string
  closed: boolean
  nodes: BlockNode[]
  /** 递归扫描入口，供块级扩展解析内部块。 */
  scan: ScanBlocks
  loose: LooseTracker | null
  /** 已输出节点后是否又遇到空行，用于松列表判定。 */
  sawBlank: boolean
  /** 上个子块是否消费了尾部空行，需在父级判定为空行分隔。 */
  consumedBlank: boolean
  /** 当前源码各逻辑行的绝对列基线，用于制表符按原始列展开。 */
  lineBases: Map<number, number> | null
  /** 由外层容器惰性续行而来的行起点；这些行不能按 Setext 下划线解释。 */
  lazyStarts: Set<number> | null
  /** 是否为根级扫描；根级负责记录顶层块起点与定义归属。 */
  root: boolean
  /** 根级顶层块起点，与 `nodes` 一一对应；嵌套扫描为 null。 */
  starts: number[] | null
}

/** 取某行逻辑 0 列对应的文档绝对列；根级文档为 0。 */
export function baseAt(state: ScanState, lineStart: number): number {
  return state.lineBases?.get(lineStart) ?? 0
}

export function createContext(
  decodeEntity: DecodeEntity | null = null,
  extensions: readonly ParserExtension[] = [],
  inlineUnclosed: InlineUnclosedPolicy = 'literal',
): ParseContext {
  return {
    nextId: 0,
    definitions: new Map(),
    definitionOrder: [],
    definitionOwners: [],
    definitionOwner: 0,
    decodeEntity,
    extensions,
    inlineUnclosed,
  }
}
