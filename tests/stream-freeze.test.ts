import { describe, expect, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  type BlockquoteNode,
  type CodeBlockNode,
  type HeadingNode,
  type ListNode,
  type MarkdownNode,
  type ParagraphNode,
} from '../src/index'
import { readStreamStats } from '../src/stream'

describe('闭合节点冻结', () => {
  it('顶层块闭合后继续 write 保持引用、id 与 version', () => {
    const engine = createMarkdownEngine()
    engine.write('# title\n\n')
    const heading = engine.nodes[0] as HeadingNode
    const headingChildren = heading.children
    const id = heading.id
    const version = heading.version

    engine.write('paragraph')
    engine.write(' continued\n')
    engine.write('\nsecond\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(heading.children).toBe(headingChildren)
    expect(heading.id).toBe(id)
    expect(heading.version).toBe(version)
    expect(heading.closed).toBe(true)
  })

  it('列表内已闭合项保持引用、id 与 version', () => {
    const engine = createMarkdownEngine()
    engine.write('- first\n- second\n')
    const list = engine.nodes[0] as ListNode
    const first = list.children[0]
    const firstParagraph = first.children[0] as ParagraphNode
    const firstChildren = first.children
    const ids = [first.id, firstParagraph.id]
    const versions = [first.version, firstParagraph.version]

    for (let index = 3; index <= 40; index++) engine.write(`- item ${index}\n`)

    expect(engine.nodes[0]).toBe(list)
    expect(list.children[0]).toBe(first)
    expect(first.children).toBe(firstChildren)
    expect(first.children[0]).toBe(firstParagraph)
    expect([first.id, firstParagraph.id]).toEqual(ids)
    expect([first.version, firstParagraph.version]).toEqual(versions)
    expect(first.closed).toBe(true)
    expect(firstParagraph.closed).toBe(true)
  })

  it('引用内已闭合代码块保持引用、id 与 version', () => {
    const engine = createMarkdownEngine()
    engine.write('> ```ts\n> code\n> ```\n')
    const quote = engine.nodes[0] as BlockquoteNode
    const code = quote.children[0] as CodeBlockNode
    const id = code.id
    const version = code.version

    engine.write('> tail\n')
    for (let index = 0; index < 10; index++) engine.write(' more\n')

    expect(engine.nodes[0]).toBe(quote)
    expect(quote.children[0]).toBe(code)
    expect(code.id).toBe(id)
    expect(code.version).toBe(version)
    expect(code.closed).toBe(true)
  })

  it('end 后继续 write 保持已闭合节点不变', () => {
    const engine = createMarkdownEngine()
    engine.write('hello')
    engine.end()
    const paragraph = engine.nodes[0] as ParagraphNode
    const id = paragraph.id
    const version = paragraph.version

    engine.write('\nworld\n')

    expect(engine.nodes[0]).toBe(paragraph)
    expect(paragraph.id).toBe(id)
    expect(paragraph.version).toBe(version)
    expect(engine.nodes[1]).toMatchObject({
      type: 'paragraph',
      closed: false,
      children: [{ type: 'text', value: 'world' }],
    })
  })

  it('未完成块起始行不会提前闭合或重新打开前一段落', () => {
    const engine = createMarkdownEngine()
    engine.write('para\n#')
    const paragraph = engine.nodes[0] as ParagraphNode
    expect(paragraph.closed).toBe(false)

    engine.write('x\n')

    expect(engine.nodes[0]).toBe(paragraph)
    expect(paragraph.closed).toBe(false)
    expect(paragraph.children[0]).toMatchObject({ type: 'text', value: 'para\n#x' })
  })

  it('分片过程中一旦节点闭合就保持不变', () => {
    const source = 'par\n  - nested\n#h\n- \n'
    const engine = createMarkdownEngine()
    const closed = new Map<MarkdownNode, { id: number; version: number }>()

    for (let index = 0; index < source.length; index += 16) {
      engine.write(source.slice(index, index + 16))
      collectClosed(engine.nodes, closed)
      for (const [node, snapshot] of closed) {
        expect(node.closed).toBe(true)
        expect(node.id).toBe(snapshot.id)
        expect(node.version).toBe(snapshot.version)
      }
    }
    engine.end()
    for (const [node, snapshot] of closed) {
      expect(node.closed).toBe(true)
      expect(node.id).toBe(snapshot.id)
      expect(node.version).toBe(snapshot.version)
    }
  })
})

describe('流式块实时输出与闭合翻转', () => {
  it('围栏代码块闭合后同一节点翻转且不重复插入', () => {
    const engine = createMarkdownEngine()
    engine.write('```ts\ncode\n')
    const block = engine.nodes[0] as CodeBlockNode
    expect(block.closed).toBe(false)

    engine.write('```\n')

    expect(engine.nodes).toHaveLength(1)
    expect(engine.nodes[0]).toBe(block)
    expect(block.closed).toBe(true)
    expect(block.value).toBe('code\n')
  })

  it('段落被空行闭合后同一节点翻转', () => {
    const engine = createMarkdownEngine()
    engine.write('hello')
    const paragraph = engine.nodes[0] as ParagraphNode
    const version = paragraph.version
    expect(paragraph.closed).toBe(false)

    engine.write('\n\nnext\n')

    expect(engine.nodes[0]).toBe(paragraph)
    expect(paragraph.closed).toBe(true)
    expect(paragraph.version).toBeGreaterThan(version)
    expect(engine.nodes).toHaveLength(2)
    expect(engine.nodes[1]).toMatchObject({
      type: 'paragraph',
      closed: false,
      children: [{ type: 'text', value: 'next' }],
    })
  })

  it('列表与引用闭合后同一节点翻转', () => {
    const engine = createMarkdownEngine()
    engine.write('- a\n- b\n')
    const list = engine.nodes[0] as ListNode
    const item = list.children[1]
    expect(list.closed).toBe(false)

    engine.write('# heading\n')
    expect(engine.nodes[0]).toBe(list)
    expect(list.closed).toBe(true)
    expect(item.closed).toBe(true)
    expect(engine.nodes).toHaveLength(2)

    engine.reset()
    engine.write('> quote\n')
    const quote = engine.nodes[0] as BlockquoteNode
    expect(quote.closed).toBe(false)

    engine.write('\n')
    expect(engine.nodes[0]).toBe(quote)
    expect(quote.closed).toBe(true)
  })

  it('空列表项后的空行不会过早闭合列表', () => {
    const engine = createMarkdownEngine()
    engine.write('-\n\n')
    const list = engine.nodes[0] as ListNode
    expect(list.closed).toBe(false)
    expect(list.children).toHaveLength(1)

    engine.write('  - b\n')

    expect(engine.nodes[0]).toBe(list)
    expect(list.closed).toBe(false)
    expect(list.tight).toBe(false)
    expect(list.children).toHaveLength(2)

    engine.end()
    expect(list.closed).toBe(true)
  })
})

describe('活跃右脊柱重解析计数', () => {
  it('长列表追加不随已闭合项增长', () => {
    const engine = createMarkdownEngine()
    for (let index = 1; index <= 30; index++) engine.write(`- item ${index}\n`)
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    const early = measureAppend(engine, stats, '- item 31\n')

    for (let index = 32; index <= 60; index++) engine.write(`- item ${index}\n`)
    const late = measureAppend(engine, stats, '- item 61\n')

    expect(late).toBe(early)
    expect(late).toBeLessThanOrEqual(8)
  })

  it('长引用追加只重算活跃段落', () => {
    const engine = createMarkdownEngine()
    engine.write('> ```ts\n> code\n> ```\n')
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    const early = measureAppend(engine, stats, '> tail\n')
    for (let index = 0; index < 20; index++) engine.write(' more\n')
    const late = measureAppend(engine, stats, ' again\n')

    expect(late).toBe(early)
    expect(late).toBeLessThanOrEqual(4)
  })
})

describe('reset', () => {
  it('清空全部状态，与新引擎解析同一文本完全一致', () => {
    const engine = createMarkdownEngine()
    engine.write('# old\n\n- a\n- b\n')
    engine.end()
    engine.reset()

    expect(engine.nodes).toEqual([])

    engine.write('hello')
    const fresh = createMarkdownEngine()
    fresh.write('hello')

    expect(engine.nodes).toEqual(fresh.nodes)
    expect(engine.nodes[0]?.id).toBe(fresh.nodes[0]?.id)
  })

  it('reset 后统计归零', () => {
    const engine = createMarkdownEngine()
    engine.write('- a\n- b\n')
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return
    expect(stats.reparsedNodeCount).toBeGreaterThan(0)

    engine.reset()

    expect(stats.reparsedNodeCount).toBe(0)
    expect(stats.createdNodeCount).toBe(0)
  })
})

describe('update 复用闭合前缀', () => {
  it('纯追加更新复用前缀节点并扩展尾块', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\n- a\n')
    const heading = engine.nodes[0] as HeadingNode
    const list = engine.nodes[1] as ListNode
    const headingVersion = heading.version
    const listVersion = list.version

    engine.update('# title\n\n- a\n- b\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(engine.nodes[1]).toBe(list)
    expect(heading.version).toBe(headingVersion)
    expect(list.version).toBeGreaterThan(listVersion)
    expect(list.children).toHaveLength(2)
  })

  it('文本未变的 update 不改变引用、id 与 version', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\ntext\n')
    const snapshot = engine.nodes.map((node) => ({
      node,
      id: node.id,
      version: node.version,
    }))

    engine.update('# title\n\ntext\n')

    for (const item of snapshot) {
      expect(engine.nodes.find((node) => node === item.node)).toBe(item.node)
      expect(item.node.id).toBe(item.id)
      expect(item.node.version).toBe(item.version)
    }
  })

  it('纯追加更新可把未换行末行重新解释并合并回前一段落', () => {
    const engine = createMarkdownEngine()
    engine.update('para\n#')
    const paragraph = engine.nodes[0] as ParagraphNode

    engine.update('para\n#x\n')

    expect(engine.nodes).toHaveLength(1)
    expect(engine.nodes[0]).toBe(paragraph)
    expect(paragraph.children[0]).toMatchObject({ type: 'text', value: 'para\n#x' })
  })
})

function measureAppend(
  engine: ReturnType<typeof createMarkdownEngine>,
  stats: { reparsedNodeCount: number },
  chunk: string,
): number {
  const before = stats.reparsedNodeCount
  engine.write(chunk)
  return stats.reparsedNodeCount - before
}

function collectClosed(
  nodes: readonly MarkdownNode[],
  closed: Map<MarkdownNode, { id: number; version: number }>,
): void {
  for (const node of nodes) {
    if (node.closed && !closed.has(node)) closed.set(node, { id: node.id, version: node.version })
    const children = (node as MarkdownNode & { children?: MarkdownNode[] }).children
    if (children) collectClosed(children, closed)
  }
}
