import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  createMarkdownRenderer,
  parseMarkdown,
  type ContainerNode,
  type MarkdownNode,
  type Renderer,
} from '../src/index'
import { container } from '../src/container'
import { parseBlocks } from '../src/parser'
import { readStreamStats } from '../src/stream'

const extensions = [container()]

function blocks(source: string, closed = true) {
  return parseBlocks(source, { closed, extensions }).nodes
}

function paragraph(value: string) {
  return { type: 'paragraph', children: [{ type: 'text', value }] }
}

describe('自定义容器语法', () => {
  it('默认解析 ::: 名称与 key=value 参数', () => {
    expect(blocks('::: note title="Hello world" level=2 empty=\nbody\n:::\n')).toMatchObject([
      {
        type: 'container',
        name: 'note',
        title: null,
        params: { title: 'Hello world', level: '2', empty: '' },
        closed: true,
        children: [paragraph('body')],
      },
    ])
    expect(blocks('::: note\n')).toMatchObject([
      { type: 'container', name: 'note', title: null, params: {}, closed: true, children: [] },
    ])
  })

  it('默认支持自由标题与前导 key=value 参数混写', () => {
    expect(blocks('::: tip 小提示\nbody\n:::\n')).toMatchObject([
      {
        type: 'container',
        name: 'tip',
        title: '小提示',
        params: {},
        children: [paragraph('body')],
      },
    ])
    expect(blocks("::: tip Don't forget to save\nbody\n:::\n")).toMatchObject([
      { type: 'container', name: 'tip', title: "Don't forget to save", params: {} },
    ])
    expect(blocks('::: note level=2 自定义标题\nbody\n:::\n')).toMatchObject([
      { type: 'container', name: 'note', title: '自定义标题', params: { level: '2' } },
    ])
    expect(blocks('::: note 123\nx\n:::\n')).toMatchObject([
      { type: 'container', name: 'note', title: '123', params: {}, children: [paragraph('x')] },
    ])
  })

  it('支持同名与异名嵌套并保持父子层级', () => {
    expect(blocks('::: outer\n::: inner\nx\n:::\nouter tail\n:::\n')).toMatchObject([
      {
        type: 'container',
        name: 'outer',
        children: [
          {
            type: 'container',
            name: 'inner',
            children: [paragraph('x')],
          },
          paragraph('outer tail'),
        ],
      },
    ])
    expect(blocks('::: note\n::: note\ninner\n:::\nouter\n:::\n')).toMatchObject([
      {
        type: 'container',
        name: 'note',
        children: [
          {
            type: 'container',
            name: 'note',
            children: [paragraph('inner')],
          },
          paragraph('outer'),
        ],
      },
    ])
  })

  it('未闭合容器延续到输入结束，流式闭合后同一节点翻转', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('::: note\nbody\n')
    const node = engine.nodes[0] as ContainerNode
    expect(node).toMatchObject({
      type: 'container',
      name: 'note',
      closed: false,
      children: [{ type: 'paragraph', closed: false }],
    })

    engine.write('more\n:::\n')
    expect(engine.nodes).toHaveLength(1)
    expect(engine.nodes[0]).toBe(node)
    expect(node.closed).toBe(true)
    expect(node.children).toMatchObject([
      { type: 'paragraph', closed: true, children: [{ type: 'text', value: 'body\nmore' }] },
    ])
  })

  it('错误闭合降级为字面文本，错误嵌套按层级平衡', () => {
    expect(blocks('::: note\nx\n:::\n:::\n')).toMatchObject([
      { type: 'container', name: 'note', children: [paragraph('x')] },
      paragraph(':::'),
    ])
    expect(blocks('text\n:::\n')).toMatchObject([paragraph('text\n:::')])

    const engine = createMarkdownEngine({ extensions })
    engine.write('::: outer\n::: inner\nx\n:::\n')
    const outer = engine.nodes[0] as ContainerNode
    expect(outer.closed).toBe(false)
    expect(outer.children[0]).toMatchObject({ type: 'container', name: 'inner', closed: true })
    engine.end()
    expect(engine.nodes[0]).toBe(outer)
    expect(outer.closed).toBe(true)
  })

  it('围栏代码块内的 ::: 不参与容器闭合，非法名称按文本降级', () => {
    expect(blocks('::: note\n```\n:::\n```\n:::\n')).toMatchObject([
      {
        type: 'container',
        name: 'note',
        children: [{ type: 'codeBlock', value: ':::\n' }],
      },
    ])
    expect(blocks('::: 123\nx\n:::\n')).toMatchObject([paragraph('::: 123\nx\n:::')])
  })

  it('未启用扩展时 ::: 保持普通段落', () => {
    expect(parseBlocks('::: note\nx\n:::\n').nodes).toMatchObject([paragraph('::: note\nx\n:::')])
  })
})

