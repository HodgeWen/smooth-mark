import { parseBlocks } from './parser'
import type { BlockNode, EngineOptions, MarkdownEngine, MarkdownNode, RenderContext } from './model'

/**
 * 创建流式 Markdown 引擎。
 *
 * 当前接入一次性块级与容器解析；增量调度、行内解析与渲染缓存由后续阶段接入。
 */
export function createMarkdownEngine<T>(options: EngineOptions<T> = {}): MarkdownEngine<T> {
  let source = ''
  let nodes: BlockNode[] = []
  let closed = true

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

  function parse(): void {
    nodes = parseBlocks(source, { closed, decodeEntity: options.decodeEntity }).nodes
  }

  return {
    get nodes() {
      return nodes
    },
    write(chunk) {
      source += chunk
      closed = false
      parse()
    },
    end() {
      closed = true
      parse()
    },
    reset() {
      source = ''
      nodes = []
      closed = true
    },
    update(fullText) {
      source = fullText
      closed = true
      parse()
    },
    render() {
      return renderNodes(nodes)
    },
    // 渲染产物缓存由 P7 接入，先固定公开契约。
    invalidate() {},
  }
}
