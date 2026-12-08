import { describe, expect, it } from 'vite-plus/test'
import { parseBlocks, parseInline, createContext } from '../src/parser'
import { createMarkdownRenderer, parseMarkdown, type Renderer } from '../src/index'

function inline(source: string, closed = true) {
  return parseInline(source, createContext(), { closed })
}

describe('强调与加粗', () => {
  it('解析 * / _ 的强调与 ** / __ 的加粗', () => {
    expect(inline('*foo*')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: 'foo' }] },
    ])
    expect(inline('_foo_')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: 'foo' }] },
    ])
    expect(inline('**foo**')).toMatchObject([
      { type: 'strong', children: [{ type: 'text', value: 'foo' }] },
    ])
    expect(inline('__foo__')).toMatchObject([
      { type: 'strong', children: [{ type: 'text', value: 'foo' }] },
    ])
  })

  it('连续定界符按先强后强调嵌套', () => {
    expect(inline('***foo***')).toMatchObject([
      {
        type: 'emphasis',
        children: [{ type: 'strong', children: [{ type: 'text', value: 'foo' }] }],
      },
    ])
    expect(inline('***foo**')).toMatchObject([
      { type: 'text', value: '*' },
      { type: 'strong', children: [{ type: 'text', value: 'foo' }] },
    ])
    expect(inline('**foo*')).toMatchObject([
      { type: 'text', value: '*' },
      { type: 'emphasis', children: [{ type: 'text', value: 'foo' }] },
    ])
    expect(inline('*foo**')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: 'foo' }] },
      { type: 'text', value: '*' },
    ])
  })

  it('支持嵌套并合并未匹配定界符为字面文本', () => {
    expect(inline('**foo *bar* baz**')).toMatchObject([
      {
        type: 'strong',
        children: [
          { type: 'text', value: 'foo ' },
          { type: 'emphasis', children: [{ type: 'text', value: 'bar' }] },
          { type: 'text', value: ' baz' },
        ],
      },
    ])
    expect(inline('*foo **bar** baz*')).toMatchObject([
      {
        type: 'emphasis',
        children: [
          { type: 'text', value: 'foo ' },
          { type: 'strong', children: [{ type: 'text', value: 'bar' }] },
          { type: 'text', value: ' baz' },
        ],
      },
    ])
    expect(inline('*a * b*')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: 'a * b' }] },
    ])
  })

  it('按左右侧判定处理空白、标点与词内下划线', () => {
    expect(inline('a * b')).toMatchObject([{ type: 'text', value: 'a * b' }])
    expect(inline('foo*bar*baz')).toMatchObject([
      { type: 'text', value: 'foo' },
      { type: 'emphasis', children: [{ type: 'text', value: 'bar' }] },
      { type: 'text', value: 'baz' },
    ])
    expect(inline('foo_bar_baz')).toMatchObject([{ type: 'text', value: 'foo_bar_baz' }])
    expect(inline('__foo__bar')).toMatchObject([{ type: 'text', value: '__foo__bar' }])
    expect(inline('_foo_bar_')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: 'foo_bar' }] },
    ])
    expect(inline('"*foo*"')).toMatchObject([
      { type: 'text', value: '"' },
      { type: 'emphasis', children: [{ type: 'text', value: 'foo' }] },
      { type: 'text', value: '"' },
    ])
  })

  it('Unicode 标点/符号与代理对按完整码点参与左右侧判定', () => {
    for (const source of ['a*©*b', 'a*™*b', 'a*→*b', 'a*€*b', 'a*❤*b', 'x*∑*y', 'a*😀*b']) {
      expect(inline(source)).toMatchObject([{ type: 'text', value: source }])
    }
    expect(inline('“*foo*”')).toMatchObject([
      { type: 'text', value: '“' },
      { type: 'emphasis', children: [{ type: 'text', value: 'foo' }] },
      { type: 'text', value: '”' },
    ])
    expect(inline('*©foo*')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: '©foo' }] },
    ])
    expect(inline('*😀*')).toMatchObject([
      { type: 'emphasis', children: [{ type: 'text', value: '😀' }] },
    ])
  })

  it('未闭合或成对失败的定界符原样保留', () => {
    expect(inline('**foo')).toMatchObject([{ type: 'text', value: '**foo' }])
    expect(inline('foo*')).toMatchObject([{ type: 'text', value: 'foo*' }])
    expect(inline('\\*foo\\*')).toMatchObject([{ type: 'text', value: '*foo*' }])
  })
})

