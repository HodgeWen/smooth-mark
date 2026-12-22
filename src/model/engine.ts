import type { BlockNode, MarkdownNode } from './node'
import type { StreamPatch } from './patch'
import type { FallbackRenderer, Renderer } from './renderer'

declare const EXTENSION_BRAND: unique symbol

/**
 * 可选语法扩展句柄，由 `gfm()`、`math()`、`html()`、`container()` 等内置工厂创建。
 */
export interface ParserExtension {
  readonly [EXTENSION_BRAND]: true
}

/** 命名实体解码钩子：参数为不含 `&` 与 `;` 的实体名，返回替换文本或用 null 表示未知。 */
export type DecodeEntity = (name: string) => string | null

/**
 * 行内未闭合语法策略。
 *
 * - `literal`：未闭合语法按字面文本输出（默认，与一次性解析一致）。
 * - `optimistic`：流式过程中按缓冲区末尾补全解析，提前产出对应行内节点。
 */
export type InlineUnclosedPolicy = 'literal' | 'optimistic'

/** 解析选项；全量与流式共用。 */
export interface ParseOptions {
  /** 内置高频命名实体未命中时的外部解码钩子。 */
  decodeEntity?: DecodeEntity
  /** 已启用的可选语法扩展；基础语法默认不包含任何扩展。 */
  extensions?: readonly ParserExtension[]
}

/** 渲染选项；用于 `createMarkdownRenderer`。 */
export interface RenderOptions<T> {
  /** 按节点类型声明的渲染函数；未声明的类型走 fallback 或默认兜底。 */
  renderer?: Partial<Renderer<T>>
  /** 未命中渲染函数时的兜底渲染函数。 */
  fallback?: FallbackRenderer<T>
  /**
   * 缺失渲染函数的容器透传时，把子节点单值结果合并为单个 T。
   * 未提供时字符串子结果自动拼接，单子节点直接透传，其余情况报错。
   */
  combine?: (items: readonly T[]) => T
  /** 是否按节点对象与版本缓存渲染产物；默认开启。 */
  cache?: boolean
}

/** 流式引擎创建选项。 */
export interface EngineOptions extends ParseOptions {
  /** 行内未闭合语法策略；默认 `literal`，`optimistic` 用于流式防闪烁。 */
  inlineUnclosed?: InlineUnclosedPolicy
  /** 是否记录结构化增量指令；默认开启，关闭时 `patches` 为空且不分配指令对象。 */
  trackPatches?: boolean
}

/** 共享渲染器：同一套节点树到 `T` 的分发、兜底与按节点版本缓存。 */
export interface MarkdownRenderer<T> {
  /** 渲染节点列表，每个输入节点对应一个单值结果；未变节点直接命中按节点与版本缓存。 */
  render(nodes: readonly MarkdownNode[]): T[]
  /** 渲染单个节点，返回单值结果；按节点对象与版本缓存。 */
  renderNode(node: MarkdownNode): T
  /** 渲染并直接拼接为字符串；`T` 为 string 时零中间数组直连。 */
  renderToString(nodes: readonly MarkdownNode[]): string
  /** 清空渲染产物缓存。 */
  invalidate(): void
}

/** 流式 Markdown 引擎的公开契约。 */
export interface MarkdownEngine {
  /** 当前解析出的块级节点树。 */
  readonly nodes: readonly BlockNode[]
  /** 本次 `write` / `end` 产生的结构化增量指令；`trackPatches=false` 时恒为空。 */
  readonly patches: readonly StreamPatch[]
  /** 单调递增的流修订号：节点内容/版本变化、顶层块增删替换或 `reset()` 时递增。 */
  readonly revision: number
  /** 增量追加文本分片。 */
  write(chunk: string): void
  /** 结束当前流并闭合所有活跃节点。 */
  end(): void
  /** 清空全部输入与解析状态。 */
  reset(): void
}
