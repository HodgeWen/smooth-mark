import { describe, expect, it } from 'vite-plus/test'
import { createMarkdownRenderer, parseMarkdown, type Renderer } from '../src/index'
import type { BlockNode, MarkdownNode } from '../src/index'
import { parseBlocks } from '../src/parser'

function blockNodes(source: string, closed = true): BlockNode[] {
  return parseBlocks(source, { closed }).nodes
}

function paragraph(value: string) {
  return { type: 'paragraph', children: [{ type: 'text', value }] }
}

const stringRenderer: Partial<Renderer<string>> = {
  blockquote: (node, context) => ['<quote>', ...context.render(node.children), '</quote>'],
  list: (node, context) => [
    node.ordered ? `<ol start="${node.start}">` : '<ul>',
    ...context.render(node.children),
    node.ordered ? '</ol>' : '</ul>',
  ],
  listItem: (node, context) => ['<li>', ...context.render(node.children), '</li>'],
  paragraph: (node, context) => context.render(node.children),
  heading: (node, context) => [`<h${node.level}>`, ...context.render(node.children)],
  codeBlock: (node) => [node.value],
  thematicBreak: () => ['---'],
  text: (node) => [node.value],
}

describe('引用块', () => {
  it('支持多层嵌套与引用内标题、段落、缩进代码', () => {
    const source = ['> ## Title', '>', '> intro', '>', '>     code'].join('\n')

    expect(blockNodes(source)).toMatchObject([
      {
        type: 'blockquote',
        closed: true,
        children: [
          { type: 'heading', level: 2, children: [{ type: 'text', value: 'Title' }] },
          paragraph('intro'),
          { type: 'codeBlock', fenced: false, value: 'code\n' },
        ],
      },
    ])
    expect(blockNodes('> > inner\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [
          {
            type: 'blockquote',
            children: [paragraph('inner')],
          },
        ],
      },
    ])
  })

  it('引用内可含列表与围栏代码，空引用产生空子节点', () => {
    expect(blockNodes('> 1. one\n> 2. two\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [
          {
            type: 'list',
            ordered: true,
            start: 1,
            tight: true,
            children: [
              { type: 'listItem', children: [paragraph('one')] },
              { type: 'listItem', children: [paragraph('two')] },
            ],
          },
        ],
      },
    ])
    expect(blockNodes('> ```ts\n> const a = 1\n> ```\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'codeBlock', fenced: true, info: 'ts', value: 'const a = 1\n' }],
      },
    ])
    expect(blockNodes('>\n>  \n> \n')).toMatchObject([
      { type: 'blockquote', closed: true, children: [] },
    ])
  })

  it('无标记行可作惰性续行，但不能续接标题或代码块', () => {
    expect(blockNodes('> foo\nbar\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('foo\nbar')] },
    ])
    expect(blockNodes('> # h\nfoo\n')).toMatchObject([
      { type: 'blockquote', children: [{ type: 'heading', level: 1 }] },
      paragraph('foo'),
    ])
    expect(blockNodes('>     code\nlazy\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'codeBlock', fenced: false, value: 'code\n' }],
      },
      paragraph('lazy'),
    ])
  })

  it('惰性续行中的 Setext 下划线按段落文本处理', () => {
    expect(blockNodes('> foo\nbar\n===\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('foo\nbar\n===')] },
    ])
    expect(blockNodes('> foo\n---\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('foo')] },
      { type: 'thematicBreak' },
    ])
    expect(blockNodes('> foo\n> ---\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'heading', level: 2, children: [{ type: 'text', value: 'foo' }] }],
      },
    ])
  })

  it('列表、标题与空行可终结引用', () => {
    expect(blockNodes('> foo\n- bar\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('foo')] },
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('bar')] }] },
    ])
    expect(blockNodes('> foo\n# h\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('foo')] },
      { type: 'heading', level: 1 },
    ])
    expect(blockNodes('> a\n\n> b\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('a')] },
      { type: 'blockquote', children: [paragraph('b')] },
    ])
  })

  it('流式状态下未完成的引用与内部段落保持未闭合', () => {
    const unfinished = blockNodes('> a\n', false)[0]
    expect(unfinished).toMatchObject({
      type: 'blockquote',
      closed: false,
      children: [{ type: 'paragraph', closed: false }],
    })
    expect(blockNodes('> a\n\n', false)[0]).toMatchObject({ type: 'blockquote', closed: true })
    expect(blockNodes('> a', false)[0]).toMatchObject({
      type: 'blockquote',
      closed: false,
      children: [{ type: 'paragraph', closed: false }],
    })
  })
})

