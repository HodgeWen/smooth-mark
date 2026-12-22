import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  createMarkdownRenderer,
  parseMarkdown,
  type BlockNode,
  type ListItemNode,
  type ParagraphNode,
  type Renderer,
  type StreamPatch,
  type TextNode,
} from '../src/index'

const textRenderer: Partial<Renderer<string>> = {
  paragraph: (node, context) => context.renderText(node.children),
  text: (node) => node.value,
}

describe('createMarkdownEngine', () => {
  it('创建后暴露完整公开 API', () => {
    const engine = createMarkdownEngine()
    const renderer = createMarkdownRenderer<string>({ renderer: textRenderer })

    expect(engine.nodes).toEqual([])
    expect(engine.patches).toEqual([])
    expect(engine.revision).toBe(0)
    expect(renderer.render(engine.nodes)).toEqual([])
  })

  it('空输入渲染为空数组', () => {
    const engine = createMarkdownEngine()
    const renderer = createMarkdownRenderer<string>({ renderer: textRenderer })

    engine.write('')
    engine.end()

    expect(engine.nodes).toEqual([])
    expect(engine.patches).toEqual([])
    expect(renderer.render(engine.nodes)).toEqual([])
    expect(parseMarkdown('')).toEqual([])
  })

  it('单段落文本按 text 渲染函数输出', () => {
    const engine = createMarkdownEngine()
    const renderer = createMarkdownRenderer<string>({ renderer: textRenderer })

    engine.write('hello')
    engine.end()

    expect(renderer.render(engine.nodes)).toEqual(['hello'])
    expect(engine.nodes).toMatchObject([
      {
        type: 'paragraph',
        closed: true,
        children: [{ type: 'text', value: 'hello', closed: true }],
      },
    ])
  })

  it('write / end / reset 连续复用并推进 revision', () => {
    const engine = createMarkdownEngine()
    const renderer = createMarkdownRenderer<string>({ renderer: textRenderer })

    engine.write('hel')
    const rev1 = engine.revision
    expect(rev1).toBeGreaterThan(0)
    expect(renderer.render(engine.nodes)).toEqual(['hel'])
    expect(engine.nodes[0]?.closed).toBe(false)

    engine.write('lo')
    expect(engine.revision).toBeGreaterThan(rev1)
    engine.end()
    const revEnd = engine.revision
    expect(renderer.render(engine.nodes)).toEqual(['hello'])
    expect(engine.nodes[0]?.closed).toBe(true)

    engine.reset()
    expect(engine.revision).toBeGreaterThan(revEnd)
    expect(engine.nodes).toEqual([])
    expect(engine.patches).toEqual([])
    expect(renderer.render(engine.nodes)).toEqual([])
  })

  it('patches 记录本次写入的结构化增量', () => {
    const engine = createMarkdownEngine()

    engine.write('# title\n\n')
    const heading = engine.nodes[0]!
    expect(engine.patches.some((patch) => patch.op === 'insertBlock')).toBe(true)
    expect(engine.patches.some((patch) => 'node' in patch && patch.node === heading)).toBe(true)

    engine.write('body')
    expect(engine.patches.length).toBeGreaterThan(0)
    expect(
      engine.patches.some((patch) => patch.op === 'insertBlock' || patch.op === 'updateBlock'),
    ).toBe(true)

    engine.write('')
    expect(engine.patches).toEqual([])
  })

  it('共享渲染器在原地更新的 engine.nodes 上始终反映最新内容且复用节点缓存', () => {
    let calls = 0
    const engine = createMarkdownEngine()
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })

    engine.write('hello')
    const nodes = engine.nodes
    expect(renderer.render(nodes)).toEqual(['hello'])
    expect(calls).toBe(1)

    engine.write(' wor')
    engine.write('ld')
    expect(engine.nodes).toBe(nodes)
    expect(renderer.render(engine.nodes)).toEqual(['hello world'])
    expect(calls).toBe(2)

    engine.write('!')
    expect(engine.nodes).toBe(nodes)
    expect(renderer.render(engine.nodes)).toEqual(['hello world!'])
    expect(calls).toBe(3)

    // 未变节点重复渲染直接命中按节点+版本缓存，不重复调用渲染函数
    expect(renderer.render(engine.nodes)).toEqual(['hello world!'])
    expect(calls).toBe(3)

    const text = (engine.nodes[0] as ParagraphNode).children[0] as TextNode
    expect(renderer.renderNode(text)).toBe('hello world!')
    expect(calls).toBe(3)
  })

  it('活跃节点整体转为链接引用定义后渲染结果随之更新', () => {
    const engine = createMarkdownEngine()
    const renderer = createMarkdownRenderer<string>({ renderer: textRenderer })

    engine.write('[a]:')
    expect(renderer.render(engine.nodes)).toEqual(['[a]:'])
    const blockId = engine.nodes[0]!.id

    engine.write(' /url')
    expect(engine.patches).toEqual([{ op: 'removeBlock', index: 0, blockId }])
    expect(engine.nodes).toEqual([])
    expect(renderer.render(engine.nodes)).toEqual([])
  })
})

describe('parseMarkdown', () => {
  it('一次解析返回全部闭合节点', () => {
    const nodes = parseMarkdown('# title\n\n**bold**')
    expect(nodes.every((node) => node.closed)).toBe(true)
    expect(nodes.map((node) => node.type)).toEqual(['heading', 'paragraph'])
  })
})

describe('公开类型契约', () => {
  it('Renderer<T> 按节点类型收窄参数并返回单值 T', () => {
    expectTypeOf<Parameters<Renderer<string>['paragraph']>[0]>().toEqualTypeOf<ParagraphNode>()
    expectTypeOf<Parameters<Renderer<string>['text']>[0]>().toEqualTypeOf<TextNode>()
    expectTypeOf<ReturnType<Renderer<string>['paragraph']>>().toEqualTypeOf<string>()
    expectTypeOf<ReturnType<Renderer<string>['text']>>().toEqualTypeOf<string>()
  })

  it('BlockNode 不包含仅作为列表子项的 ListItemNode', () => {
    expectTypeOf<Extract<BlockNode, ListItemNode>>().toBeNever()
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
