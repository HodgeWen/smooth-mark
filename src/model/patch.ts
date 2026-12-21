import type { BlockNode } from './node'

/**
 * 流式引擎单次写入产生的结构化增量指令。
 *
 * 指令按发生顺序排列，依次回放可重建最新节点树；顶层数组索引均为全局顶层索引。
 */
export type StreamPatch =
  | { op: 'appendText'; blockId: number; nodeId: number; text: string }
  | {
      op: 'replaceText'
      blockId: number
      nodeId: number
      offset: number
      deleteCount: number
      text: string
    }
  | { op: 'insertBlock'; index: number; node: BlockNode }
  | { op: 'removeBlock'; index: number; blockId: number }
  | { op: 'replaceBlock'; index: number; oldBlockId: number; node: BlockNode }
  | { op: 'updateBlock'; blockId: number; node: BlockNode; dirtyChildIds?: readonly number[] }
  | { op: 'closeBlock'; blockId: number }
