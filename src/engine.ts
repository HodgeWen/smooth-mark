import { createMarkdownRenderer } from './render'
import { bindStreamStats, createStream } from './stream'
import type { EngineOptions, MarkdownEngine, MarkdownNode } from './model'

/**
 * 创建流式 Markdown 引擎。
 *
 * 流式调度由 `src/stream/` 承担：`write` 只重算活跃尾块，闭合块保持原引用；
 * 渲染由共享 `createMarkdownRenderer` 承担，便于全量与流式使用同一套渲染函数。
 */
export function createMarkdownEngine<T>(options: EngineOptions<T> = {}): MarkdownEngine<T> {
  const stream = createStream({
    decodeEntity: options.decodeEntity,
    extensions: options.extensions,
    inlineUnclosed: options.inlineUnclosed,
  })
  const renderer = createMarkdownRenderer<T>({
    renderer: options.renderer,
    fallback: options.fallback,
    cache: options.cache,
  })
  /** 已缓存输出对应的流修订号；-1 表示需要重算。 */
  let renderedRevision = -1
  let renderedOutput: T[] = []

  const engine: MarkdownEngine<T> = {
    get nodes() {
      return stream.nodes
    },
    get changes() {
      return stream.changes
    },
    write(chunk) {
      stream.write(chunk)
    },
    end() {
      stream.end()
    },
    reset() {
      stream.reset()
      renderer.invalidate()
    },
    render() {
      // 顶层数组原地更新，不能按数组身份缓存；改按流修订号汇总顶层节点。
      if (stream.revision === renderedRevision) return renderedOutput
      const output: T[] = []
      for (const node of stream.nodes) {
        for (const item of renderer.renderNode(node)) output.push(item)
      }
      renderedRevision = stream.revision
      renderedOutput = output
      return output
    },
    renderNode(node: MarkdownNode) {
      return renderer.renderNode(node)
    },
    invalidate() {
      renderer.invalidate()
      renderedRevision = -1
    },
  }
  bindStreamStats(engine, stream.stats)
  return engine
}
