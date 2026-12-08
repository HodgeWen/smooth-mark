import { describe, expect, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  createMarkdownRenderer,
  parseMarkdown,
  type Renderer,
} from '../src/index'
import { parseBlocks } from '../src/parser'

function blockNodes(source: string, closed = true) {
  return parseBlocks(source, { closed }).nodes
}

const stringRenderer: Partial<Renderer<string>> = {
  paragraph: (node, context) => context.render(node.children),
  heading: (node, context) => [`<h${node.level}>`, ...context.render(node.children)],
  codeBlock: (node) => [node.value],
  thematicBreak: () => ['---'],
  text: (node) => [node.value],
}

describe('ATX 标题', () => {
  it('解析 1–6 级标题并修剪闭合 #', () => {
    expect(blockNodes('# h1\n### h3 ###\n###### h6\n## ###\n')).toMatchObject([
      { type: 'heading', level: 1, closed: true, children: [{ type: 'text', value: 'h1' }] },
      { type: 'heading', level: 3, closed: true, children: [{ type: 'text', value: 'h3' }] },
      { type: 'heading', level: 6, closed: true, children: [{ type: 'text', value: 'h6' }] },
      { type: 'heading', level: 2, closed: true, children: [] },
    ])
  })

  it('拒绝缺少分隔空白、超过 6 级与 4 空格缩进的伪标题', () => {
    expect(blockNodes('#hashtag\n####### text\n\n    # code\n')).toMatchObject([
      {
        type: 'paragraph',
        closed: true,
        children: [{ type: 'text', value: '#hashtag\n####### text' }],
      },
      { type: 'codeBlock', fenced: false, value: '# code\n' },
    ])
  })

  it('闭合 # 仅在前面是空白时修剪', () => {
    expect(blockNodes('## foo#\n').at(0)).toMatchObject({
      type: 'heading',
      level: 2,
      children: [{ type: 'text', value: 'foo#' }],
    })
  })
})

describe('Setext 标题', () => {
  it('= 与 - 下划线生成 1 / 2 级标题', () => {
    expect(blockNodes('Title\n=====\n\nSub\n---\n')).toMatchObject([
      { type: 'heading', level: 1, children: [{ type: 'text', value: 'Title' }] },
      { type: 'heading', level: 2, children: [{ type: 'text', value: 'Sub' }] },
    ])
  })

  it('多行段落整体转为标题并修剪首尾空白', () => {
    expect(blockNodes('Multi\nline  \n===\n')).toMatchObject([
      { type: 'heading', level: 1, children: [{ type: 'text', value: 'Multi\nline' }] },
    ])
  })
})

describe('围栏代码块', () => {
  it('识别反引号/波浪线、info string 与内容', () => {
    const source = ['```ts title', 'const a = 1', '```', '', '~~~', 'tilde ` ok', '~~~'].join('\n')

    expect(blockNodes(source)).toMatchObject([
      {
        type: 'codeBlock',
        fenced: true,
        info: 'ts title',
        value: 'const a = 1\n',
        closed: true,
      },
      { type: 'codeBlock', fenced: true, info: '', value: 'tilde ` ok\n', closed: true },
    ])
  })

  it('空围栏代码块内容为空字符串', () => {
    expect(blockNodes(['```', '```'].join('\n'))).toMatchObject([
      { type: 'codeBlock', fenced: true, info: '', value: '', closed: true },
    ])
  })

  it('闭合围栏长度不足时继续作为代码内容', () => {
    const source = ['````', 'long', '```', 'still', '````'].join('\n')

    expect(blockNodes(source)).toMatchObject([
      { type: 'codeBlock', fenced: true, value: 'long\n```\nstill\n' },
    ])
  })

  it('未闭合围栏延续到文本末尾，流式中保持未闭合', () => {
    const source = ['```js', 'line1', '', 'line2'].join('\n')

    expect(blockNodes(source)).toMatchObject([
      { type: 'codeBlock', fenced: true, info: 'js', value: 'line1\n\nline2\n', closed: true },
    ])
    expect(blockNodes(source, false)[0]?.closed).toBe(false)
  })

  it('按开启围栏缩进剥离内容行缩进', () => {
    const source = ['  ```', '    x', '  ```'].join('\n')

    expect(blockNodes(source)).toMatchObject([{ type: 'codeBlock', fenced: true, value: '  x\n' }])
  })

  it('反引号 info string 含反引号时不构成围栏', () => {
    expect(blockNodes('```a`b\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: '```a`b' }] },
    ])
  })
})

