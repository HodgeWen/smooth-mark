import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  createMarkdownRenderer,
  parseMarkdown,
  type HtmlBlockNode,
  type HtmlInlineNode,
  type MarkdownNode,
  type MathBlockNode,
  type MathInlineNode,
  type Renderer,
} from '../src/index'
import { html } from '../src/html'
import { math } from '../src/math'
import { createContext, parseBlocks, parseInline } from '../src/parser'

const extensions = [math(), html()]

function inline(source: string, closed = true) {
  return parseInline(source, createContext(null, extensions), { closed })
}

function blocks(source: string, closed = true) {
  return parseBlocks(source, { closed, extensions }).nodes
}

describe('LaTeX 行内数学', () => {
  it('解析 $...$ 与同一行的 $$...$$，内容原样保留', () => {
    expect(inline('a $x + y$ b')).toMatchObject([
      { type: 'text', value: 'a ' },
      { type: 'mathInline', value: 'x + y', closed: true },
      { type: 'text', value: ' b' },
    ])
    expect(inline('$$x$$')).toMatchObject([{ type: 'mathInline', value: 'x' }])
    expect(inline('$**raw**\\text$')).toMatchObject([
      { type: 'mathInline', value: '**raw**\\text' },
    ])
  })

  it('拒绝空白边界、跨行与未闭合定界符，转义 \\$ 保持字面量', () => {
    expect(inline('$ x$')).toMatchObject([{ type: 'text', value: '$ x$' }])
    expect(inline('$x $')).toMatchObject([{ type: 'text', value: '$x $' }])
    expect(inline('$a\nb$')).toMatchObject([{ type: 'text', value: '$a\nb$' }])
    expect(inline('$x')).toMatchObject([{ type: 'text', value: '$x' }])
    expect(inline('\\$x\\$')).toMatchObject([{ type: 'text', value: '$x$' }])
    expect(inline('cost $5 and $6')).toMatchObject([{ type: 'text', value: 'cost $5 and $6' }])
  })

  it('数学内容内的 \\$ 不参与闭合', () => {
    expect(inline('$a \\$ b$')).toMatchObject([{ type: 'mathInline', value: 'a \\$ b' }])
    // 偶数个反斜杠时 `$` 未被转义，作为闭合定界符。
    expect(inline('$a \\\\$ b$')).toMatchObject([
      { type: 'mathInline', value: 'a \\\\' },
      { type: 'text', value: ' b$' },
    ])
  })

  it('默认支持 \\(...\\)，允许首尾空白，正确处理 \\) 转义与跨行', () => {
    expect(inline('a \\(x + y\\) b')).toMatchObject([
      { type: 'text', value: 'a ' },
      { type: 'mathInline', value: 'x + y', closed: true },
      { type: 'text', value: ' b' },
    ])
    expect(inline('\\( x + y \\)')).toMatchObject([{ type: 'mathInline', value: ' x + y ' }])
    // 两个反斜杠转义了第二个反斜杠，因此 \\) 不闭合；三个反斜杠时最后一个 \) 闭合。
    expect(inline('\\(a \\\\) b\\)')).toMatchObject([{ type: 'mathInline', value: 'a \\\\) b' }])
    expect(inline('\\(a \\\\\\) b')).toMatchObject([
      { type: 'mathInline', value: 'a \\\\' },
      { type: 'text', value: ' b' },
    ])
    expect(inline('\\(a\nb\\)')).toMatchObject([{ type: 'text', value: '(a\nb)' }])
    expect(inline('\\(unclosed')).toMatchObject([{ type: 'text', value: '(unclosed' }])
    expect(inline('\\(\\)')).toMatchObject([{ type: 'text', value: '()' }])
  })

  it('不干扰普通反斜杠转义与硬换行', () => {
    expect(inline('\\*em\\* \\$5 \\\\ a\\\nb \\[x\\]')).toMatchObject([
      { type: 'text', value: '*em* $5 \\ a' },
      { type: 'break' },
      { type: 'text', value: 'b [x]' },
    ])
  })
})