describe('行内代码', () => {
  it('按反引号串长度配对并处理首尾空格', () => {
    expect(inline('`foo`')).toMatchObject([{ type: 'codeSpan', value: 'foo' }])
    expect(inline('`` foo ` bar ``')).toMatchObject([{ type: 'codeSpan', value: 'foo ` bar' }])
    expect(inline('`  foo  `')).toMatchObject([{ type: 'codeSpan', value: ' foo ' }])
    expect(inline('`   `')).toMatchObject([{ type: 'codeSpan', value: '   ' }])
    expect(inline('`` ` ``')).toMatchObject([{ type: 'codeSpan', value: '`' }])
    expect(inline('``foo`bar``')).toMatchObject([{ type: 'codeSpan', value: 'foo`bar' }])
  })

  it('换行转为空格，内容不做转义与实体解码', () => {
    expect(inline('`a\nb`')).toMatchObject([{ type: 'codeSpan', value: 'a b' }])
    expect(inline('`\\* &amp;`')).toMatchObject([{ type: 'codeSpan', value: '\\* &amp;' }])
  })

  it('未匹配的反引号串按字面文本保留', () => {
    expect(inline('`foo')).toMatchObject([{ type: 'text', value: '`foo' }])
    expect(inline('`foo``')).toMatchObject([{ type: 'text', value: '`foo``' }])
    expect(inline('``foo`')).toMatchObject([{ type: 'text', value: '``foo`' }])
  })
})

describe('反斜杠转义', () => {
  it('转义 ASCII 标点并保留其他反斜杠', () => {
    expect(inline('\\*not emphasis\\*')).toMatchObject([{ type: 'text', value: '*not emphasis*' }])
    expect(inline('\\[x\\]')).toMatchObject([{ type: 'text', value: '[x]' }])
    expect(inline('\\\\')).toMatchObject([{ type: 'text', value: '\\' }])
    expect(inline('\\a')).toMatchObject([{ type: 'text', value: '\\a' }])
    expect(inline('\\&amp;')).toMatchObject([{ type: 'text', value: '&amp;' }])
  })

  it('文本节点按相邻关系合并', () => {
    expect(inline('a\\*b&amp;c')).toMatchObject([{ type: 'text', value: 'a*b&c' }])
  })
})

describe('硬换行与软换行', () => {
  it('两个及以上空格或行尾反斜杠产生硬换行', () => {
    expect(inline('foo  \nbar')).toMatchObject([
      { type: 'text', value: 'foo' },
      { type: 'break' },
      { type: 'text', value: 'bar' },
    ])
    expect(inline('foo\\\nbar')).toMatchObject([
      { type: 'text', value: 'foo' },
      { type: 'break' },
      { type: 'text', value: 'bar' },
    ])
    expect(inline('foo   \nbar')).toMatchObject([
      { type: 'text', value: 'foo' },
      { type: 'break' },
      { type: 'text', value: 'bar' },
    ])
  })

  it('单个空格或普通换行产生保留 \\n 的软换行', () => {
    expect(inline('foo \nbar')).toMatchObject([{ type: 'text', value: 'foo\nbar' }])
    expect(inline('foo\nbar')).toMatchObject([{ type: 'text', value: 'foo\nbar' }])
  })

  it('块尾空白被修剪，硬换行可出现在强调内部', () => {
    expect(inline('foo  ')).toMatchObject([{ type: 'text', value: 'foo' }])
    expect(inline('foo\\')).toMatchObject([{ type: 'text', value: 'foo\\' }])
    expect(inline('**a  \nb**')).toMatchObject([
      {
        type: 'strong',
        children: [{ type: 'text', value: 'a' }, { type: 'break' }, { type: 'text', value: 'b' }],
      },
    ])
  })
})

