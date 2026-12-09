import { describe, expect, it } from 'vite-plus/test'
import { createMarkdownRenderer, parseMarkdown, type Renderer } from '../src/index'
import { createContext, parseBlocks, parseInline } from '../src/parser'

function inline(source: string, closed = true) {
  return parseInline(source, createContext(), { closed })
}

function paragraphChildren(source: string) {
  const block = parseBlocks(source).nodes[0]
  expect(block?.type).toBe('paragraph')
  return block.type === 'paragraph' ? block.children : []
}

describe('行内链接', () => {
  it('解析目标与双引号/单引号/括号标题', () => {
    expect(inline('[link](/uri)')).toMatchObject([
      {
        type: 'link',
        destination: '/uri',
        title: null,
        children: [{ type: 'text', value: 'link' }],
      },
    ])
    expect(inline('[link](/uri "title")')).toMatchObject([
      { type: 'link', destination: '/uri', title: 'title' },
    ])
    expect(inline("[link](/uri 'title')")).toMatchObject([
      { type: 'link', destination: '/uri', title: 'title' },
    ])
    expect(inline('[link](/uri (title))')).toMatchObject([
      { type: 'link', destination: '/uri', title: 'title' },
    ])
  })

  it('支持尖括号目标、空目标、空白与平衡括号', () => {
    expect(inline('[a](<foo bar> "t")')).toMatchObject([
      { type: 'link', destination: 'foo bar', title: 't' },
    ])
    expect(inline('[a](<>)')).toMatchObject([{ type: 'link', destination: '', title: null }])
    expect(inline('[a]()')).toMatchObject([{ type: 'link', destination: '', title: null }])
    expect(inline('[a](  /uri  "t"  )')).toMatchObject([
      { type: 'link', destination: '/uri', title: 't' },
    ])
    expect(inline('[a](foo(and(bar)))')).toMatchObject([
      { type: 'link', destination: 'foo(and(bar))' },
    ])
    expect(inline('[a](foo\\(bar\\))')).toMatchObject([{ type: 'link', destination: 'foo(bar)' }])
    expect(inline('[a](<foo\\>bar>)')).toMatchObject([{ type: 'link', destination: 'foo>bar' }])
    expect(inline('[a](/u "t\\"x")')).toMatchObject([{ type: 'link', title: 't"x' }])
    expect(inline('[a](/x?a=1&amp;b=2 "&copy;")')).toMatchObject([
      { type: 'link', destination: '/x?a=1&b=2', title: '\u00a9' },
    ])
    expect(inline('[a](\\&amp;)')).toMatchObject([{ type: 'link', destination: '&amp;' }])
  })

  it('链接文本保留行内结构并支持平衡方括号与跨行', () => {
    expect(inline('[*em* `code`](/uri)')).toMatchObject([
      {
        type: 'link',
        children: [
          { type: 'emphasis', children: [{ type: 'text', value: 'em' }] },
          { type: 'text', value: ' ' },
          { type: 'codeSpan', value: 'code' },
        ],
      },
    ])
    expect(inline('[foo [bar] baz](/uri)')).toMatchObject([
      { type: 'link', children: [{ type: 'text', value: 'foo [bar] baz' }] },
    ])
    expect(inline('[foo\nbar](/uri)')).toMatchObject([
      { type: 'link', children: [{ type: 'text', value: 'foo\nbar' }] },
    ])
    expect(inline('[a `]` b](/uri)')).toMatchObject([
      {
        type: 'link',
        children: [
          { type: 'text', value: 'a ' },
          { type: 'codeSpan', value: ']' },
          { type: 'text', value: ' b' },
        ],
      },
    ])
  })

  it('链接文本内嵌套链接时内层优先，外层按字面保留', () => {
    expect(inline('[foo [bar](/inner)](/outer)')).toMatchObject([
      { type: 'text', value: '[foo ' },
      { type: 'link', destination: '/inner', children: [{ type: 'text', value: 'bar' }] },
      { type: 'text', value: '](/outer)' },
    ])
    expect(inline('[![see [d](/d)](/img)](/outer)')).toMatchObject([
      { type: 'text', value: '[' },
      {
        type: 'image',
        destination: '/img',
        children: [
          { type: 'text', value: 'see ' },
          { type: 'link', destination: '/d' },
        ],
      },
      { type: 'text', value: '](/outer)' },
    ])
  })

  it('不合法构造按字面文本保留', () => {
    for (const source of [
      '[a](/u',
      '[a](foo(bar)',
      '[a](<foo bar)',
      '[a](<foo\nbar>)',
      '[a](foo bar)',
      '[a](/u "t)',
    ]) {
      expect(inline(source)).toMatchObject([{ type: 'text', value: source }])
    }
  })
})

