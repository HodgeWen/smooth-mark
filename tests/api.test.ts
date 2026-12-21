import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  parseMarkdown,
  type ParagraphNode,
  type Renderer,
  type StreamPatch,
  type TextNode,
} from '../src/index'

const renderer: Partial<Renderer<string>> = {
  paragraph: (node, context) => context.renderText(node.children),
  text: (node) => node.value,
}

describe('createMarkdownEngine', () => {
  it('创建后暴露完整公开 API', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    expect(engine.nodes).toEqual([])
    expect(engine.patches).toEqual([])
    expect(engine.render()).toEqual([])
  })

  it('空输入渲染为空数组', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    engine.write('')
    engine.end()

    expect(engine.nodes).toEqual([])
    expect(engine.patches).toEqual([])
    expect(engine.render()).toEqual([])
    expect(parseMarkdown('')).toEqual([])
  })

  it('单段落文本按 text 渲染函数输出', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    engine.write('hello')
    engine.end()

    expect(engine.render()).toEqual(['hello'])
    expect(engine.nodes).toMatchObject([
      {
        type: 'paragraph',
        closed: true,
        children: [{ type: 'text', value: 'hello', closed: true }],
      },
    ])
  })

  it('write / end / reset 连续复用', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    engine.write('hel')
    expect(engine.render()).toEqual(['hel'])
    expect(engine.nodes[0]?.closed).toBe(false)

    engine.write('lo')
    engine.end()
    expect(engine.render()).toEqual(['hello'])
    expect(engine.nodes[0]?.closed).toBe(true)

    engine.reset()
    expect(engine.nodes).toEqual([])
    expect(engine.patches).toEqual([])
    expect(engine.render()).toEqual([])
  })

  it('patches 记录本次写入的结构化增量', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    engine.write('# title\n\n')
    const heading = engine.nodes[0]!
    expect(engine.patches.some((patch) => patch.op === 'insertBlock')).toBe(true)
    expect(engine.patches.some((patch) => 'node' in patch && patch.node === heading)).toBe(true)

    engine.write('body')
    expect(engine.patches.length).toBeGreaterThan(0)
    expect(
      engine.patches.some((patch) => patch.op === 'insertBlock' || patch.op === 'updateBlock'),
    ).toBe(true)

    engine.render()
    expect(engine.patches.length).toBeGreaterThan(0)

    engine.write('')
    expect(engine.patches).toEqual([])
  })

  it('renderNode 复用同一套渲染分发与缓存', () => {
    let calls = 0
    const engine = createMarkdownEngine<string>({
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })
    engine.write('hello')
    engine.end()
    const text = (engine.nodes[0] as ParagraphNode).children[0] as TextNode

    expect(engine.renderNode(text)).toBe('hello')
    expect(engine.renderNode(text)).toBe(engine.renderNode(text))
    expect(engine.render()).toEqual(['hello'])
    expect(calls).toBe(1)
  })

  it('缺失渲染函数且有子节点时透传子节点', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => node.value },
    })

    engine.write('hello')
    engine.end()

    expect(engine.render()).toEqual(['hello'])
  })
})

describe('render 按修订号缓存', () => {
  it('快路径连续写入保持同一 nodes 数组，render 始终反映最新内容', () => {
    const engine = createMarkdownEngine<string>({ renderer })
    engine.write('hello')
    const nodes = engine.nodes

    engine.write(' wor')
    engine.write('ld')
    expect(engine.nodes).toBe(nodes)
    expect(engine.render()).toEqual(['hello world'])

    engine.write('!')
    expect(engine.nodes).toBe(nodes)
    expect(engine.render()).toEqual(['hello world!'])
  })

  it('没有变化的重复 render 返回同一数组，变化后重新计算', () => {
    const engine = createMarkdownEngine<string>({ renderer })
    engine.write('hello')
    const first = engine.render()
    expect(engine.render()).toBe(first)

    engine.write(' again')
    const second = engine.render()
    expect(second).toEqual(['hello again'])
    expect(engine.render()).toBe(second)
  })

  it('reset 之后 render 为空数组', () => {
    const engine = createMarkdownEngine<string>({ renderer })
    engine.write('hello')
    expect(engine.render()).toEqual(['hello'])

    engine.reset()
    expect(engine.nodes).toEqual([])
    expect(engine.render()).toEqual([])
  })

  it('invalidate 之后下一次 render 全部重算', () => {
    let calls = 0
    const engine = createMarkdownEngine<string>({
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })
    engine.write('hello')
    engine.end()
    expect(engine.render()).toEqual(['hello'])
    expect(calls).toBe(1)

    engine.invalidate()
    expect(engine.render()).toEqual(['hello'])
    expect(calls).toBe(2)
  })

  it('活跃节点整体转为链接引用定义后 render 随之更新', () => {
    const engine = createMarkdownEngine<string>({ renderer })
    engine.write('[a]:')
    expect(engine.render()).toEqual(['[a]:'])
    const blockId = engine.nodes[0]!.id

    engine.write(' /url')
    expect(engine.patches).toEqual([{ op: 'removeBlock', index: 0, blockId }])
    expect(engine.nodes).toEqual([])
    expect(engine.render()).toEqual([])
  })
})

describe('parseMarkdown', () => {
  it('一次解析返回全部闭合节点', () => {
    const nodes = parseMarkdown('# title\n\n**bold**')
    expect(nodes.every((node) => node.closed)).toBe(true)
    expect(nodes.map((node) => node.type)).toEqual(['heading', 'paragraph'])
  })
})

describe('Renderer<T>', () => {
  it('按节点类型收窄参数并返回单值 T', () => {
    expectTypeOf<Parameters<Renderer<string>['paragraph']>[0]>().toEqualTypeOf<ParagraphNode>()
    expectTypeOf<Parameters<Renderer<string>['text']>[0]>().toEqualTypeOf<TextNode>()
    expectTypeOf<ReturnType<Renderer<string>['paragraph']>>().toEqualTypeOf<string>()
    expectTypeOf<ReturnType<Renderer<string>['text']>>().toEqualTypeOf<string>()
  })

  it('公开 StreamPatch 联合类型', () => {
    expectTypeOf<StreamPatch['op']>().toEqualTypeOf<
      | 'appendText'
      | 'replaceText'
      | 'insertBlock'
      | 'removeBlock'
      | 'replaceBlock'
      | 'updateBlock'
      | 'closeBlock'
    >()
  })
})
