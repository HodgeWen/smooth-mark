import type {
  BlockNode,
  EngineOptions,
  MarkdownEngine,
  MarkdownNode,
  ParagraphNode,
  RenderContext,
  TextNode,
} from './model'

/**
 * 创建流式 Markdown 引擎。
 *
 * P1 只提供最小段落闭环：整段文本解析为单个段落与文本节点，
 * 增量调度与完整语法解析由后续阶段接入。
 */
export function createMarkdownEngine<T>(options: EngineOptions<T> = {}): MarkdownEngine<T> {
  let source = ''
  let nodes: BlockNode[] = []
  let closed = true
  let nextId = 0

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
      case 'text':
        return (
          options.renderer?.text?.(node, context) ??
          options.fallback?.(node, context) ??
          missingRenderer(node)
        )
    }
  }

  function missingRenderer(node: TextNode): never {
    throw new Error(`No renderer or fallback for leaf node "${node.type}"`)
  }

  function parse(): void {
    nextId = 0
    if (source.length === 0) {
      nodes = []
      return
    }
    const paragraph: ParagraphNode = {
      id: nextId++,
      version: 0,
      closed,
      type: 'paragraph',
      children: [],
    }
    const text: TextNode = {
      id: nextId++,
      version: 0,
      closed,
      type: 'text',
      value: source,
    }
    paragraph.children.push(text)
    nodes = [paragraph]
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
      nextId = 0
    },
    update(fullText) {
      source = fullText
      closed = true
      parse()
    },
    render() {
      return renderNodes(nodes)
    },
    // P1 尚未启用渲染产物缓存，先固定公开契约。
    invalidate() {},
  }
}
