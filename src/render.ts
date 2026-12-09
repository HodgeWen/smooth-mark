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
  output: T[]
}

/**
 * 创建共享渲染器。
 *
 * 全量解析与流式引擎共用同一套 `Renderer<T>` 分发、fallback 与按节点缓存；
 * 缓存以节点对象为键，避免两套解析结果复用同一个渲染器时 id 冲突。
 */
export function createMarkdownRenderer<T>(options: RenderOptions<T> = {}): MarkdownRenderer<T> {
  const cacheEnabled = options.cache ?? true
  let cache = new WeakMap<MarkdownNode, CacheEntry<T>>()
  let rootInput: readonly MarkdownNode[] | null = null
  let rootOutput: T[] = []

  const context: RenderContext<T> = { render: renderNodes }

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
    for (const node of list) {
      const items = renderNode(node)
      for (const item of items) result.push(item)
    }
    return result
  }

  function renderNode(node: MarkdownNode): T[] {
    if (cacheEnabled) {
      const hit = cache.get(node)
      if (hit !== undefined && hit.version === node.version) return hit.output
    }
    const output = dispatch(node)
    if (cacheEnabled) cache.set(node, { version: node.version, output })
    return output
  }

  /** 优先使用类型渲染函数，其次 fallback，最后按子树或原始文本兜底。 */
  function dispatch(node: MarkdownNode): T[] {
    const specific = renderSpecific(node)
    if (specific !== undefined) return specific
    if (options.fallback !== undefined) return options.fallback(node, context)
    return renderDefault(node)
  }

  function renderSpecific(node: MarkdownNode): T[] | undefined {
    // `Renderer<T>` 的键与节点 type 字面量一一对应，按键名索引与逐类型分发等价。
    const render = options.renderer?.[node.type]
    if (render === undefined) return undefined
    return (render as RenderFunction<never, T>)(node as never, context)
  }

  /** 缺失渲染函数：容器透传子结果，叶子把原始文本交给 text 渲染函数。 */
  function renderDefault(node: MarkdownNode): T[] {
    if ('children' in node) return renderNodes(node.children)
    const value = leafText(node)
    if (value === null) return []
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

  return { render, renderNode, invalidate }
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
