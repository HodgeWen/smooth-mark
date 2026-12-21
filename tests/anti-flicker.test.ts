import { describe, expect, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  parseMarkdown,
  type BlockNode,
  type MarkdownNode,
  type MarkdownNodeType,
  type ParagraphNode,
} from '../src/index'
import { gfm } from '../src/gfm'
import { math } from '../src/math'
import { parseBlocks } from '../src/parser'

const extensions = [gfm(), math()]

interface InlineCase {
  text: string
  /** 达到该前缀后，构造节点应当已经出现并保持同一结构。 */
  trigger: string
  type: MarkdownNodeType
  /** 构造节点不含标记的可见文本。 */
  content: string
}

const cases: InlineCase[] = [
  { text: 'a **bold** z', trigger: 'a **b', type: 'strong', content: 'bold' },
  { text: 'a ***bold*** z', trigger: 'a ***b', type: 'emphasis', content: 'bold' },
  { text: 'a *em* z', trigger: 'a *e', type: 'emphasis', content: 'em' },
  { text: 'a _em_ z', trigger: 'a _e', type: 'emphasis', content: 'em' },
  { text: 'a `code` z', trigger: 'a `c', type: 'codeSpan', content: 'code' },
  { text: 'a ``co`de`` z', trigger: 'a ``c', type: 'codeSpan', content: 'co`de' },
  { text: 'a [label](https://e.com) z', trigger: 'a [label](', type: 'link', content: 'label' },
  { text: 'a ![alt](/i.png) z', trigger: 'a ![alt](', type: 'image', content: 'alt' },
  { text: 'a ~~gone~~ z', trigger: 'a ~~g', type: 'strikethrough', content: 'gone' },
  { text: 'a $x$ z', trigger: 'a $x', type: 'mathInline', content: 'x' },
  { text: 'a $$x$$ z', trigger: 'a $$x', type: 'mathInline', content: 'x' },
  { text: 'a \\(x + y\\) z', trigger: 'a \\(x', type: 'mathInline', content: 'x + y' },
]

describe('行内未闭合字面量模式', () => {
  it('默认与显式 literal 均为字面文本，不产生行内节点', () => {
    for (const item of cases) {
      const byDefault = createMarkdownEngine({ extensions })
      byDefault.write(item.trigger)
      expect(firstConstruct(byDefault.nodes)).toBeUndefined()

      const literal = createMarkdownEngine({ extensions, inlineUnclosed: 'literal' })
      literal.write(item.trigger)
      expect(firstConstruct(literal.nodes)).toBeUndefined()
    }
  })

  it('关闭策略后未闭合语法在 end 后仍按字面文本输出', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('a **bold `code [label](url ~~gone $x')
    engine.end()
    expect(paragraphChildren(engine.nodes)).toMatchObject([
      { type: 'text', value: 'a **bold `code [label](url ~~gone $x', closed: true },
    ])
    expect(firstConstruct(engine.nodes)).toBeUndefined()
  })

  it('全量解析与显式 literal 的完整解析结果一致', () => {
    const source = 'a **bold** `code` ~~gone~~ $x$ z'
    const byDefault = parseMarkdown(source, { extensions })
    const literal = createMarkdownEngine({ extensions, inlineUnclosed: 'literal' })
    literal.write(source)
    literal.end()
    expect(normalize(literal.nodes)).toEqual(normalize(byDefault))
  })
})