describe('LaTeX 块级数学', () => {
  it('支持同行与跨行写法', () => {
    expect(blocks('$$x + y$$\n')).toMatchObject([
      { type: 'mathBlock', value: 'x + y', closed: true },
    ])
    expect(blocks('$$\nx + y\n$$\n')).toMatchObject([{ type: 'mathBlock', value: 'x + y' }])
    expect(blocks('$$a\nb$$\n')).toMatchObject([{ type: 'mathBlock', value: 'a\nb' }])
    expect(blocks('$$\n\nx\n$$\n')).toMatchObject([{ type: 'mathBlock', value: '\nx' }])
  })

  it('内容不做行内解析，转义 \\$ 不参与闭合', () => {
    expect(blocks('$$\n**raw** <span> $x$\n$$\n')).toMatchObject([
      { type: 'mathBlock', value: '**raw** <span> $x$' },
    ])
    expect(blocks('$$\na \\$$ b\n$$\n')).toMatchObject([{ type: 'mathBlock', value: 'a \\$$ b' }])
  })

  it('同行闭合后仍有非空白字符时退回段落行内数学', () => {
    expect(blocks('$$x$$ tail\n')).toMatchObject([
      {
        type: 'paragraph',
        children: [
          { type: 'mathInline', value: 'x' },
          { type: 'text', value: ' tail' },
        ],
      },
    ])
  })

  it('未闭合时保持块级数学并消费到文本末尾', () => {
    expect(blocks('$$\nunclosed')).toMatchObject([
      { type: 'mathBlock', value: 'unclosed', closed: true },
    ])
  })

  it('默认支持 \\[...\\] 同行、跨行、中断段落、退回段落与转义边界', () => {
    expect(blocks('\\[x + y\\]\n')).toMatchObject([
      { type: 'mathBlock', value: 'x + y', closed: true },
    ])
    expect(blocks('\\[\nx + y\n\\]\n')).toMatchObject([{ type: 'mathBlock', value: 'x + y' }])
    expect(blocks('para\n\\[\na\nb\n\\]\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'para' }] },
      { type: 'mathBlock', value: 'a\nb', closed: true },
    ])
    expect(blocks('\\[x\\] tail\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: '[x] tail' }] },
    ])
    expect(blocks('\\[\nunclosed')).toMatchObject([
      { type: 'mathBlock', value: 'unclosed', closed: true },
    ])
    // 偶数个反斜杠转义了最后一个反斜杠，\\] 不闭合；奇数个反斜杠时 \\\] 闭合。
    expect(blocks('\\[\na \\\\]\nb\n\\]\n')).toMatchObject([
      { type: 'mathBlock', value: 'a \\\\]\nb' },
    ])
    expect(blocks('\\[\na \\\\\\]\n')).toMatchObject([{ type: 'mathBlock', value: 'a \\\\' }])
  })
})

