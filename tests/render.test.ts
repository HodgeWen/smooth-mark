import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  createMarkdownRenderer,
  parseMarkdown,
  type BlockNode,
  type HeadingNode,
  type MarkdownNode,
  type RenderContext,
  type RenderOptions,
  type Renderer,
  type TextNode,
} from '../src/index'

describe('渲染分发', () => {
  it('缺失渲染器时容器单值透传，无子节点交给 text 输出原始文本', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: { text: (node) => node.value },
    })
    const nodes = parseMarkdown('# Title\n\n**bold** and `code`\n\n```\nraw\n```\n\n---\n')

    expect(renderer.render(nodes)).toEqual(['Title', 'bold and code', 'raw\n', undefined])
  })

  it('硬换行缺失渲染器时通过 text 输出换行', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: { text: (node) => node.value },
    })
    const nodes = parseMarkdown('soft  \nbreak\n')

    expect(renderer.render(nodes)).toEqual(['soft\nbreak'])
  })

  it('显式渲染函数优先于 fallback，fallback 接管未声明类型', () => {
    const fallbackTypes: MarkdownNode['type'][] = []
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        paragraph: (node, context) => `<p>${context.renderText(node.children)}</p>`,
      },
      fallback: (node) => {
        fallbackTypes.push(node.type)
        return `[${node.type}]`
      },
    })
    const nodes = parseMarkdown('# hi\n\n**x**')

    expect(renderer.render(nodes)).toEqual(['[heading]', '<p>[strong]</p>'])
    expect(fallbackTypes).toEqual(['heading', 'strong'])
  })

  it('嵌套容器的缺失渲染器逐层透传子结果', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: { text: (node) => node.value },
    })
    const nodes = parseMarkdown('> **quoted** text\n')

    expect(renderer.render(nodes)).toEqual(['quoted text'])
  })

  it('renderToString 直连拼接且 renderNode 返回单值', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        paragraph: (node, context) => context.renderText(node.children),
        text: (node) => node.value,
      },
    })
    const nodes = parseMarkdown('hello\n\nworld')
    const paragraph = nodes[0]!

    expect(renderer.renderNode(paragraph)).toBe('hello')
    expect(renderer.renderToString(nodes)).toBe('helloworld')
    expect(renderer.renderToString([])).toBe('')
  })
})

describe('缺失容器的合并规则', () => {
  it('0 子节点返回空串，单子节点直接透传', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: { text: (node) => node.value },
    })
    const empty: BlockNode = {
      id: 1,
      version: 0,
      closed: true,
      type: 'blockquote',
      children: [],
    }
    expect(renderer.renderNode(empty)).toBe('')

    const numeric = createMarkdownRenderer<number>({
      renderer: { text: (node) => node.value.length },
    })
    expect(numeric.render(parseMarkdown('> ab\n'))).toEqual([2])
  })

  it('非字符串多子结果需要 combine，否则抛出明确错误', () => {
    const numeric = createMarkdownRenderer<number>({
      renderer: { text: (node) => node.value.length },
    })
    expect(() => numeric.render(parseMarkdown('a **b**'))).toThrow(/combine/)
  })

  it('combine 合并子节点单值结果并对空容器调用', () => {
    const emptyItems: number[] = []
    const numeric = createMarkdownRenderer<number>({
      combine: (items) => {
        emptyItems.push(items.length)
        return items.reduce((sum, value) => sum + value, 0)
      },
      renderer: { text: (node) => node.value.length },
    })
    expect(numeric.render(parseMarkdown('ab **c**'))).toEqual([4])

    const empty: BlockNode = {
      id: 2,
      version: 0,
      closed: true,
      type: 'blockquote',
      children: [],
    }
    expect(numeric.renderNode(empty)).toBe(0)
    expect(emptyItems).toEqual([1, 2, 0])
  })

  it('combine 支持泛型对象产物与嵌套容器', () => {
    type Part = { text: string }
    const parts = createMarkdownRenderer<Part>({
      combine: (items) => ({ text: items.map((item) => item.text).join('|') }),
      renderer: { text: (node) => ({ text: node.value }) },
    })
    const nodes = parseMarkdown('# hi\n\n> x\n')
    expect(parts.render(nodes)).toEqual([{ text: 'hi' }, { text: 'x' }])
  })

  it('fallback 优先于默认容器透传与 combine', () => {
    let fallbackCalls = 0
    let combineCalls = 0
    const renderer = createMarkdownRenderer<string>({
      combine: (items) => {
        combineCalls++
        return items.join('')
      },
      fallback: (node) => {
        fallbackCalls++
        return `[${node.type}]`
      },
      renderer: { text: (node) => node.value },
    })
    expect(renderer.render(parseMarkdown('> x\n'))).toEqual(['[blockquote]'])
    expect(fallbackCalls).toBe(1)
    expect(combineCalls).toBe(0)
  })
})