describe('图片', () => {
  it('解析目标与标题，alt 保留行内结构', () => {
    expect(inline('![alt](/img "t")')).toMatchObject([
      {
        type: 'image',
        destination: '/img',
        title: 't',
        children: [{ type: 'text', value: 'alt' }],
      },
    ])
    expect(inline('![*em* `code`](/img)')).toMatchObject([
      {
        type: 'image',
        children: [
          { type: 'emphasis', children: [{ type: 'text', value: 'em' }] },
          { type: 'text', value: ' ' },
          { type: 'codeSpan', value: 'code' },
        ],
      },
    ])
  })

  it('允许图片嵌套在链接中，alt 内允许链接', () => {
    expect(inline('[![alt](/img)](/url)')).toMatchObject([
      {
        type: 'link',
        destination: '/url',
        children: [{ type: 'image', destination: '/img' }],
      },
    ])
    expect(inline('![see [detail](/d)](/img)')).toMatchObject([
      {
        type: 'image',
        children: [
          { type: 'text', value: 'see ' },
          { type: 'link', destination: '/d' },
        ],
      },
    ])
  })

  it('不合法图片按字面保留，不拆成感叹号与链接', () => {
    expect(inline('![alt]')).toMatchObject([{ type: 'text', value: '![alt]' }])
    expect(inline('![alt](/img')).toMatchObject([{ type: 'text', value: '![alt](/img' }])
  })
})