describe('原始 HTML 块', () => {
  it('透传 script/pre/style/textarea 类型块', () => {
    expect(blocks('<script>\nif (a < b) {}\n</script>\n')).toMatchObject([
      { type: 'htmlBlock', value: '<script>\nif (a < b) {}\n</script>\n', closed: true },
    ])
    expect(blocks('<STYLE>\na { color: red }\n</style>\n')).toMatchObject([
      { type: 'htmlBlock', value: '<STYLE>\na { color: red }\n</style>\n' },
    ])
  })

  it('透传注释、处理指令、声明与 CDATA', () => {
    expect(blocks('<!-- note\n\nstill -->\n')).toMatchObject([
      { type: 'htmlBlock', value: '<!-- note\n\nstill -->\n' },
    ])
    expect(blocks('<?php echo 1; ?>\n')).toMatchObject([
      { type: 'htmlBlock', value: '<?php echo 1; ?>\n' },
    ])
    expect(blocks('<!DOCTYPE html>\n')).toMatchObject([
      { type: 'htmlBlock', value: '<!DOCTYPE html>\n' },
    ])
    expect(blocks('<![CDATA[\nraw\n]]>\n')).toMatchObject([
      { type: 'htmlBlock', value: '<![CDATA[\nraw\n]]>\n' },
    ])
  })

  it('块级标签延续到空行，内部 Markdown 原样保留', () => {
    expect(blocks('<div class="x">\n**raw** <span>\n</div>\n\nparagraph\n')).toMatchObject([
      {
        type: 'htmlBlock',
        value: '<div class="x">\n**raw** <span>\n</div>\n',
        closed: true,
      },
      { type: 'paragraph', children: [{ type: 'text', value: 'paragraph' }] },
    ])
  })

  it('可中断段落并支持结束标签起始', () => {
    expect(blocks('text\n<pre>\na\n</pre>\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'text' }] },
      { type: 'htmlBlock', value: '<pre>\na\n</pre>\n' },
    ])
    expect(blocks('</div>\n')).toMatchObject([{ type: 'htmlBlock', value: '</div>\n' }])
  })
})

describe('行内原始 HTML', () => {
  it('透传行内标签与注释', () => {
    expect(inline('a <span class="x">b</span> <!-- c --> d')).toMatchObject([
      { type: 'text', value: 'a ' },
      { type: 'htmlInline', value: '<span class="x">', closed: true },
      { type: 'text', value: 'b' },
      { type: 'htmlInline', value: '</span>' },
      { type: 'text', value: ' ' },
      { type: 'htmlInline', value: '<!-- c -->' },
      { type: 'text', value: ' d' },
    ])
    expect(inline('<x a b=c d="e" f=\'g\'/>')).toMatchObject([
      { type: 'htmlInline', value: '<x a b=c d="e" f=\'g\'/>' },
    ])
    expect(inline('<?php ?> <!DOCTYPE html> <![CDATA[x]]>')).toMatchObject([
      { type: 'htmlInline', value: '<?php ?>' },
      { type: 'text', value: ' ' },
      { type: 'htmlInline', value: '<!DOCTYPE html>' },
      { type: 'text', value: ' ' },
      { type: 'htmlInline', value: '<![CDATA[x]]>' },
    ])
  })

  it('未闭合标签保持字面量，且不吞掉自动链接', () => {
    expect(inline('a <div')).toMatchObject([{ type: 'text', value: 'a <div' }])
    expect(inline('<https://example.com> <a@b.c>')).toMatchObject([
      { type: 'autolink', destination: 'https://example.com', value: 'https://example.com' },
      { type: 'text', value: ' ' },
      { type: 'autolink', destination: 'mailto:a@b.c', value: 'a@b.c' },
    ])
  })
})

