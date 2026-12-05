import { describe, expect, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  type HeadingNode,
  type LinkNode,
  type ListNode,
  type MarkdownNode,
  type ParagraphNode,
} from '../src/index'
import { readStreamStats } from '../src/stream'

describe('update 公共前缀快进', () => {
  it('纯追加复用前缀闭合节点，只重算尾部', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\nfirst paragraph\n\n- a\n')
    const heading = engine.nodes[0] as HeadingNode
    const paragraph = engine.nodes[1] as ParagraphNode
    const list = engine.nodes[2] as ListNode
    const headingVersion = heading.version
    const paragraphVersion = paragraph.version
    const listVersion = list.version

    engine.update('# title\n\nfirst paragraph\n\n- a\n- b\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(engine.nodes[1]).toBe(paragraph)
    expect(engine.nodes[2]).toBe(list)
    expect(heading.version).toBe(headingVersion)
    expect(paragraph.version).toBe(paragraphVersion)
    expect(list.version).toBeGreaterThan(listVersion)
    expect(list.children).toHaveLength(2)
  })

  it('前缀内修改从分叉点重算，分叉点之前节点引用不变', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\none\n\ntwo\n')
    const heading = engine.nodes[0] as HeadingNode
    const first = engine.nodes[1] as ParagraphNode
    const headingVersion = heading.version
    const firstVersion = first.version

    engine.update('# title\n\nONE\n\ntwo\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(engine.nodes[1]).toBe(first)
    expect(heading.version).toBe(headingVersion)
    expect(first.version).toBeGreaterThan(firstVersion)
    expect(paragraphText(first)).toBe('ONE')
    expect(collectText(engine.nodes)).not.toContain('one')
  })

  it('前缀内结构变化不残留旧节点', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\none\n')
    const heading = engine.nodes[0] as HeadingNode
    const paragraph = engine.nodes[1] as ParagraphNode

    engine.update('# title\n\n> one\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(engine.nodes[1]?.type).toBe('blockquote')
    expect(engine.nodes).not.toContain(paragraph)
    expect(collectText(engine.nodes)).toEqual(['title', 'one'])
  })

  it('尾部修改复用前缀引用并更新尾节点', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\nfirst\n\nlast\n')
    const heading = engine.nodes[0] as HeadingNode
    const first = engine.nodes[1] as ParagraphNode
    const last = engine.nodes[2] as ParagraphNode
    const headingVersion = heading.version
    const firstVersion = first.version
    const lastVersion = last.version

    engine.update('# title\n\nfirst\n\nLAST\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(engine.nodes[1]).toBe(first)
    expect(engine.nodes[2]).toBe(last)
    expect(heading.version).toBe(headingVersion)
    expect(first.version).toBe(firstVersion)
    expect(last.version).toBeGreaterThan(lastVersion)
    expect(paragraphText(last)).toBe('LAST')
  })

  it('文本未变时零变更', () => {
    const engine = createMarkdownEngine()
    engine.update('# title\n\nbody\n')
    const nodes = engine.nodes
    const snapshot = nodes.map((node) => ({ node, id: node.id, version: node.version }))
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return
    const reparsed = stats.reparsedNodeCount

    engine.update('# title\n\nbody\n')

    expect(engine.nodes).toBe(nodes)
    for (const item of snapshot) {
      expect(engine.nodes).toContain(item.node)
      expect(item.node.id).toBe(item.id)
      expect(item.node.version).toBe(item.version)
    }
    expect(stats.reparsedNodeCount).toBe(reparsed)
  })

  it('未换行末行的纯追加可重新解释并合并前一段落', () => {
    const engine = createMarkdownEngine()
    engine.update('para\n#')
    const paragraph = engine.nodes[0] as ParagraphNode

    engine.update('para\n#x\n')

    expect(engine.nodes).toHaveLength(1)
    expect(engine.nodes[0]).toBe(paragraph)
    expect(paragraphText(paragraph)).toBe('para\n#x')
  })
})

describe('update 与链接引用定义', () => {
  it('分叉点之前的定义修改后不使用旧定义', () => {
    const engine = createMarkdownEngine()
    engine.update('[a]: /one\n\nfirst [a]\n\nstable\n')
    const stable = engine.nodes[1] as ParagraphNode

    engine.update('[a]: /two\n\nfirst [a]\n\nstable\n')

    expect(linkDestinations(engine.nodes)).toEqual(['/two'])
    expect(engine.nodes[1]).toBe(stable)
    expect(paragraphText(stable)).toBe('stable')
  })

  it('复用前缀时保留分叉点之前的定义供新尾部解析', () => {
    const engine = createMarkdownEngine()
    engine.update('[a]: /one\n\nfirst\n\nold\n')
    const first = engine.nodes[0] as ParagraphNode

    engine.update('[a]: /one\n\nfirst\n\nnew [a]\n')

    expect(engine.nodes[0]).toBe(first)
    expect(linkDestinations(engine.nodes)).toEqual(['/one'])
    expect(paragraphText(engine.nodes[1] as ParagraphNode)).toBe('new a')
  })
})

describe('write 之后 update', () => {
  it('复用 write 阶段已冻结的顶层块', () => {
    const engine = createMarkdownEngine()
    engine.write('# title\n\nfirst\n\n')
    const heading = engine.nodes[0] as HeadingNode

    engine.update('# title\n\nfirst\n\nsecond\n')

    expect(engine.nodes[0]).toBe(heading)
    expect(paragraphText(engine.nodes[2] as ParagraphNode)).toBe('second')
  })
})

function paragraphText(node: ParagraphNode): string {
  return inlineText(node.children)
}

function inlineText(nodes: readonly MarkdownNode[]): string {
  let result = ''
  for (const node of nodes) {
    if (node.type === 'text') result += node.value
    else if (node.type === 'break') result += '\n'
    else if ('children' in node) result += inlineText(node.children)
  }
  return result
}

function collectText(nodes: readonly MarkdownNode[]): string[] {
  const result: string[] = []
  for (const node of nodes) {
    if (node.type === 'text') result.push(node.value)
    if ('children' in node) result.push(...collectText(node.children))
  }
  return result
}

function linkDestinations(nodes: readonly MarkdownNode[]): string[] {
  const result: string[] = []
  for (const node of nodes) {
    if (node.type === 'link') {
      const link = node as LinkNode
      result.push(link.destination)
    }
    if ('children' in node) result.push(...linkDestinations(node.children))
  }
  return result
}
