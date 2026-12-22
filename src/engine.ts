import { createStream } from './stream'
import type { EngineOptions, MarkdownEngine } from './model'

/**
 * 创建流式 Markdown 引擎。
 *
 * 专注增量流式解析：`write` 只重算活跃尾块，闭合块保持原引用，同步产出结构化 `patches`
 * 与单调递增的 `revision`；渲染统一由 `createMarkdownRenderer` 或外部框架适配器承接。
 */
export function createMarkdownEngine(options: EngineOptions = {}): MarkdownEngine {
  return createStream({
    decodeEntity: options.decodeEntity,
    extensions: options.extensions,
    inlineUnclosed: options.inlineUnclosed,
    trackPatches: options.trackPatches,
  })
}