describe('引用式链接', () => {
  it('解析完整、折叠与快捷引用，并保留链接文本结构', () => {
    const source = [
      '[ref]: /url "t"',
      '[*collapsed*]: /url2 "t2"',
      '',
      '[display][ref] [*collapsed*][] [ref]',
    ].join('\n')
    expect(paragraphChildren(source)).toMatchObject([
      {
        type: 'link',
        destination: '/url',
        title: 't',
        children: [{ type: 'text', value: 'display' }],
      },
      { type: 'text', value: ' ' },
      {
        type: 'link',
        destination: '/url2',
        title: 't2',
        children: [{ type: 'emphasis', children: [{ type: 'text', value: 'collapsed' }] }],
      },
      { type: 'text', value: ' ' },
      { type: 'link', destination: '/url', title: 't', children: [{ type: 'text', value: 'ref' }] },
    ])
  })

  it('引用标签不区分大小写并折叠空白，反斜杠按原文匹配', () => {
    const source = ['[foo  bar]: /url', '', '[x][FOO BAR] [Foo\nBar]'].join('\n')
    expect(paragraphChildren(source)).toMatchObject([
      { type: 'link', destination: '/url', children: [{ type: 'text', value: 'x' }] },
      { type: 'text', value: ' ' },
      { type: 'link', destination: '/url', children: [{ type: 'text', value: 'Foo\nBar' }] },
    ])
    expect(paragraphChildren('[foo\\*baz]: /u2\n\n[x][foo\\*baz]')).toMatchObject([
      { type: 'link', destination: '/u2', children: [{ type: 'text', value: 'x' }] },
    ])
  })

  it('标签规范化基于原文：不反转义且做 Unicode case fold', () => {
    expect(paragraphChildren('[foo!]: /url\n\n[bar][foo\\!]')).toMatchObject([
      { type: 'text', value: '[bar][foo!]' },
    ])
    expect(paragraphChildren('[\\!]: /u\n\n[!]')).toMatchObject([{ type: 'text', value: '[!]' }])
    expect(paragraphChildren('[ΑΓΩ]: /φου\n\n[αγω]')).toMatchObject([
      { type: 'link', destination: '/φου', children: [{ type: 'text', value: 'αγω' }] },
    ])
    expect(paragraphChildren('[ẞ]: /url\n\n[SS]')).toMatchObject([
      { type: 'link', destination: '/url', children: [{ type: 'text', value: 'SS' }] },
    ])
  })

  it('引用定义缺失时按字面保留，内部行内结构仍可解析', () => {
    expect(inline('[missing]')).toMatchObject([{ type: 'text', value: '[missing]' }])
    expect(inline('[foo *bar*]')).toMatchObject([
      { type: 'text', value: '[foo ' },
      { type: 'emphasis', children: [{ type: 'text', value: 'bar' }] },
      { type: 'text', value: ']' },
    ])
    expect(paragraphChildren('[foo][bar]')).toMatchObject([{ type: 'text', value: '[foo][bar]' }])
  })

  it('重复定义保留首次登记的目标', () => {
    const source = ['[dup]: /one', '[dup]: /two', '', '[dup]'].join('\n')
    expect(paragraphChildren(source)).toMatchObject([
      { type: 'link', destination: '/one', children: [{ type: 'text', value: 'dup' }] },
    ])
  })

  it('定义的目标与标题同样处理转义与实体引用', () => {
    const source = ['[ent]: /x?a=1&amp;b=2 "&copy;"', '', '[ent]'].join('\n')
    expect(paragraphChildren(source)).toMatchObject([
      { type: 'link', destination: '/x?a=1&b=2', title: '\u00a9' },
    ])
  })

  it('定义标签允许跨行，目标与标题续行缩进不受限制', () => {
    expect(parseBlocks('[\nfoo\n]: /url\nbar').nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'bar' }] },
    ])

    const source = ['   [foo]: ', '      /url  ', "           'the title'  ", '', '[foo]'].join(
      '\n',
    )
    expect(paragraphChildren(source)).toMatchObject([
      {
        type: 'link',
        destination: '/url',
        title: 'the title',
        children: [{ type: 'text', value: 'foo' }],
      },
    ])
  })

  it('空白标签与不平衡裸目标不登记为定义', () => {
    expect(parseBlocks('[ ]: /url\n').nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: '[ ]: /url' }] },
    ])
    for (const source of ['[foo]: /url(bad\n', '[foo]: /url)bad\n']) {
      expect(parseBlocks(source).nodes).toMatchObject([
        { type: 'paragraph', children: [{ type: 'text', value: source.trimEnd() }] },
      ])
    }
    expect(parseBlocks('[foo]: /url(and(bar))\n\n[foo]')).toMatchObject({
      definitions: [{ label: 'foo', destination: '/url(and(bar))', title: null }],
      nodes: [{ type: 'paragraph', children: [{ type: 'link', destination: '/url(and(bar))' }] }],
    })
  })

  it('只解析前文已登记的引用定义，文末定义不回溯', () => {
    expect(paragraphChildren('[foo]: /url\n\n[foo]')).toMatchObject([
      { type: 'link', destination: '/url' },
    ])
    expect(paragraphChildren('[foo]\n\n[foo]: /url')).toMatchObject([
      { type: 'text', value: '[foo]' },
    ])
    expect(paragraphChildren('[foo][bar]\n\n[bar]: /url')).toMatchObject([
      { type: 'text', value: '[foo][bar]' },
    ])
  })

  it('前文容器内登记的定义对后续根级文本可见', () => {
    expect(parseBlocks('> [foo]: /url\n\n[foo]').nodes[1]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'link', destination: '/url' }],
    })
    expect(parseBlocks('[foo]\n\n> [foo]: /url').nodes[0]).toMatchObject({
      type: 'paragraph',
      children: [{ type: 'text', value: '[foo]' }],
    })
  })

  it('图片同样支持引用形式', () => {
    expect(paragraphChildren('[img]: /pic "t"\n\n![alt][img]')).toMatchObject([
      {
        type: 'image',
        destination: '/pic',
        title: 't',
        children: [{ type: 'text', value: 'alt' }],
      },
    ])
    expect(paragraphChildren('[alt]: /pic\n\n![alt]')).toMatchObject([
      { type: 'image', destination: '/pic' },
    ])
  })
})