describe('数学与 HTML 流式状态', () => {
  it('未闭合块级数学实时输出，闭合后同一节点翻转', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('$$\nx + y\n')
    const block = engine.nodes[0] as MathBlockNode
    expect(block).toMatchObject({ type: 'mathBlock', closed: false, value: 'x + y' })

    engine.write('$$\n')
    expect(engine.nodes[0]).toBe(block)
    expect(block.closed).toBe(true)
    expect(block.value).toBe('x + y')
    expect(engine.nodes).toHaveLength(1)
  })

  it('HTML 块中途分片保持同一节点，闭合后翻转', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('<!-- open')
    const block = engine.nodes[0] as HtmlBlockNode
    expect(block).toMatchObject({ type: 'htmlBlock', closed: false, value: '<!-- open' })

    engine.write(' -->\n')
    expect(engine.nodes[0]).toBe(block)
    expect(block.closed).toBe(true)
    expect(block.value).toBe('<!-- open -->\n')
  })

  it('块级标签类型在空行闭合后继续解析后续 Markdown', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('<div>\nraw\n')
    const block = engine.nodes[0] as HtmlBlockNode
    expect(block.closed).toBe(false)

    engine.write('\n# title\n')
    expect(engine.nodes[0]).toBe(block)
    expect(block.closed).toBe(true)
    expect(block.value).toBe('<div>\nraw\n')
    expect(engine.nodes[1]).toMatchObject({ type: 'heading', level: 1 })
  })

  it('未闭合 HTML 块在 end 后闭合同一节点', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('<script>\nopen')
    const block = engine.nodes[0] as HtmlBlockNode
    expect(block.closed).toBe(false)

    engine.end()
    expect(engine.nodes[0]).toBe(block)
    expect(block.closed).toBe(true)
    expect(block.value).toBe('<script>\nopen')
  })

  it('未闭合 \\[...\\] 块在流式写入与嵌套引用内闭合后保持同一节点', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('\\[\nx + y\n')
    const block = engine.nodes[0] as MathBlockNode
    expect(block).toMatchObject({ type: 'mathBlock', closed: false, value: 'x + y' })

    engine.write('\\')
    expect(block.closed).toBe(false)
    engine.write(']\n')
    expect(engine.nodes[0]).toBe(block)
    expect(block.closed).toBe(true)
    expect(block.value).toBe('x + y')

    const nested = createMarkdownEngine({ extensions })
    nested.write('> \\[\n> a + b\n')
    const quote = nested.nodes[0] as { children: MathBlockNode[] }
    const inner = quote.children[0]!
    expect(inner).toMatchObject({ type: 'mathBlock', closed: false, value: 'a + b' })
    nested.write('> \\]\n')
    expect(quote.children[0]).toBe(inner)
    expect(inner.closed).toBe(true)
    expect(inner.value).toBe('a + b')
  })
})

describe('数学与 HTML 分片一致性', () => {
  const documents = [
    [
      'Inline $x + y$ and $$a$$ and \\(u + v\\) math.',
      '',
      '$$',
      '\\int_0^1 x\\,dx',
      '$$',
      '',
      '\\[',
      '\\sum_{i=1}^n i = \\frac{n(n+1)}{2}',
      '\\]',
      '',
      '\\[single line\\]',
      '',
      '<script>',
      'if (a < b) {}',
      '</script>',
      '',
      '<div>',
      '**raw**',
      '</div>',
      '',
      'Text <span>inline</span> <!-- c --> end.',
      '',
    ].join('\n'),
    '$$\nunclosed math',
    '\\[\nunclosed bracket math',
    '<script>\nopen',
    '$$x$$\n\n<!-- c -->\n\n<div>\na\n\nb\n',
    'para\n<div>\nx\n</div>\n\n<!--\ncomment\n-->\n',
  ]
  const chunkSizes = [1, 2, 3, 4, 7, 16]

  it('固定 1/2/3/4/7/16 字符切分与 parseMarkdown 一致', () => {
    for (const source of documents) {
      const reference = normalize(oneShot(source))
      for (const size of chunkSizes) {
        expect(normalize(streamed(source, () => size))).toEqual(reference)
      }
    }
  })

  it('≥100 组固定种子随机切分与 parseMarkdown 一致', () => {
    for (const [documentIndex, source] of documents.entries()) {
      const reference = normalize(oneShot(source))
      for (let group = 0; group < 120; group++) {
        const random = createRandom(0x51ed270b ^ (documentIndex * 0x9e3779b1) ^ group)
        expect(normalize(streamed(source, () => 1 + Math.floor(random() * 9)))).toEqual(reference)
      }
    }
  })
})