describe('自定义容器规则', () => {
  it('可配置定界符、名称校验与参数提取', () => {
    const custom = container({
      delimiter: '%%%',
      validateName: (name) => name === 'box',
      extractParams: (tokens): Record<string, string> =>
        tokens.length === 0 ? {} : { raw: tokens.join(' ') },
    })
    expect(
      parseBlocks('%%% box alpha beta\nx\n%%%\n', { extensions: [custom] }).nodes,
    ).toMatchObject([{ type: 'container', name: 'box', params: { raw: 'alpha beta' } }])
    expect(parseBlocks('%%% other\nx\n%%%\n', { extensions: [custom] }).nodes).toMatchObject([
      { type: 'paragraph' },
    ])
    expect(parseBlocks('::: box\nx\n:::\n', { extensions: [custom] }).nodes).toMatchObject([
      { type: 'paragraph' },
    ])
  })
})

describe('自定义容器流式与冻结', () => {
  const documents = [
    '::: outer a=1\n::: inner\n- one\n- two\n:::\nouter tail\n:::\n',
    '::: note\n```\ncode\n:::\n```\nafter\n:::\n',
    '::: note\nunclosed\n',
    '::: outer\n::: inner\nunclosed inner\n:::\n',
    'text\n\n::: note\nx\n:::\n\n::: stray\n',
  ]

  it('1 字符切分与 parseMarkdown 的节点树一致', () => {
    for (const source of [...documents, '::: tip 小提示\nbody\n:::\n']) {
      const reference = normalize(oneShot(source))
      const engine = createMarkdownEngine({ extensions })
      for (let index = 0; index < source.length; index++) engine.write(source[index])
      engine.end()
      expect(normalize(engine.nodes)).toEqual(reference)
    }
  })

  it('开启行标题流式更新时保持同一节点并递增 version', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('::: tip ')
    engine.write('注')
    const node = engine.nodes[0] as ContainerNode
    expect(node).toMatchObject({ type: 'container', name: 'tip', title: '注', closed: false })
    const initialVersion = node.version

    engine.write('意事项')
    expect(engine.nodes[0]).toBe(node)
    expect(node.title).toBe('注意事项')
    expect(node.version).toBeGreaterThan(initialVersion)

    engine.write('\nbody\n:::\n')
    expect(engine.nodes[0]).toBe(node)
    expect(node.title).toBe('注意事项')
    expect(node.closed).toBe(true)
  })

  it('容器内已闭合子块在后续写入中保持引用与 version', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('::: note\n# head\n\n')
    const node = engine.nodes[0] as ContainerNode
    const heading = node.children[0]
    const headingVersion = heading.version

    engine.write('body')
    for (let index = 0; index < 10; index++) engine.write(' more')

    expect(engine.nodes[0]).toBe(node)
    expect(node.children[0]).toBe(heading)
    expect(heading.version).toBe(headingVersion)
    expect(heading.closed).toBe(true)

    engine.write('\n:::\n')
    expect(engine.nodes[0]).toBe(node)
    expect(node.children[0]).toBe(heading)
    expect(heading.version).toBe(headingVersion)
    expect(node.closed).toBe(true)
  })

  it('长容器追加只重算活跃尾部', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('::: note\n```ts\ncode\n```\n')
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    const early = measureAppend(engine, stats, 'tail\n')
    for (let index = 0; index < 20; index++) engine.write(`line ${index}\n`)
    const late = measureAppend(engine, stats, 'again\n')

    expect(late).toBe(early)
    expect(late).toBeLessThanOrEqual(6)
  })
})

describe('自定义容器渲染分发', () => {
  it('缺失渲染器时透传子节点，提供时按名称与参数输出', () => {
    const source = '::: note\nalpha **beta**\n:::\n'
    const passthrough = createMarkdownRenderer<string>({
      renderer: { text: (node) => [node.value] },
    })
    expect(passthrough.render(parseMarkdown(source, { extensions }))).toEqual(['alpha ', 'beta'])

    const custom = createMarkdownRenderer<string>({
      renderer: {
        container: (node, context) => [
          `<${node.name} ${node.params.level ?? ''}>`,
          ...context.render(node.children),
          `</${node.name}>`,
        ],
        strong: (node, context) => ['**', ...context.render(node.children), '**'],
        text: (node) => [node.value],
      },
    })
    expect(
      custom.render(parseMarkdown('::: note level=2\nalpha **beta**\n:::\n', { extensions })),
    ).toEqual(['<note 2>', 'alpha ', '**', 'beta', '**', '</note>'])
  })

  it('Renderer<T> 按 container 节点收窄参数', () => {
    expectTypeOf<Parameters<Renderer<string>['container']>[0]>().toEqualTypeOf<ContainerNode>()
    expectTypeOf<ReturnType<Renderer<string>['container']>>().toEqualTypeOf<string[]>()
  })
})

function oneShot(source: string): readonly MarkdownNode[] {
  return parseMarkdown(source, { extensions })
}

/** 去掉 id / version，保留类型、层级、字段、文本与闭合状态。 */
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

function measureAppend(
  engine: ReturnType<typeof createMarkdownEngine>,
  stats: { reparsedNodeCount: number },
  chunk: string,
): number {
  const before = stats.reparsedNodeCount
  engine.write(chunk)
  return stats.reparsedNodeCount - before
}
