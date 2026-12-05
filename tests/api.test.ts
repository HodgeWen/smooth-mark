import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  type ParagraphNode,
  type Renderer,
  type TextNode,
} from '../src/index'

const renderer: Partial<Renderer<string>> = {
  paragraph: (node, context) => context.render(node.children),
  text: (node) => [node.value],
}

describe('createMarkdownEngine', () => {
  it('创建后暴露完整公开 API', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    expect(engine.nodes).toEqual([])
    expect(engine.render()).toEqual([])
  })

  it('空输入渲染为空数组', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    engine.update('')

    expect(engine.nodes).toEqual([])
    expect(engine.render()).toEqual([])
  })

  it('单段落文本按 text 渲染函数输出', () => {
    const engine = createMarkdownEngine<string>({ renderer })

    engine.update('hello')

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
    expect(engine.render()).toEqual([])
  })

  it('缺失渲染函数且有子节点时透传子节点', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })

    engine.update('hello')

    expect(engine.render()).toEqual(['hello'])
  })
})

describe('Renderer<T>', () => {
  it('按节点类型收窄参数并返回 T[]', () => {
    expectTypeOf<Parameters<Renderer<string>['paragraph']>[0]>().toEqualTypeOf<ParagraphNode>()
    expectTypeOf<Parameters<Renderer<string>['text']>[0]>().toEqualTypeOf<TextNode>()
    expectTypeOf<ReturnType<Renderer<string>['paragraph']>>().toEqualTypeOf<string[]>()
    expectTypeOf<ReturnType<Renderer<string>['text']>>().toEqualTypeOf<string[]>()
  })
})
