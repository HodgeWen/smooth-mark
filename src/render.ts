import type {
  MarkdownNode,
  MarkdownRenderer,
  RenderContext,
  RenderFunction,
  RenderOptions,
  TextNode,
} from './model'

interface CacheEntry<T> {
  version: number
  output: T
}

/**
 * 创建共享渲染器。
 *
 * 全量解析与流式引擎共用同一套 `Renderer<T>` 单值分发、fallback 与按节点缓存；
 * 缓存以节点对象为键，避免两套解析结果复用同一个渲染器时 id 冲突。
 */
export function createMarkdownRenderer<T>(options: RenderOptions<T> = {}): MarkdownRenderer<T> {
  const cacheEnabled = options.cache ?? true
  let cache = new WeakMap<MarkdownNode, CacheEntry<T>>()
  let rootInput: readonly MarkdownNode[] | null = null
  let rootOutput: T[] = []

  const context: RenderContext<T> = { render: renderNodes, renderText }

  function invalidate(): void {
    cache = new WeakMap()
    rootInput = null
    rootOutput = []
  }

  function render(nodes: readonly MarkdownNode[]): T[] {
    if (!cacheEnabled) return renderNodes(nodes)
    if (rootInput === nodes) return rootOutput
    rootOutput = renderNodes(nodes)
    rootInput = nodes
    return rootOutput
  }

  function renderNodes(list: readonly MarkdownNode[]): T[] {
    const result: T[] = []
    for (let index = 0; index < list.length; index++) {
      result.push(renderNode(list[index]!))
    }
    return result
  }

  function renderNode(node: MarkdownNode): T {
    if (cacheEnabled) {
      const hit = cache.get(node)
      if (hit !== undefined && hit.version === node.version) return hit.output
    }
    const output = dispatch(node)
    if (cacheEnabled) cache.set(node, { version: node.version, output })
    return output
  }

  /** 遍历子节点单值结果直接累加字符串，不分配中间数组。 */
  function renderText(list: readonly MarkdownNode[]): string {
    let text = ''
    for (let index = 0; index < list.length; index++) {
      const value = renderNode(list[index]!)
      if (value === null || value === undefined) continue
      text += typeof value === 'string' ? value : String(value)
    }
    return text
  }

  /** 优先使用类型渲染函数，其次 fallback，最后按子树或原始文本兜底。 */
  function dispatch(node: MarkdownNode): T {
    // `Renderer<T>` 的键与节点 type 字面量一一对应，按键名索引与逐类型分发等价。
    const rendered = options.renderer?.[node.type]
    if (rendered !== undefined) {
      return (rendered as RenderFunction<never, T>)(node as never, context)
    }
    if (options.fallback !== undefined) return options.fallback(node, context)
    return renderDefault(node)
  }

  /** 缺失渲染函数：容器合并子结果，叶子把原始文本交给 text 渲染函数。 */
  function renderDefault(node: MarkdownNode): T {
    if ('children' in node) {
      return renderDefaultContainer(node as MarkdownNode & { children: readonly MarkdownNode[] })
    }
    const value = leafText(node)
    if (value === null) return undefined as T
    const text = options.renderer?.text
    if (text === undefined) {
      throw new Error(
        `No renderer or fallback for "${node.type}" and no text renderer for its text`,
      )
    }
    const view: TextNode = {
      id: node.id,
      version: node.version,
      closed: node.closed,
      type: 'text',
      value,
    }
    return text(view, context)
  }

  function renderDefaultContainer(node: MarkdownNode & { children: readonly MarkdownNode[] }): T {
    const children = node.children
    const combine = options.combine
    if (combine !== undefined) {
      const items: T[] = []
      for (let index = 0; index < children.length; index++) {
        const value = renderNode(children[index]!)
        if (value !== null && value !== undefined) items.push(value)
      }
      return combine(items)
    }
    let text = ''
    let allStrings = true
    let count = 0
    let single: T | undefined
    for (let index = 0; index < children.length; index++) {
      const value = renderNode(children[index]!)
      if (value === null || value === undefined) continue
      count++
      if (count === 1) single = value
      if (typeof value === 'string') {
        if (allStrings) text += value
      } else {
        allStrings = false
      }
    }
    if (count === 0) return '' as T
    if (allStrings) return text as T
    if (count === 1) return single as T
    throw new Error(
      `No renderer or fallback for "${node.type}" and its non-string children require "combine"`,
    )
  }

  return { render, renderNode, renderToString: renderText, invalidate }
}

/** 叶子节点可交给 text 渲染函数的原始文本。 */
function leafText(node: MarkdownNode): string | null {
  switch (node.type) {
    case 'text':
    case 'codeSpan':
    case 'codeBlock':
    case 'autolink':
    case 'htmlBlock':
    case 'htmlInline':
    case 'mathBlock':
    case 'mathInline':
      return node.value
    case 'break':
      return '\n'
    default:
      return null
  }
}