describe('无序列表', () => {
  it('支持 - / + / * 三种标记，切换标记开始新列表', () => {
    expect(blockNodes('* a\n* b\n')).toMatchObject([
      {
        type: 'list',
        ordered: false,
        start: 1,
        tight: true,
        children: [
          { type: 'listItem', children: [paragraph('a')] },
          { type: 'listItem', children: [paragraph('b')] },
        ],
      },
    ])
    expect(blockNodes('- a\n+ b\n* c\n')).toMatchObject([
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('a')] }] },
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('b')] }] },
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('c')] }] },
    ])
  })

  it('递归嵌套子列表并按内容缩进剥离', () => {
    expect(blockNodes('- a\n  - b\n    - c\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [
              paragraph('a'),
              {
                type: 'list',
                children: [
                  {
                    type: 'listItem',
                    children: [
                      paragraph('b'),
                      {
                        type: 'list',
                        children: [{ type: 'listItem', children: [paragraph('c')] }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ])
    expect(blockNodes('-   foo\n    bar\n')).toMatchObject([
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('foo\nbar')] }] },
    ])
  })

  it('缩进不足的后续标记按同级项目处理', () => {
    expect(blockNodes('- a\n - b\n  - c\n   - d\n  - e\n')).toMatchObject([
      {
        type: 'list',
        tight: true,
        children: [
          { type: 'listItem', children: [paragraph('a')] },
          { type: 'listItem', children: [paragraph('b')] },
          { type: 'listItem', children: [paragraph('c')] },
          { type: 'listItem', children: [paragraph('d')] },
          { type: 'listItem', children: [paragraph('e')] },
        ],
      },
    ])
  })

  it('支持项目内多段、空项目与缩进代码', () => {
    expect(blockNodes('- a\n\n  b\n\n  c\n')).toMatchObject([
      {
        type: 'list',
        tight: false,
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), paragraph('b'), paragraph('c')],
          },
        ],
      },
    ])
    expect(blockNodes('* a\n*\n* b\n')).toMatchObject([
      {
        type: 'list',
        tight: true,
        children: [
          { type: 'listItem', children: [paragraph('a')] },
          { type: 'listItem', children: [] },
          { type: 'listItem', children: [paragraph('b')] },
        ],
      },
    ])
    expect(blockNodes('-     code\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [{ type: 'codeBlock', fenced: false, value: 'code\n' }],
          },
        ],
      },
    ])
  })

  it('空项目后紧跟空行时项目结束，仅同级标记可继续列表', () => {
    expect(blockNodes('-\n\n  foo\n')).toMatchObject([
      { type: 'list', children: [{ type: 'listItem', children: [] }] },
      paragraph('foo'),
    ])
    expect(blockNodes('-\n\n  - b\n')).toMatchObject([
      {
        type: 'list',
        tight: false,
        children: [
          { type: 'listItem', children: [] },
          { type: 'listItem', children: [paragraph('b')] },
        ],
      },
    ])
  })

  it('主题分隔线优先于列表项，项目内混用标记仍是列表项内容', () => {
    expect(blockNodes('- Foo\n- * * *\n')).toMatchObject([
      {
        type: 'list',
        children: [
          { type: 'listItem', children: [paragraph('Foo')] },
          { type: 'listItem', children: [{ type: 'thematicBreak' }] },
        ],
      },
    ])
    expect(blockNodes('- --- ---\n')).toMatchObject([{ type: 'thematicBreak' }])
    expect(blockNodes('- a\n-  ---\n')).toMatchObject([
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('a')] }] },
      { type: 'thematicBreak' },
    ])
  })
})

