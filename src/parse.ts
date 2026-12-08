import type { BlockNode, ParseOptions } from './model'
import { parseBlocks } from './parser'

/**
 * 一次性解析完整 Markdown 文档。
 *
 * 全量模式不维护流式调度状态：所有节点均为 `closed=true`，不产生版本变更，
 * 也不承担活跃尾块重解析与节点对账的开销。
 */
export function parseMarkdown(source: string, options: ParseOptions = {}): readonly BlockNode[] {
  return parseBlocks(source, {
    closed: true,
    decodeEntity: options.decodeEntity,
    extensions: options.extensions,
  }).nodes
}
