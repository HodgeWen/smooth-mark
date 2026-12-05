import type { BlockNode } from './node'
import type { FallbackRenderer, Renderer } from './renderer'

/** 引擎创建选项。 */
export interface EngineOptions<T> {
  /** 按节点类型声明的渲染函数；未声明的类型走 fallback 或默认透传。 */
  renderer?: Partial<Renderer<T>>
  /** 未命中渲染函数时的兜底渲染函数。 */
  fallback?: FallbackRenderer<T>
}

/** 流式 Markdown 引擎的公开契约。 */
export interface MarkdownEngine<T> {
  /** 当前解析出的块级节点树。 */
  readonly nodes: readonly BlockNode[]
  /** 增量追加文本分片。 */
  write(chunk: string): void
  /** 结束当前流并闭合节点。 */
  end(): void
  /** 清空全部输入与解析状态。 */
  reset(): void
  /** 以累积全文更新解析状态。 */
  update(fullText: string): void
  /** 按渲染函数表渲染当前节点树。 */
  render(): T[]
  /** 清除渲染产物缓存。 */
  invalidate(): void
}