describe('T 渲染产物缓存', () => {
  it('默认开启：重复渲染复用节点缓存，仅活跃节点重渲染', () => {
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
    engine.write('# title\n\nbody')

    const first = renderer.render(engine.nodes)
    expect(first).toEqual(['title', 'body'])
    expect(calls).toBe(2)

    const second = renderer.render(engine.nodes)
    expect(second).toEqual(['title', 'body'])
    expect(calls).toBe(2)

    engine.write('!')
    expect(renderer.render(engine.nodes)).toEqual(['title', 'body!'])
    expect(calls).toBe(3)
  })

  it('renderNode 单节点缓存不重复调用渲染函数', () => {
    let calls = 0
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })
    const nodes = parseMarkdown('a\n\nb\n')
    const nodes2 = parseMarkdown('a\n\nb\n')
    const textA = (nodes[0] as { children: TextNode[] }).children[0]!

    expect(renderer.renderNode(textA)).toBe('a')
    expect(renderer.renderNode(textA)).toBe('a')
    expect(calls).toBe(1)
    expect(renderer.render(nodes)).toEqual(['a', 'b'])
    expect(calls).toBe(2)
    expect(renderer.render(nodes)).toEqual(['a', 'b'])
    expect(calls).toBe(2)
    expect(renderer.render(nodes2)).toEqual(['a', 'b'])
    expect(calls).toBe(4)
  })

  it('关闭缓存时每次渲染全部重算', () => {
    let calls = 0
    const renderer = createMarkdownRenderer<string>({
      cache: false,
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })
    const nodes = parseMarkdown('a\n\nb\n')

    const first = renderer.render(nodes)
    expect(first).toEqual(['a', 'b'])
    expect(calls).toBe(2)

    const second = renderer.render(nodes)
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    expect(calls).toBe(4)
  })

  it('invalidate 后下一次渲染全部重算', () => {
    let calls = 0
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })
    const nodes = parseMarkdown('# title\n\nbody\n')

    const first = renderer.render(nodes)
    expect(calls).toBe(2)
    renderer.render(nodes)
    expect(calls).toBe(2)

    renderer.invalidate()
    const second = renderer.render(nodes)
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    expect(calls).toBe(4)
  })

  it('reset 后不复用旧节点的缓存产物', () => {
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
    engine.write('one')
    engine.end()
    expect(renderer.render(engine.nodes)).toEqual(['one'])

    engine.reset()
    engine.write('two')
    engine.end()

    expect(renderer.render(engine.nodes)).toEqual(['two'])
    expect(calls).toBe(2)
  })
})

describe('Renderer<T> 类型', () => {
  it('参数按节点类型收窄，返回值为单值 T', () => {
    expectTypeOf<Parameters<Renderer<string>['heading']>[0]>().toEqualTypeOf<HeadingNode>()
    expectTypeOf<Parameters<Renderer<string>['text']>[0]>().toEqualTypeOf<TextNode>()
    expectTypeOf<Parameters<Renderer<string>['link']>[1]>().toEqualTypeOf<RenderContext<string>>()
    expectTypeOf<ReturnType<Renderer<string>['heading']>>().toEqualTypeOf<string>()
    expectTypeOf<ReturnType<Renderer<number>['text']>>().toEqualTypeOf<number>()
    expectTypeOf<NonNullable<RenderOptions<string>['fallback']>>()
      .parameter(0)
      .toEqualTypeOf<MarkdownNode>()
  })

  it('RenderContext 同时提供 render 与 renderText', () => {
    expectTypeOf<ReturnType<RenderContext<string>['render']>>().toEqualTypeOf<string[]>()
    expectTypeOf<ReturnType<RenderContext<string>['renderText']>>().toEqualTypeOf<string>()
  })

  it('Partial 渲染表保留收窄与单值 T 返回值约束', () => {
    const renderer: Partial<Renderer<{ kind: MarkdownNode['type'] }>> = {
      heading: (node, context) => {
        expectTypeOf(node).toEqualTypeOf<HeadingNode>()
        expectTypeOf(context).toEqualTypeOf<RenderContext<{ kind: MarkdownNode['type'] }>>()
        return { kind: node.type }
      },
      text: (node) => ({ kind: node.type }),
    }

    expect(renderer.heading).toBeTypeOf('function')
  })
})