describe('有序列表', () => {
  it('保留起始编号并支持 . / ) 定界符', () => {
    expect(blockNodes('3. three\n4. four\n')).toMatchObject([
      {
        type: 'list',
        ordered: true,
        start: 3,
        tight: true,
        children: [
          { type: 'listItem', children: [paragraph('three')] },
          { type: 'listItem', children: [paragraph('four')] },
        ],
      },
    ])
    expect(blockNodes('2) two\n3) three\n')).toMatchObject([
      { type: 'list', ordered: true, start: 2 },
    ])
    expect(blockNodes('1. a\n2) b\n')).toMatchObject([
      { type: 'list', ordered: true, start: 1 },
      { type: 'list', ordered: true, start: 2 },
    ])
  })

  it('起始编号为 1 才能中断段落，列表标记跨级时开启新列表', () => {
    expect(blockNodes('text\n1. a\n')).toMatchObject([
      paragraph('text'),
      { type: 'list', ordered: true, start: 1, children: [{ type: 'listItem' }] },
    ])
    expect(blockNodes('text\n2. a\n')).toMatchObject([paragraph('text\n2. a')])
    expect(blockNodes('- a\n2. b\n')).toMatchObject([
      {
        type: 'list',
        ordered: false,
        children: [{ type: 'listItem', children: [paragraph('a')] }],
      },
      {
        type: 'list',
        ordered: true,
        start: 2,
        children: [{ type: 'listItem', children: [paragraph('b')] }],
      },
    ])
  })

  it('列表标记宽度决定嵌套所需缩进', () => {
    expect(blockNodes('10) foo\n    - bar\n')).toMatchObject([
      {
        type: 'list',
        ordered: true,
        start: 10,
        children: [
          {
            type: 'listItem',
            children: [
              paragraph('foo'),
              {
                type: 'list',
                ordered: false,
                children: [{ type: 'listItem', children: [paragraph('bar')] }],
              },
            ],
          },
        ],
      },
    ])
  })
})

describe('列表松紧判定', () => {
  it('项目间空行与项目内直接子块间空行都会使列表变松', () => {
    expect(blockNodes('- a\n- b\n')[0]).toMatchObject({ tight: true })
    expect(blockNodes('- a\n\n- b\n')[0]).toMatchObject({ tight: false })
    expect(blockNodes('- a\n\n  b\n')[0]).toMatchObject({ tight: false })
    expect(blockNodes('- a\n\n')[0]).toMatchObject({ tight: true })
  })

  it('嵌套列表自身的空行不会把外层列表标记为松', () => {
    expect(blockNodes('- a\n  - b\n\n  - c\n- d\n')).toMatchObject([
      {
        type: 'list',
        tight: true,
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), { type: 'list', tight: false }],
          },
          { type: 'listItem', children: [paragraph('d')] },
        ],
      },
    ])
  })

  it('子容器消费的空行仍参与外层直接子块间的松紧判定', () => {
    expect(blockNodes('- a\n  - b\n\n  c\n')).toMatchObject([
      {
        type: 'list',
        tight: false,
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), { type: 'list', tight: true }, paragraph('c')],
          },
        ],
      },
    ])
    expect(blockNodes('-     code\n\n  text\n')).toMatchObject([
      {
        type: 'list',
        tight: false,
        children: [
          {
            type: 'listItem',
            children: [{ type: 'codeBlock', fenced: false, value: 'code\n' }, paragraph('text')],
          },
        ],
      },
    ])
  })

  it('围栏代码块内的空行不作为列表分隔空行', () => {
    expect(blockNodes('- a\n  ```\n\n- b\n')).toMatchObject([
      {
        type: 'list',
        tight: true,
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), { type: 'codeBlock', fenced: true, value: '\n' }],
          },
          { type: 'listItem', children: [paragraph('b')] },
        ],
      },
    ])
    expect(blockNodes('- a\n  ```\n\n  c\n- b\n')[0]).toMatchObject({ tight: true })
  })

  it('围栏闭合后的空行仍作为列表分隔空行', () => {
    expect(blockNodes('- a\n  ```\n  x\n  ```\n\n- b\n')[0]).toMatchObject({
      tight: false,
    })
  })

  it('嵌套容器内的未闭合围栏同样吸收空行', () => {
    expect(blockNodes('- - ```\n\n- b\n')).toMatchObject([
      {
        type: 'list',
        tight: true,
        children: [
          {
            type: 'listItem',
            children: [
              {
                type: 'list',
                tight: true,
                children: [
                  {
                    type: 'listItem',
                    children: [{ type: 'codeBlock', fenced: true, value: '\n' }],
                  },
                ],
              },
            ],
          },
          { type: 'listItem', children: [paragraph('b')] },
        ],
      },
    ])
    expect(blockNodes('- a\n  - ```\n\n- b\n')[0]).toMatchObject({ tight: true })
    expect(blockNodes('> - - ```\n>\n> - b\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'list', tight: true }],
      },
    ])
  })

  it('块引用内的未闭合围栏不被未带 > 的空行延续', () => {
    const cases = [
      '- > ```\n\n- b\n',
      '- a\n  > ```\n\n- b\n',
      '- - > ```\n\n- b\n',
      '- > ```\n\t\n- b\n',
      '- > ```\n   \n- b\n',
    ]
    for (const source of cases) {
      expect(blockNodes(source)[0]).toMatchObject({ type: 'list', tight: false })
    }
    expect(blockNodes('> - > ```\n>\n> - b\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'list', tight: false }],
      },
    ])
  })

  it('带 > 标记的空行仍可延续引用内的围栏', () => {
    expect(blockNodes('- > ```\n  > \n  > x\n')).toMatchObject([
      {
        type: 'list',
        tight: true,
        children: [
          {
            type: 'listItem',
            children: [
              {
                type: 'blockquote',
                children: [{ type: 'codeBlock', fenced: true, value: '\nx\n' }],
              },
            ],
          },
        ],
      },
    ])
  })

  it('未闭合围栏的尾部空白行保留在代码内容中', () => {
    expect(blockNodes('- a\n  ```\n  x\n  ')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), { type: 'codeBlock', fenced: true, value: 'x\n\n' }],
          },
        ],
      },
    ])
    expect(blockNodes('- a\n  ```\n\t')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), { type: 'codeBlock', fenced: true, value: '\n' }],
          },
        ],
      },
    ])
  })
})