describe('行内未闭合乐观补全', () => {
  it('未闭合构造按缓冲区末尾补全，闭合后类型与内容不反转', () => {
    for (const item of cases) {
      const reference = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      reference.write(item.text)
      reference.end()
      const expected = firstConstruct(reference.nodes)
      expect(expected?.type).toBe(item.type)
      expect(contentText(expected!)).toBe(item.content)
      const expectedShape = shape(expected!)

      const triggerIndex = item.text.indexOf(item.trigger) + item.trigger.length
      let previousContent = ''
      for (let end = 1; end <= item.text.length; end++) {
        const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
        engine.write(item.text.slice(0, end))
        if (end < triggerIndex) continue
        const construct = firstConstruct(engine.nodes)
        expect(construct?.type).toBe(item.type)
        expect(shape(construct!)).toEqual(expectedShape)
        const content = contentText(construct!)
        // 已输出的可见内容不丢失，且始终是最终内容的子串。
        expect(content.startsWith(previousContent)).toBe(true)
        expect(item.content.startsWith(content)).toBe(true)
        previousContent = content
      }
      expect(previousContent).toBe(item.content)
    }
  })

  it('嵌套未闭合强调按由内向外补全，内层节点不被外层吞并', () => {
    const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
    engine.write('a **bold *em')
    expect(firstConstruct(engine.nodes)).toMatchObject({
      type: 'strong',
      closed: false,
      children: [
        { type: 'text', value: 'bold ' },
        { type: 'emphasis', closed: false, children: [{ type: 'text', value: 'em' }] },
      ],
    })

    engine.write('* ok**')
    expect(firstConstruct(engine.nodes)).toMatchObject({
      type: 'strong',
      closed: false,
      children: [
        { type: 'text', value: 'bold ' },
        { type: 'emphasis', children: [{ type: 'text', value: 'em' }] },
        { type: 'text', value: ' ok' },
      ],
    })
  })

  it('补充的目标与数学内容随分片增长且结束时不回退为字面量', () => {
    const link = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
    link.write('a [label](https://e')
    expect(firstConstruct(link.nodes)).toMatchObject({
      type: 'link',
      destination: 'https://e',
      title: null,
      closed: false,
    })
    link.write('.com "title"')
    const completed = firstConstruct(link.nodes)
    expect(completed).toMatchObject({ type: 'link', destination: 'https://e.com' })
    link.end()
    expect(firstConstruct(link.nodes)).toMatchObject({ type: 'link', closed: true })

    const mathEngine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
    mathEngine.write('a $x')
    expect(firstConstruct(mathEngine.nodes)).toMatchObject({
      type: 'mathInline',
      value: 'x',
      closed: false,
    })
    mathEngine.end()
    expect(firstConstruct(mathEngine.nodes)).toMatchObject({
      type: 'mathInline',
      value: 'x',
      closed: true,
    })
  })

  it('乐观补全不改变已闭合块的引用、id 与 version', () => {
    const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
    engine.write('a **x**\n\n')
    const closedParagraph = engine.nodes[0]
    const closedStrong = firstConstruct(engine.nodes)!
    const { id, version } = closedStrong
    expect(closedStrong.closed).toBe(true)

    engine.write('b `y')
    expect(engine.nodes[0]).toBe(closedParagraph)
    expect(firstConstruct(engine.nodes)).toBe(closedStrong)
    expect(closedStrong.id).toBe(id)
    expect(closedStrong.version).toBe(version)
    expect(closedStrong.closed).toBe(true)

    const active = engine.nodes[1] as ParagraphNode
    expect(active.closed).toBe(false)
    expect(active.children).toMatchObject([
      { type: 'text', value: 'b ', closed: false },
      { type: 'codeSpan', value: 'y', closed: false },
    ])
  })

  it('B1：未闭合行内代码保留首尾空格，追加尾随空格不回收已输出字符', () => {
    const source = 'a ` code ` z'
    const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
    const expected: Array<string | null> = []
    for (let end = 1; end <= source.length; end++) {
      if (end < 4) expected.push(null)
      else if (end < 10) expected.push(source.slice(3, end))
      else expected.push('code')
    }

    for (let end = 1; end <= source.length; end++) {
      engine.write(source[end - 1]!)
      const construct = firstConstruct(engine.nodes)
      const value = expected[end - 1]!
      if (value === null) {
        expect(construct).toBeUndefined()
        continue
      }
      expect(construct).toMatchObject({ type: 'codeSpan', value, closed: false })
    }
  })

  it('B2：平衡括号目标在 1 字符切分下保持链接/图片类型与目标增长', () => {
    const targets = [
      { text: 'a [x](u_(v)) z', type: 'link' },
      { text: 'a ![x](u_(v)) z', type: 'image' },
      { text: 'a [x](https://e.com/a_(b)) z', type: 'link' },
      { text: 'a [x](u "ti") z', type: 'link' },
    ] as const

    for (const { text, type } of targets) {
      const reference = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      reference.write(text)
      reference.end()
      const expected = firstConstruct(reference.nodes)
      expect(expected?.type).toBe(type)
      const finalDestination = (expected as { destination: string }).destination

      const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      const triggerIndex = text.indexOf('](') + 2
      let previousDestination = ''
      for (let end = 1; end <= text.length; end++) {
        engine.write(text[end - 1]!)
        if (end <= triggerIndex) continue
        const construct = firstConstruct(engine.nodes)
        expect(construct?.type).toBe(type)
        const destination = (construct as { destination: string }).destination
        expect(destination.startsWith(previousDestination)).toBe(true)
        expect(finalDestination.startsWith(destination)).toBe(true)
        previousDestination = destination
      }
      expect(previousDestination).toBe(finalDestination)
    }
  })

  it('B3：末尾更长的反引号串按代码内容处理，codeSpan 不回退', () => {
    const cases = [
      {
        text: 'a `a``b` z',
        values: [null, null, null, 'a', 'a', 'a``', 'a``b', 'a``b', 'a``b', 'a``b'],
      },
      {
        text: 'a ``a```b`` z',
        values: [
          null,
          null,
          null,
          null,
          'a',
          'a',
          'a',
          'a```',
          'a```b',
          'a```b',
          'a```b',
          'a```b',
          'a```b',
        ],
      },
    ]

    for (const item of cases) {
      const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      let previous = ''
      for (let end = 1; end <= item.text.length; end++) {
        engine.write(item.text[end - 1]!)
        const value = item.values[end - 1]!
        const construct = firstConstruct(engine.nodes)
        if (value === null) {
          expect(construct).toBeUndefined()
          continue
        }
        expect(construct).toMatchObject({ type: 'codeSpan', value, closed: false })
        expect(value.startsWith(previous)).toBe(true)
        previous = value
      }
      expect(previous).toBe((firstConstruct(engine.nodes) as { value: string }).value)
    }
  })

  it('literal 模式下未闭合代码与平衡括号链接逐字符保持字面量直到闭合', () => {
    const codeSource = 'a ` code ` z'
    const code = createMarkdownEngine({ extensions })
    for (let end = 1; end < 10; end++) {
      code.write(codeSource[end - 1]!)
      expect(firstConstruct(code.nodes)).toBeUndefined()
    }
    code.write(codeSource[9]!)
    expect(firstConstruct(code.nodes)).toMatchObject({ type: 'codeSpan', value: 'code' })

    const linkSource = 'a [x](u_(v)) z'
    const link = createMarkdownEngine({ extensions })
    for (let end = 1; end < 12; end++) {
      link.write(linkSource[end - 1]!)
      expect(firstConstruct(link.nodes)).toBeUndefined()
    }
    link.write(linkSource[11]!)
    expect(firstConstruct(link.nodes)).toMatchObject({
      type: 'link',
      destination: 'u_(v)',
    })
  })

  it('完整语法在 1 字符切分后与一次性解析结果一致', () => {
    const documents = [
      'a **bold** *em* `code` [label](https://e.com) ![alt](/i.png) z',
      'a ***bold*** _em_ ``co`de`` ~~gone~~ $x$ z',
      'a **bold *em* ok** and `code` with [link](https://e.com/a_(b))',
      'a ` code ` z',
      'a `a``b` z',
      'a ``a```b`` z',
      'a ![x](u_(v)) z',
      '> **quoted** and `code`\n\n- ~~item~~',
    ]
    for (const document of documents) {
      const reference = parseMarkdown(document, { extensions })
      const streamed = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      for (let end = 1; end <= document.length; end++) {
        streamed.write(document[end - 1]!)
      }
      streamed.end()
      expect(normalize(streamed.nodes)).toEqual(normalize(reference))
    }
  })

  it('optimistic 下跨行未闭合数学不误补全', () => {
    for (const sample of ['a $x\nnext', 'a \\(x\nnext']) {
      const engine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      engine.write(sample)
      expect(firstConstruct(engine.nodes)).toBeUndefined()
      engine.end()
      expect(firstConstruct(engine.nodes)).toBeUndefined()
    }
  })

  it('optimistic 快路径与检查点复用在 1 字符及随机切分下逐中间态一致', () => {
    const samples = [
      'a **bold** and `code` with plain words then **next** ok',
      'a *b* c',
      'a *',
      'a **b**',
      'a $x$ tail',
      'a \\(x + y\\) tail',
      'a ~~gone~~ tail',
      'a [label](https://e.com) tail',
      'start **b1** plain text here `c1` more plain text ~~s1~~ $m1$ \\(m2\\) [l1](https://a.com) end.',
    ]
    for (const [sampleIndex, source] of samples.entries()) {
      const charEngine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      for (let end = 1; end <= source.length; end++) {
        charEngine.write(source[end - 1]!)
        const expected = parseBlocks(source.slice(0, end), {
          closed: false,
          extensions,
          inlineUnclosed: 'optimistic',
        }).nodes
        expect(normalize(charEngine.nodes)).toEqual(normalize(expected))
      }
      charEngine.end()
      expect(normalize(charEngine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))

      const randomEngine = createMarkdownEngine({ extensions, inlineUnclosed: 'optimistic' })
      const nextRandom = createRandom(0x2f6e2b1 ^ sampleIndex)
      let offset = 0
      while (offset < source.length) {
        const prev = offset
        const step = 1 + Math.floor(nextRandom() * 5)
        offset = Math.min(source.length, offset + step)
        randomEngine.write(source.slice(prev, offset))
        const expected = parseBlocks(source.slice(0, offset), {
          closed: false,
          extensions,
          inlineUnclosed: 'optimistic',
        }).nodes
        expect(normalize(randomEngine.nodes)).toEqual(normalize(expected))
      }
      randomEngine.end()
    }
  })
})