describe('自动链接', () => {
  it('解析 URI 与邮箱自动链接', () => {
    expect(inline('<http://example.com/a?b=c>')).toMatchObject([
      {
        type: 'autolink',
        destination: 'http://example.com/a?b=c',
        value: 'http://example.com/a?b=c',
      },
    ])
    expect(inline('<mailto:foo@example.com>')).toMatchObject([
      { type: 'autolink', destination: 'mailto:foo@example.com' },
    ])
    expect(inline('<foo@example.com>')).toMatchObject([
      { type: 'autolink', destination: 'mailto:foo@example.com', value: 'foo@example.com' },
    ])
    expect(inline('<foo+special@Bar.baz-bar0.com>')).toMatchObject([
      { type: 'autolink', destination: 'mailto:foo+special@Bar.baz-bar0.com' },
    ])
  })

  it('不满足 scheme 或邮箱模式时按字面保留', () => {
    for (const source of [
      '<foo>',
      '<a:b>',
      '<http://foo bar>',
      '<http://foo<bar>',
      '<foo@bar@baz.com>',
      '<foo bar@baz.com>',
    ]) {
      expect(inline(source)).toMatchObject([{ type: 'text', value: source }])
    }
  })

  it('邮箱本地部分边界字符：`=` `?` 合法，`"` `(` `,` 非法', () => {
    expect(inline('<foo=bar@example.com>')).toMatchObject([
      {
        type: 'autolink',
        destination: 'mailto:foo=bar@example.com',
        value: 'foo=bar@example.com',
      },
    ])
    expect(inline('<a=b@example.com>')).toMatchObject([
      { type: 'autolink', destination: 'mailto:a=b@example.com' },
    ])
    expect(inline('<foo?bar@example.com>')).toMatchObject([
      {
        type: 'autolink',
        destination: 'mailto:foo?bar@example.com',
        value: 'foo?bar@example.com',
      },
    ])
    for (const source of [
      '<foo"bar@example.com>',
      '<foo(bar@example.com>',
      '<foo,bar@example.com>',
    ]) {
      expect(inline(source)).toMatchObject([{ type: 'text', value: source }])
    }
    expect(inline('<foo=bar@example.com')).toMatchObject([
      { type: 'text', value: '<foo=bar@example.com' },
    ])
  })

  it('自动链接可出现在强调与链接文本中', () => {
    expect(inline('*<http://a>*')).toMatchObject([
      {
        type: 'emphasis',
        children: [{ type: 'autolink', destination: 'http://a' }],
      },
    ])
    expect(inline('[<http://a>](/u)')).toMatchObject([
      {
        type: 'link',
        destination: '/u',
        children: [{ type: 'autolink', destination: 'http://a' }],
      },
    ])
  })
})

describe('闭合状态与渲染分发', () => {
  it('链接、图片与自动链接继承所属块的闭合状态', () => {
    expect(inline('[a](/u)', false)).toMatchObject([
      { type: 'link', closed: false, children: [{ type: 'text', closed: false }] },
    ])
    expect(inline('![a](/u)', false)).toMatchObject([{ type: 'image', closed: false }])
    expect(inline('<http://a>', false)).toMatchObject([{ type: 'autolink', closed: false }])
  })

  it('引擎渲染分发覆盖链接、图片与自动链接', () => {
    const renderer: Partial<Renderer<string>> = {
      paragraph: (node, context) => context.render(node.children),
      text: (node) => [node.value],
      link: (node, context) => [
        '<a href="',
        node.destination,
        '">',
        ...context.render(node.children),
        '</a>',
      ],
      image: (node, context) => [
        '<img alt="',
        ...context.render(node.children),
        '" src="',
        node.destination,
        '">',
      ],
      autolink: (node) => ['<a href="', node.destination, '">', node.value, '</a>'],
    }
    const nodes = parseMarkdown('[site](https://a) ![alt](/i) <https://b>')
    const shared = createMarkdownRenderer<string>({ renderer })

    expect(shared.render(nodes)).toEqual([
      '<a href="',
      'https://a',
      '">',
      'site',
      '</a>',
      ' ',
      '<img alt="',
      'alt',
      '" src="',
      '/i',
      '">',
      ' ',
      '<a href="',
      'https://b',
      '">',
      'https://b',
      '</a>',
    ])
  })
})
