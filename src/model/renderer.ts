import type { MarkdownNode, MarkdownNodeType } from './node'

/** 渲染上下文，供渲染函数继续分发子节点。 */
export interface RenderContext<T> {
  render(nodes: readonly MarkdownNode[]): T[]
}

/** 单个节点类型的渲染函数，返回该节点对应的视图产物列表。 */
export type RenderFunction<N extends MarkdownNode, T> = (node: N, context: RenderContext<T>) => T[]

/** 按节点类型声明的渲染函数表。 */
export type Renderer<T> = {
  [K in MarkdownNodeType]: RenderFunction<Extract<MarkdownNode, { type: K }>, T>
}

/** 未命中渲染函数时的兜底渲染函数。 */
export type FallbackRenderer<T> = (node: MarkdownNode, context: RenderContext<T>) => T[]