describe('数学与 HTML 渲染分发', () => {
  it('默认兜底把原始内容交给 text 渲染函数', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: { text: (node) => node.value },
    })
    const nodes = parseMarkdown('$x$\n\n$$\ny\n$$\n\n<!-- c -->\n\ntext <b>c</b>\n', {
      extensions,
    })
    expect(renderer.render(nodes)).toEqual(['x', 'y', '<!-- c -->\n', 'text <b>c</b>'])
  })

  it('新节点类型可路由到渲染函数', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        paragraph: (node, context) => context.renderText(node.children),
        mathInline: (node) => `mathInline:${node.value}`,
        mathBlock: (node) => `mathBlock:${node.value}`,
        htmlInline: (node) => `htmlInline:${node.value}`,
        htmlBlock: (node) => `htmlBlock:${node.value}`,
        text: (node) => node.value,
      },
    })
    const nodes = parseMarkdown('$x$ <b>i</b>\n\n$$\ny\n$$\n\n<!-- c -->\n', { extensions })
    expect(renderer.render(nodes)).toEqual([
      'mathInline:x htmlInline:<b>ihtmlInline:</b>',
      'mathBlock:y',
      'htmlBlock:<!-- c -->\n',
    ])
  })

  it('Renderer<T> 按新节点类型收窄参数', () => {
    expectTypeOf<Parameters<Renderer<string>['mathInline']>[0]>().toEqualTypeOf<MathInlineNode>()
    expectTypeOf<Parameters<Renderer<string>['mathBlock']>[0]>().toEqualTypeOf<MathBlockNode>()
    expectTypeOf<Parameters<Renderer<string>['htmlInline']>[0]>().toEqualTypeOf<HtmlInlineNode>()
    expectTypeOf<Parameters<Renderer<string>['htmlBlock']>[0]>().toEqualTypeOf<HtmlBlockNode>()
  })
})

describe('可选扩展隔离', () => {
  it('未启用扩展时保持基础语法', () => {
    expect(parseBlocks('$$\nx\n$$\n').nodes).toMatchObject([{ type: 'paragraph' }])
    expect(parseBlocks('<div>\nx\n</div>\n').nodes).toMatchObject([{ type: 'paragraph' }])
    expect(parseInline('$x$ <b>y</b>', createContext())).toMatchObject([
      { type: 'text', value: '$x$ <b>y</b>' },
    ])
  })

  it('math() 与 html() 可分别启用', () => {
    expect(parseBlocks('$$\nx\n$$\n', { extensions: [math()] }).nodes).toMatchObject([
      { type: 'mathBlock', value: 'x' },
    ])
    expect(parseBlocks('$$\nx\n$$\n', { extensions: [html()] }).nodes).toMatchObject([
      { type: 'paragraph' },
    ])
    expect(parseBlocks('<div>\nx\n</div>\n', { extensions: [math()] }).nodes).toMatchObject([
      { type: 'paragraph' },
    ])
    expect(parseBlocks('<div>\nx\n</div>\n', { extensions: [html()] }).nodes).toMatchObject([
      { type: 'htmlBlock' },
    ])
  })

  it('math({ brackets: false }) 禁用 \\(...\\) 与 \\[...\\] 并保留 $ / $$', () => {
    const dollarOnly = [math({ brackets: false })]
    expect(parseInline('\\(x\\) $y$', createContext(null, dollarOnly))).toMatchObject([
      { type: 'text', value: '(x) ' },
      { type: 'mathInline', value: 'y' },
    ])
    expect(
      parseBlocks('\\[\nx\n\\]\n\n$$\ny\n$$\n', { extensions: dollarOnly }).nodes,
    ).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: '[\nx\n]' }] },
      { type: 'mathBlock', value: 'y' },
    ])
  })
})

function oneShot(source: string): readonly MarkdownNode[] {
  return parseMarkdown(source, { extensions })
}

function streamed(source: string, nextSize: () => number): readonly MarkdownNode[] {
  const engine = createMarkdownEngine({ extensions })
  let index = 0
  while (index < source.length) {
    const size = nextSize()
    engine.write(source.slice(index, index + size))
    index += size
  }
  engine.end()
  return engine.nodes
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

/** 32 位 LCG，固定种子保证随机切分可复现。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}
