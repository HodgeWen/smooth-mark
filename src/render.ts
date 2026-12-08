import type {
  MarkdownNode,
  MarkdownRenderer,
  RenderContext,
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
    switch (node.type) {
      case 'paragraph':
        return options.renderer?.paragraph?.(node, context)
      case 'emphasis':
        return options.renderer?.emphasis?.(node, context)
      case 'strong':
        return options.renderer?.strong?.(node, context)
      case 'strikethrough':
        return options.renderer?.strikethrough?.(node, context)
      case 'link':
        return options.renderer?.link?.(node, context)
      case 'image':
        return options.renderer?.image?.(node, context)
      case 'autolink':
        return options.renderer?.autolink?.(node, context)
      case 'heading':
        return options.renderer?.heading?.(node, context)
      case 'blockquote':
        return options.renderer?.blockquote?.(node, context)
      case 'container':
        return options.renderer?.container?.(node, context)
      case 'list':
        return options.renderer?.list?.(node, context)
      case 'listItem':
        return options.renderer?.listItem?.(node, context)
      case 'codeBlock':
        return options.renderer?.codeBlock?.(node, context)
      case 'codeSpan':
        return options.renderer?.codeSpan?.(node, context)
      case 'htmlBlock':
        return options.renderer?.htmlBlock?.(node, context)
      case 'htmlInline':
        return options.renderer?.htmlInline?.(node, context)
      case 'mathBlock':
        return options.renderer?.mathBlock?.(node, context)
      case 'mathInline':
        return options.renderer?.mathInline?.(node, context)
      case 'break':
        return options.renderer?.break?.(node, context)
      case 'thematicBreak':
        return options.renderer?.thematicBreak?.(node, context)
      case 'table':
        return options.renderer?.table?.(node, context)
      case 'tableRow':
        return options.renderer?.tableRow?.(node, context)
      case 'tableCell':
        return options.renderer?.tableCell?.(node, context)
      case 'text':
        return options.renderer?.text?.(node, context)
    }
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
