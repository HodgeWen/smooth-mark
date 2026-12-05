import { createStream, bindStreamStats } from './stream'
import type { EngineOptions, MarkdownEngine, MarkdownNode, RenderContext } from './model'

/**
 * 创建流式 Markdown 引擎。
 *
 * 流式调度由 `src/stream/` 承担：`write` 只重算活跃尾块，闭合块保持原引用；
 * 本层负责节点树到 `Renderer<T>` 的分发与兜底。
 */
export function createMarkdownEngine<T>(options: EngineOptions<T> = {}): MarkdownEngine<T> {
  const stream = createStream({ decodeEntity: options.decodeEntity })

  const context: RenderContext<T> = { render: renderNodes }

  function renderNodes(list: readonly MarkdownNode[]): T[] {
    const result: T[] = []
    for (const node of list) {
      for (const item of renderNode(node)) {
        result.push(item)
      }
    }
    return result
  }

  function renderNode(node: MarkdownNode): T[] {
    switch (node.type) {
      case 'paragraph':
        return (
          options.renderer?.paragraph?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'emphasis':
        return (
          options.renderer?.emphasis?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'strong':
        return (
          options.renderer?.strong?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'link':
        return (
          options.renderer?.link?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'image':
        return (
          options.renderer?.image?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'autolink':
        return (
          options.renderer?.autolink?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
      case 'heading':
        return (
          options.renderer?.heading?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'blockquote':
        return (
          options.renderer?.blockquote?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'list':
        return (
          options.renderer?.list?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'listItem':
        return (
          options.renderer?.listItem?.(node, context) ??
          options.fallback?.(node, context) ??
          renderNodes(node.children)
        )
      case 'codeBlock':
        return (
          options.renderer?.codeBlock?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
      case 'codeSpan':
        return (
          options.renderer?.codeSpan?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
      case 'break':
        return (
          options.renderer?.break?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
      case 'thematicBreak':
        return (
          options.renderer?.thematicBreak?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
      case 'text':
        return (
          options.renderer?.text?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
    }
  }

  function missingRenderer(node: MarkdownNode): never {
    throw new Error(`No renderer or fallback for leaf node "${node.type}"`)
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
    },
    update(fullText) {
      stream.update(fullText)
    },
    render() {
      return renderNodes(stream.nodes)
    },
    // 渲染产物缓存由 P7 接入，先固定公开契约。
    invalidate() {},
  }
  bindStreamStats(engine, stream.stats)
  return engine
}