function paragraphChildren(nodes: readonly BlockNode[]): readonly MarkdownNode[] {
  const block = nodes[0]
  expect(block?.type).toBe('paragraph')
  return (block as ParagraphNode).children
}

function firstConstruct(nodes: readonly BlockNode[]): MarkdownNode | undefined {
  const block = nodes[0]
  if (block?.type !== 'paragraph') return undefined
  return block.children.find((node) => node.type !== 'text')
}

function contentText(node: MarkdownNode): string {
  if (node.type === 'text') return node.value
  if (node.type === 'codeSpan' || node.type === 'mathInline') return node.value
  if ('children' in node) return node.children.map(contentText).join('')
  return ''
}

function shape(node: MarkdownNode): unknown {
  return {
    type: node.type,
    children: 'children' in node ? node.children.map(shape) : undefined,
  }
}

function normalize(nodes: readonly MarkdownNode[]): unknown[] {
  return nodes.map((node) => {
    const record: Record<string, unknown> = {}
    for (const key of Object.keys(node).sort()) {
      if (key === 'id' || key === 'version') continue
      if (key === 'children') {
        record.children = normalize((node as MarkdownNode & { children: MarkdownNode[] }).children)
        continue
      }
      record[key] = (node as unknown as Record<string, unknown>)[key]
    }
    return record
  })
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}
