import type { ParserExtension } from '../parser/extension'
import type { BlockNode } from './node'
import type { FallbackRenderer, Renderer } from './renderer'

/** 命名实体解码钩子：参数为不含 `&` 与 `;` 的实体名，返回替换文本或用 null 表示未知。 */
export type DecodeEntity = (name: string) => string | null

/**
 * 行内未闭合语法策略。
 *
 * - `literal`：未闭合语法按字面文本输出（默认，与一次性解析一致）。
 * - `optimistic`：流式过程中按缓冲区末尾补全解析，提前产出对应行内节点。
 */
export type InlineUnclosedPolicy = 'literal' | 'optimistic'

/** 引擎创建选项。 */
export interface EngineOptions<T> {
  /** 按节点类型声明的渲染函数；未声明的类型走 fallback 或默认兜底。 */
  renderer?: Partial<Renderer<T>>
  /** 未命中渲染函数时的兜底渲染函数。 */
  fallback?: FallbackRenderer<T>
  /** 是否按节点 `id` / `version` 缓存渲染产物；默认开启。 */
  cache?: boolean
  /** 内置高频命名实体未命中时的外部解码钩子。 */
  decodeEntity?: DecodeEntity
  /** 已启用的可选语法扩展；基础语法默认不包含任何扩展。 */
  extensions?: readonly ParserExtension[]
  /** 行内未闭合语法策略；默认 `literal`，`optimistic` 用于流式防闪烁。 */
  inlineUnclosed?: InlineUnclosedPolicy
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
