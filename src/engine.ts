import { createStream, bindStreamStats } from './stream'
import type { EngineOptions, MarkdownEngine, MarkdownNode, RenderContext, TextNode } from './model'

interface NodeCacheEntry<T> {
  version: number
  output: T[]
}

/**
 * 创建流式 Markdown 引擎。
 *
 * 流式调度由 `src/stream/` 承担：`write` 只重算活跃尾块，闭合块保持原引用；
 * 本层负责节点树到 `Renderer<T>` 的分发、缺失渲染器兜底与 `T` 产物缓存。
 */
export function createMarkdownEngine<T>(options: EngineOptions<T> = {}): MarkdownEngine<T> {
  const stream = createStream({
    decodeEntity: options.decodeEntity,
    extensions: options.extensions,
    inlineUnclosed: options.inlineUnclosed,
  })
  const cacheEnabled = options.cache ?? true
  const nodeCache = new Map<number, NodeCacheEntry<T>>()
  let rootInput: readonly MarkdownNode[] | null = null
  let rootOutput: T[] = []

  const context: RenderContext<T> = { render: renderNodes }

  function resetCache(): void {
    nodeCache.clear()
    rootInput = null
    rootOutput = []
  }

  function renderNodes(list: readonly MarkdownNode[]): T[] {
    const result: T[] = []
    for (const node of list) {
      const items = renderNode(node)
      for (const item of items) {
        result.push(item)
      }
    }
    return result
  }

  function renderNode(node: MarkdownNode): T[] {
    if (cacheEnabled) {
      const hit = nodeCache.get(node.id)
      if (hit !== undefined && hit.version === node.version) return hit.output
    }
    const output = dispatch(node)
    if (cacheEnabled) nodeCache.set(node.id, { version: node.version, output })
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

  function renderRoot(): T[] {
    if (!cacheEnabled) return renderNodes(stream.nodes)
    if (rootInput === stream.nodes) return rootOutput
    rootOutput = renderNodes(stream.nodes)
    rootInput = stream.nodes
    return rootOutput
  }

  const engine: MarkdownEngine<T> = {
    get nodes() {
      return stream.nodes
    },
    write(chunk) {
      stream.write(chunk)
    },
    end() {
      stream.end()
    },
    reset() {
      stream.reset()
      resetCache()
    },
    update(fullText) {
      stream.update(fullText)
    },
    render() {
      return renderRoot()
    },
    invalidate() {
      resetCache()
    },
  }
  bindStreamStats(engine, stream.stats)
  return engine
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