describe('缩进代码块', () => {
  it('按 4 空格剥离并保留内部空行、丢弃尾部空行', () => {
    const source = '    alpha\n      beta\n\n    gamma\n\ntail\n'

    expect(blockNodes(source)).toMatchObject([
      {
        type: 'codeBlock',
        fenced: false,
        info: '',
        value: 'alpha\n  beta\n\ngamma\n',
        closed: true,
      },
      { type: 'paragraph', children: [{ type: 'text', value: 'tail' }] },
    ])
  })

  it('制表符缩进同样构成代码块', () => {
    expect(blockNodes('\tfoo\n')).toMatchObject([
      { type: 'codeBlock', fenced: false, value: 'foo\n' },
    ])
  })

  it('缩进代码不能中断段落', () => {
    expect(blockNodes('para\n    cont\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'para\ncont' }] },
    ])
  })
})

describe('段落与主题分隔线', () => {
  it('按空行聚合段落并保留内部换行', () => {
    expect(blockNodes('one\ntwo\n\nthree\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'one\ntwo' }] },
      { type: 'paragraph', children: [{ type: 'text', value: 'three' }] },
    ])
  })

  it('识别合法分隔线形式并拒绝不足与混用', () => {
    const source = ['***', '---', '___', '* * *', '- - -', '_ _ _', '--'].join('\n')

    expect(blockNodes(source)).toMatchObject([
      { type: 'thematicBreak' },
      { type: 'thematicBreak' },
      { type: 'thematicBreak' },
      { type: 'thematicBreak' },
      { type: 'thematicBreak' },
      { type: 'thematicBreak' },
      { type: 'paragraph', children: [{ type: 'text', value: '--' }] },
    ])
  })

  it('分隔线可中断段落，而 --- 紧跟段落时按 Setext 处理', () => {
    expect(blockNodes('para\n***\nafter\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'para' }] },
      { type: 'thematicBreak' },
      { type: 'paragraph', children: [{ type: 'text', value: 'after' }] },
    ])
    expect(blockNodes('para\n---\n')).toMatchObject([
      { type: 'heading', level: 2, children: [{ type: 'text', value: 'para' }] },
    ])
  })

  it('标题、代码块可中断段落', () => {
    expect(blockNodes('para\n# head\n```\ncode\n```\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'para' }] },
      { type: 'heading', level: 1, children: [{ type: 'text', value: 'head' }] },
      { type: 'codeBlock', fenced: true, value: 'code\n' },
    ])
  })
})

describe('链接引用定义', () => {
  it('收集标签、目标与标题，重复标签以首个为准', () => {
    const source = [
      '[ref]: https://example.com "Title"',
      '[dup]: /first',
      '[dup]: /second',
      '',
      'text [ref]',
    ].join('\n')
    const result = parseBlocks(source)

    expect(result.definitions).toEqual([
      { label: 'ref', destination: 'https://example.com', title: 'Title' },
      { label: 'dup', destination: '/first', title: null },
    ])
    expect(result.nodes).toMatchObject([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: 'text ' },
          {
            type: 'link',
            destination: 'https://example.com',
            title: 'Title',
            children: [{ type: 'text', value: 'ref' }],
          },
        ],
      },
    ])
  })

  it('目标与标题可另起一行', () => {
    const result = parseBlocks('[multi]:\n  /path\n  "Header"\n')

    expect(result.definitions).toEqual([{ label: 'multi', destination: '/path', title: 'Header' }])
    expect(result.nodes).toEqual([])
  })

  it('支持尖括号目标、括号标题与标签规范化', () => {
    const result = parseBlocks('[A  B]: <https://e.com/a b> (t)\n\n[ref]\n')

    expect(result.definitions).toEqual([
      { label: 'a b', destination: 'https://e.com/a b', title: 't' },
    ])
    expect(result.nodes).toMatchObject([{ type: 'paragraph' }])
  })

  it('非法定义保留为段落，定义不中断已有段落', () => {
    expect(parseBlocks('[a] : /url\n').definitions).toEqual([])
    expect(blockNodes('[a] : /url\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: '[a] : /url' }] },
    ])

    const midParagraph = parseBlocks('para\n[a]: /url\n')
    expect(midParagraph.definitions).toEqual([])
    expect(midParagraph.nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'para\n[a]: /url' }] },
    ])
  })

  it('定义后紧邻正文时正文另起段落', () => {
    const result = parseBlocks('[a]: /url\ntext\n')

    expect(result.definitions).toEqual([{ label: 'a', destination: '/url', title: null }])
    expect(result.nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'text' }] },
    ])
  })
})

