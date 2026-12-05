import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  type FallbackRenderer,
  type HeadingNode,
  type MarkdownNode,
  type MarkdownNodeType,
  type RenderContext,
  type Renderer,
  type TextNode,
} from '../src/index'

describe('渲染分发', () => {
  it('缺失渲染器时有子节点透传，无子节点交给 text 输出原始文本', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.update('# Title\n\n**bold** and `code`\n\n```\nraw\n```\n\n---\n')

    expect(engine.render()).toEqual(['Title', 'bold', ' and ', 'code', 'raw\n'])
  })

  it('硬换行缺失渲染器时通过 text 输出换行', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.update('soft  \nbreak\n')

    expect(engine.render()).toEqual(['soft', '\n', 'break'])
  })

  it('显式渲染函数优先于 fallback，fallback 接管未声明类型', () => {
    const fallbackTypes: MarkdownNodeType[] = []
    const engine = createMarkdownEngine<string>({
      renderer: {
        paragraph: (node, context) => ['<p>', ...context.render(node.children), '</p>'],
      },
      fallback: (node) => {
        fallbackTypes.push(node.type)
        return [`[${node.type}]`]
      },
    })
    engine.update('# hi\n\n**x**')

    expect(engine.render()).toEqual(['[heading]', '<p>', '[strong]', '</p>'])
    expect(fallbackTypes).toEqual(['heading', 'strong'])
  })

  it('嵌套容器的缺失渲染器逐层透传子结果', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.update('> **quoted** text\n')

    expect(engine.render()).toEqual(['quoted', ' text'])
  })
})

describe('T 渲染产物缓存', () => {
  it('默认开启：重复渲染复用结果，仅活跃节点重渲染', () => {
    let calls = 0
    const engine = createMarkdownEngine<string>({
      renderer: {
        text: (node) => {
          calls++
          return [node.value]
        },
      },
    })
    engine.update('# title\n\nbody\n')

    const first = engine.render()
    expect(first).toEqual(['title', 'body'])
    expect(calls).toBe(2)

    const second = engine.render()
    expect(second).toBe(first)
    expect(calls).toBe(2)

    engine.update('# title\n\nbody\n\nmore\n')
    expect(engine.render()).toEqual(['title', 'body', 'more'])
    expect(calls).toBe(3)

    engine.update('# title\n\nBODY\n\nmore\n')
    expect(engine.render()).toEqual(['title', 'BODY', 'more'])
    expect(calls).toBe(4)
  })

  it('关闭缓存时每次渲染全部重算', () => {
    let calls = 0
    const engine = createMarkdownEngine<string>({
      cache: false,
      renderer: {
        text: (node) => {
          calls++
          return [node.value]
        },
      },
    })
    engine.update('a\n\nb\n')

    const first = engine.render()
    expect(first).toEqual(['a', 'b'])
    expect(calls).toBe(2)

    const second = engine.render()
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    expect(calls).toBe(4)
  })

  it('invalidate 后下一次渲染全部重算', () => {
    let calls = 0
    const engine = createMarkdownEngine<string>({
      renderer: {
        text: (node) => {
          calls++
          return [node.value]
        },
      },
    })
    engine.update('# title\n\nbody\n')

    const first = engine.render()
    expect(calls).toBe(2)
    engine.render()
    expect(calls).toBe(2)

    engine.invalidate()
    const second = engine.render()
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    expect(calls).toBe(4)
  })

  it('reset 后不复用旧 id 的缓存产物', () => {
    let calls = 0
    const engine = createMarkdownEngine<string>({
      renderer: {
        text: (node) => {
          calls++
          return [node.value]
        },
      },
    })
    engine.update('one')
    expect(engine.render()).toEqual(['one'])

    engine.reset()
    engine.update('two')

    expect(engine.render()).toEqual(['two'])
    expect(calls).toBe(2)
  })
})

describe('Renderer<T> 类型', () => {
  it('参数按节点类型收窄，返回值为 T[]', () => {
    expectTypeOf<Parameters<Renderer<string>['heading']>[0]>().toEqualTypeOf<HeadingNode>()
    expectTypeOf<Parameters<Renderer<string>['text']>[0]>().toEqualTypeOf<TextNode>()
    expectTypeOf<Parameters<Renderer<string>['link']>[1]>().toEqualTypeOf<RenderContext<string>>()
    expectTypeOf<ReturnType<Renderer<string>['heading']>>().toEqualTypeOf<string[]>()
    expectTypeOf<ReturnType<Renderer<number>['text']>>().toEqualTypeOf<number[]>()
    expectTypeOf<FallbackRenderer<string>>().parameter(0).toEqualTypeOf<MarkdownNode>()
  })

  it('Partial 渲染表保留收窄与 T[] 返回值约束', () => {
    const renderer: Partial<Renderer<{ kind: MarkdownNodeType }>> = {
      heading: (node, context) => {
        expectTypeOf(node).toEqualTypeOf<HeadingNode>()
        expectTypeOf(context).toEqualTypeOf<RenderContext<{ kind: MarkdownNodeType }>>()
        return [{ kind: node.type }]
      },
      text: (node) => [{ kind: node.type }],
    }

    expect(renderer.heading).toBeTypeOf('function')
  })
})