describe('实体', () => {
  it('解码内置高频命名实体与数字字符引用', () => {
    expect(inline('&amp; &lt; &gt; &quot; &apos;')).toMatchObject([
      { type: 'text', value: '& < > " \'' },
    ])
    expect(inline('&nbsp;&hellip;&mdash;&copy;&times;')).toMatchObject([
      { type: 'text', value: '\u00a0\u2026\u2014\u00a9\u00d7' },
    ])
    expect(inline('&#65;&#x41;&#x1F600;')).toMatchObject([{ type: 'text', value: 'AA\u{1f600}' }])
  })

  it('非法数字引用替换为 U+FFFD，未知或不完整实体原样保留', () => {
    expect(inline('&#0;&#xD800;&#x110000;')).toMatchObject([
      { type: 'text', value: '\ufffd\ufffd\ufffd' },
    ])
    expect(inline('&unknown; &madeup;')).toMatchObject([
      { type: 'text', value: '&unknown; &madeup;' },
    ])
    expect(inline('&amp &#; &#x;')).toMatchObject([{ type: 'text', value: '&amp &#; &#x;' }])
  })

  it('内置表未命中时调用 decodeEntity 钩子', () => {
    const context = createContext((name) => (name === 'custom' ? 'X' : null))
    expect(parseInline('&custom; &other; &amp;', context)).toMatchObject([
      { type: 'text', value: 'X &other; &' },
    ])
  })

  it('实体解码出的空白保留，只修剪源码字面尾部空白', () => {
    expect(parseBlocks('a&#32;').nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'a ' }] },
    ])
    expect(parseBlocks('a&#9;').nodes).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'a\t' }] },
    ])
    expect(inline('&#32;&#32;')).toMatchObject([{ type: 'text', value: '  ' }])
    expect(inline('a&#32; ')).toMatchObject([{ type: 'text', value: 'a ' }])
    expect(inline('a &#32;')).toMatchObject([{ type: 'text', value: 'a  ' }])
  })
})

describe('块级接入与闭合状态', () => {
  it('段落与标题的子节点走行内解析', () => {
    expect(parseBlocks('a **b** c\n').nodes).toMatchObject([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: 'a ' },
          { type: 'strong', children: [{ type: 'text', value: 'b' }] },
          { type: 'text', value: ' c' },
        ],
      },
    ])
    expect(parseBlocks('# *em* `code`\n').nodes).toMatchObject([
      {
        type: 'heading',
        level: 1,
        children: [
          { type: 'emphasis', children: [{ type: 'text', value: 'em' }] },
          { type: 'text', value: ' ' },
          { type: 'codeSpan', value: 'code' },
        ],
      },
    ])
  })

  it('行内节点继承所属块的闭合状态', () => {
    const open = inline('**a**', false)
    expect(open[0]).toMatchObject({ type: 'strong', closed: false })
    expect(inline('a', false)).toMatchObject([{ type: 'text', closed: false }])
  })

  it('引擎渲染分发覆盖新增行内节点，并透传 decodeEntity 选项', () => {
    const renderer: Partial<Renderer<string>> = {
      paragraph: (node, context) => context.render(node.children),
      emphasis: (node, context) => ['<em>', ...context.render(node.children), '</em>'],
      strong: (node, context) => ['<strong>', ...context.render(node.children), '</strong>'],
      codeSpan: (node) => [`<code>${node.value}</code>`],
      text: (node) => [node.value],
    }
    const nodes = parseMarkdown('**a** *b* `c` &custom;', { decodeEntity: () => 'Y' })
    const shared = createMarkdownRenderer<string>({ renderer })

    expect(shared.render(nodes)).toEqual([
      '<strong>',
      'a',
      '</strong>',
      ' ',
      '<em>',
      'b',
      '</em>',
      ' ',
      '<code>c</code>',
      ' Y',
    ])
  })
})