describe('根块连续组合', () => {
  it('多类型块按顺序生成节点树', () => {
    const source = [
      '## Section',
      '',
      'Paragraph line',
      'continued',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '---',
      '',
      '    indented',
      '',
    ].join('\n')

    expect(blockNodes(source)).toMatchObject([
      { type: 'heading', level: 2, children: [{ type: 'text', value: 'Section' }] },
      {
        type: 'paragraph',
        children: [{ type: 'text', value: 'Paragraph line\ncontinued' }],
      },
      { type: 'codeBlock', info: 'ts', value: 'const x = 1\n' },
      { type: 'thematicBreak' },
      { type: 'codeBlock', fenced: false, value: 'indented\n' },
    ])
  })

  it('CRLF 换行与 LF 结果一致', () => {
    expect(blockNodes('# Title\r\n\r\npara\r\n')).toMatchObject([
      { type: 'heading', level: 1, children: [{ type: 'text', value: 'Title' }] },
      { type: 'paragraph', children: [{ type: 'text', value: 'para' }] },
    ])
  })
})

describe('流式末尾活跃块', () => {
  it('未结束的末尾单行块保持未闭合，换行后闭合', () => {
    expect(blockNodes('# Ti', false)[0]?.closed).toBe(false)
    expect(blockNodes('***', false)[0]?.closed).toBe(false)
    expect(blockNodes('Title\n===', false)[0]?.closed).toBe(false)

    expect(blockNodes('# Ti\n', false)[0]?.closed).toBe(true)
    expect(blockNodes('***\n', false)[0]?.closed).toBe(true)
    expect(blockNodes('Title\n===\n', false)[0]?.closed).toBe(true)
    expect(blockNodes('```\ncode\n```', false)[0]?.closed).toBe(false)
    expect(blockNodes('```\ncode\n```\n', false)[0]?.closed).toBe(true)
  })

  it('后续分片可改写未换行的标题与分隔线', () => {
    const engine = createMarkdownEngine<string>({ renderer: stringRenderer })
    engine.write('# Ti')
    expect(engine.nodes[0]).toMatchObject({ type: 'heading', closed: false })
    engine.write('tle')
    expect(engine.nodes[0]).toMatchObject({
      type: 'heading',
      closed: false,
      children: [{ type: 'text', value: 'Title' }],
    })

    engine.reset()
    engine.write('***')
    expect(engine.nodes[0]).toMatchObject({ type: 'thematicBreak', closed: false })
    engine.write('x')
    expect(engine.nodes[0]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'text', value: '***x' }],
    })
  })
})

describe('引擎接入根块扫描', () => {
  it('全量解析生成闭合块树并可按类型渲染', () => {
    const nodes = parseMarkdown('# Title\n\ntext\n\n```js\ncode\n```\n\n---\n')
    const renderer = createMarkdownRenderer<string>({ renderer: stringRenderer })

    expect(renderer.render(nodes)).toEqual(['<h1>', 'Title', 'text', 'code\n', '---'])
    expect(nodes.every((node) => node.closed)).toBe(true)
  })

  it('write 期间未闭合围栏保持 streaming，end 后闭合', () => {
    const engine = createMarkdownEngine<string>({ renderer: stringRenderer })
    engine.write('```\ncode')

    expect(engine.nodes[0]).toMatchObject({
      type: 'codeBlock',
      value: 'code\n',
      closed: false,
    })

    engine.end()
    expect(engine.nodes[0]).toMatchObject({ type: 'codeBlock', value: 'code\n', closed: true })
  })

  it('空行闭合段落，后续 write 产生新段落', () => {
    const engine = createMarkdownEngine<string>({ renderer: stringRenderer })
    engine.write('one')
    expect(engine.nodes[0]?.closed).toBe(false)

    engine.write('\n\n')
    expect(engine.nodes[0]?.closed).toBe(true)

    engine.write('two')
    expect(engine.nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'one' }] },
      { type: 'paragraph', children: [{ type: 'text', value: 'two' }], closed: false },
    ])
  })
})