describe('容器前缀与制表符', () => {
  it('引用标记后的制表符按绝对列展开为内容缩进', () => {
    expect(blockNodes('> \tfoo\n')).toMatchObject([
      { type: 'blockquote', children: [paragraph('foo')] },
    ])
    expect(blockNodes('> \t\tfoo\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'codeBlock', fenced: false, value: '  foo\n' }],
      },
    ])
  })

  it('列表标记后的制表符决定内容缩进与续行归属', () => {
    expect(blockNodes('-\tfoo\n\n\tbar\n')).toMatchObject([
      {
        type: 'list',
        tight: false,
        children: [
          {
            type: 'listItem',
            children: [paragraph('foo'), paragraph('bar')],
          },
        ],
      },
    ])
    expect(blockNodes('-\tfoo\n    - bar\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [
              paragraph('foo'),
              {
                type: 'list',
                children: [{ type: 'listItem', children: [paragraph('bar')] }],
              },
            ],
          },
        ],
      },
    ])
  })

  it('制表符跨过内容缩进边界时保留剩余列', () => {
    expect(blockNodes('-\t\tfoo\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [{ type: 'codeBlock', fenced: false, value: '  foo\n' }],
          },
        ],
      },
    ])
    expect(blockNodes('>\t\tfoo\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'codeBlock', fenced: false, value: '  foo\n' }],
      },
    ])
  })

  it('引用剥离后列表标记后的制表符仍按文档绝对列计算', () => {
    expect(blockNodes('> -\tfoo\n>   - bar\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [
          {
            type: 'list',
            children: [
              {
                type: 'listItem',
                children: [
                  paragraph('foo'),
                  {
                    type: 'list',
                    children: [{ type: 'listItem', children: [paragraph('bar')] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ])
    expect(blockNodes('> -\tfoo\n>\n>   bar\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [
          {
            type: 'list',
            tight: false,
            children: [
              {
                type: 'listItem',
                children: [paragraph('foo'), paragraph('bar')],
              },
            ],
          },
        ],
      },
    ])
    expect(blockNodes('> -\tfoo\n>   > x\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [
          {
            type: 'list',
            children: [
              {
                type: 'listItem',
                children: [paragraph('foo'), { type: 'blockquote', children: [paragraph('x')] }],
              },
            ],
          },
        ],
      },
    ])
  })

  it('容器剥离跨越 tab 时保留代码内容中的原始制表符', () => {
    expect(blockNodes('-\t\t\tfoo\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [{ type: 'codeBlock', fenced: false, value: '  \tfoo\n' }],
          },
        ],
      },
    ])
    expect(blockNodes('-     \tfoo\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [{ type: 'codeBlock', fenced: false, value: '\tfoo\n' }],
          },
        ],
      },
    ])
  })

  it('围栏闭合行的 tab 缩进同样按绝对列判定', () => {
    expect(blockNodes('> ```\n> > bar\n> \t```\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [{ type: 'codeBlock', fenced: true, value: '> bar\n', closed: true }],
      },
    ])
  })
})

describe('列表与段落中断边界', () => {
  it('列表可中断段落，缩进内容与不能中断的有序标记仍属段落', () => {
    expect(blockNodes('para\n- item\n')).toMatchObject([
      paragraph('para'),
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('item')] }] },
    ])
    expect(blockNodes('para\n    cont\n')).toMatchObject([paragraph('para\ncont')])
    expect(blockNodes('- a\n  2. b\n')).toMatchObject([
      {
        type: 'list',
        children: [{ type: 'listItem', children: [paragraph('a\n2. b')] }],
      },
    ])
    expect(blockNodes('- a\n   1. b\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [paragraph('a'), { type: 'list', ordered: true, start: 1 }],
          },
        ],
      },
    ])
  })

  it('惰性续行保持段落文本，显式缩进仍可产生标题', () => {
    expect(blockNodes('- foo\nbar\n===\n')).toMatchObject([
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('foo\nbar\n===')] }] },
    ])
    expect(blockNodes('- foo\nbar\n  ===\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [
              { type: 'heading', level: 1, children: [{ type: 'text', value: 'foo\nbar' }] },
            ],
          },
        ],
      },
    ])
    expect(blockNodes('- foo\n# h\n')).toMatchObject([
      { type: 'list', children: [{ type: 'listItem', children: [paragraph('foo')] }] },
      { type: 'heading', level: 1 },
    ])
    expect(blockNodes('- foo\n    # h\n')).toMatchObject([
      {
        type: 'list',
        children: [
          {
            type: 'listItem',
            children: [paragraph('foo'), { type: 'heading', level: 1 }],
          },
        ],
      },
    ])
  })
})

describe('列表流式状态', () => {
  it('未结束的项目与段落保持未闭合，兄弟项目闭合', () => {
    const unfinished = blockNodes('- a\n', false)[0]
    expect(unfinished).toMatchObject({
      type: 'list',
      closed: false,
      children: [
        {
          type: 'listItem',
          closed: false,
          children: [{ type: 'paragraph', closed: false }],
        },
      ],
    })

    const twoItems = blockNodes('- a\n- b\n', false)[0]
    expect(twoItems).toMatchObject({
      type: 'list',
      closed: false,
      children: [
        { type: 'listItem', closed: true },
        {
          type: 'listItem',
          closed: false,
          children: [{ type: 'paragraph', closed: false }],
        },
      ],
    })
  })
})

describe('容器模型与引擎分发', () => {
  it('嵌套树中的节点 id 全局唯一', () => {
    const ids: number[] = []
    const walk = (nodes: readonly MarkdownNode[]) => {
      for (const node of nodes) {
        ids.push(node.id)
        if ('children' in node) walk(node.children)
      }
    }
    walk(blockNodes('> - a\n>   - b\n>\n> 1. c\n'))

    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('未提供容器渲染器时透传子节点，提供时可自定义输出', () => {
    const renderer = createMarkdownRenderer<string>({ renderer: stringRenderer })
    expect(renderer.render(parseMarkdown('> - a\n>   - b\n'))).toEqual([
      '<quote>',
      '<ul>',
      '<li>',
      'a',
      '<ul>',
      '<li>',
      'b',
      '</li>',
      '</ul>',
      '</li>',
      '</ul>',
      '</quote>',
    ])

    const headings = createMarkdownRenderer<string>({
      renderer: {
        blockquote: (node, context) => [
          `quote(${node.children.length})`,
          ...context.render(node.children),
        ],
        text: (node) => [node.value],
      },
    })
    expect(headings.render(parseMarkdown('> x\n>\n> y\n'))).toEqual(['quote(2)', 'x', 'y'])
  })
})
