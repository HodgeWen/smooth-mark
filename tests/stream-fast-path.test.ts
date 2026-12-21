import { describe, expect, it } from 'vite-plus/test'
import { parseBlocks } from '../src/parser'
import type { ParserExtension } from '../src/parser'
import {
  container,
  createMarkdownEngine,
  gfm,
  html,
  math,
  parseMarkdown,
  type HeadingNode,
  type MarkdownNode,
} from '../src/index'
import { readStreamStats } from '../src/stream'

describe('纯文本追加快路径', () => {
  it('空格分片按最终源码补回，不重复也不提前写入节点', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.write('hello')
    expect(engine.render()).toEqual(['hello'])

    engine.write(' ')
    expect(engine.render()).toEqual(['hello'])

    engine.write('world')
    expect(engine.render()).toEqual(['hello world'])

    engine.write(' ')
    engine.write('again')
    expect(engine.render()).toEqual(['hello world again'])

    engine.end()
    expect(engine.render()).toEqual(['hello world again'])
  })

  it('标题的纯文本追加保持同一节点与内容', () => {
    const engine = createMarkdownEngine()
    engine.write('## Ti')
    const heading = engine.nodes[0] as HeadingNode
    engine.write('tle')

    expect(engine.nodes[0]).toBe(heading)
    expect(heading.children[0]).toMatchObject({ type: 'text', value: 'Title' })
  })

  it('GFM 自动链接前缀退回完整解析', () => {
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    engine.write('see www.')
    engine.write('example')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown('see www.example', { extensions: [gfm()] })),
    )
    expect(collectTypes(engine.nodes)).toContain('autolink')
  })

  it('未完成的引用定义不会被当作段落实时追加', () => {
    const engine = createMarkdownEngine()
    engine.write('[a]: /ur')
    engine.write('l')
    engine.end()

    expect(engine.nodes).toEqual([])
  })

  it('表格最后一个单元格的纯文本追加保持结构', () => {
    const engine = createMarkdownEngine<string>({
      extensions: [gfm()],
      renderer: { text: (node) => [node.value] },
    })
    engine.write('| a | b |\n| --- | --- |\n| c')
    engine.write('d')

    expect(engine.render()).toEqual(['a', 'b', 'cd'])

    engine.end()
    expect(engine.render()).toEqual(['a', 'b', 'cd'])
  })

  it('表格行尾竖线后的追加退回完整解析并产生新单元格', () => {
    const engine = createMarkdownEngine<string>({
      extensions: [gfm()],
      renderer: { text: (node) => [node.value] },
    })
    engine.write('| a | b |\n| --- | --- |\n| c |')
    engine.write('d')

    expect(engine.render()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('嵌套表格退回完整解析且结果一致', () => {
    const source = '> | a | b |\n> | --- | --- |\n> | c'
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    engine.write(source)
    engine.write('d')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(`${source}d`, { extensions: [gfm()] })),
    )
  })

  it('段落内换行符仍走完整解析', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.write('one')
    engine.write('\ntwo')

    expect(engine.render()).toEqual(['one\ntwo'])
    expect(engine.nodes[0]).toMatchObject({ type: 'paragraph' })
  })

  it('软换行后的纯文本追加保留换行', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.write('hello\n')
    engine.write('world')

    expect(engine.render()).toEqual(['hello\nworld'])
  })

  it('软换行续行剥掉行首空白', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.write('hello\n')
    engine.write('   world')

    expect(engine.render()).toEqual(['hello\nworld'])
  })

  it('软换行后只有空白的续行按空行闭合段落', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.write('hello\n')
    engine.write('   ')

    expect(engine.render()).toEqual(['hello'])
    expect(engine.nodes[0]).toMatchObject({ type: 'paragraph' })
  })

  it('硬换行后的纯文本追加退回完整解析', () => {
    const engine = createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.write('hello  \n')
    engine.write('world')

    expect(engine.render()).toEqual(['hello', '\n', 'world'])
  })
})

/** 去掉 id / version，保留类型、层级、字段、文本与闭合状态；`dropClosed` 时连 closed 一起去掉。 */
function normalize(nodes: readonly MarkdownNode[], dropClosed = false): unknown[] {
  return nodes.map((node) => {
    const record: Record<string, unknown> = {}
    for (const key of Object.keys(node).sort()) {
      if (key === 'id' || key === 'version' || (dropClosed && key === 'closed')) continue
      if (key === 'children') {
        record.children = normalize(
          (node as MarkdownNode & { children: MarkdownNode[] }).children,
          dropClosed,
        )
        continue
      }
      record[key] = (node as unknown as Record<string, unknown>)[key]
    }
    return record
  })
}

function collectTypes(nodes: readonly MarkdownNode[]): string[] {
  const types: string[] = []
  const stack = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()!
    types.push(node.type)
    if ('children' in node) stack.push(...node.children)
  }
  return types
}

describe('活跃段落行内直接续接', () => {
  it('纯文本快路径后追加语法分片仍与全量解析一致', () => {
    const source = 'hello **world** with `code` and a [link](https://example.com) tail'
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    const cuts = [
      'hello ',
      '**wor',
      'ld**',
      ' with ',
      '`co',
      'de`',
      ' and a [link](https://exa',
      'mple.com) tail',
    ]
    for (const piece of cuts) engine.write(piece)
    engine.end()

    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: [gfm()] })),
    )
  })

  it('嵌套列表与引用中的段落可跳过整块重解析', () => {
    const source = '- item **bold** text\n- second *em*\n\n> quote `code` tail\n> continued line\n'
    const engine = createMarkdownEngine()
    for (let index = 0; index < source.length; index += 3)
      engine.write(source.slice(index, index + 3))
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })

  it('顶层段落续行直接写入并在下一行结构变化时退回解析', () => {
    const source = 'first line\nsecond **line**\n\n# heading\n\n- item\n'
    const engine = createMarkdownEngine()
    for (let index = 0; index < source.length; index += 2)
      engine.write(source.slice(index, index + 2))
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })

  it('跨分片完成的链接引用定义仍按块级解析移除段落', () => {
    const source = '[a]: /url\n\n[a]'
    const engine = createMarkdownEngine()
    engine.write('[a]: /ur')
    engine.write('l\n\n[a]')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })

  it('裸链接与邮箱跨纯文本分片补全后转为自动链接', () => {
    const source = 'see https://example.com/x and foo@example.com'
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    engine.write('see https')
    engine.write('://example.com/x and foo')
    engine.write('@example.com')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: [gfm()] })),
    )
    expect(collectTypes(engine.nodes)).toContain('autolink')
  })
})

describe('原样块级叶子行内续接', () => {
  it('缩进代码行中追加保留同一行并修剪占位换行', () => {
    const engine = createMarkdownEngine()
    engine.write('    code')
    engine.write('more')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown('    codemore')))
  })

  it('围栏代码与数学块的行中分片直接续接', () => {
    const code = '```ts\nconst value = fn(a, b) + 1\n```\n'
    const formula = '$$\n\\sum_{i=0}^{n} i = \\frac{n(n+1)}{2}\n$$\n'
    for (const source of [code, formula]) {
      const engine = createMarkdownEngine({ extensions: [math()] })
      for (let index = 0; index < source.length; index += 3) {
        engine.write(source.slice(index, index + 3))
      }
      engine.end()

      expect(normalize(engine.nodes)).toEqual(
        normalize(parseMarkdown(source, { extensions: [math()] })),
      )
    }
  })
})

/** 每次写入后，引擎中间态（忽略 id / version / closed）应等于前缀的非终态完整解析。 */
function expectMatchesPrefix(
  engine: ReturnType<typeof createMarkdownEngine>,
  prefix: string,
  extensions?: readonly ParserExtension[],
): void {
  const expected = normalize(parseBlocks(prefix, { closed: false, extensions }).nodes, true)
  expect(normalize(engine.nodes, true)).toEqual(expected)
}

describe('行首被空白拆开的续行（回归）', () => {
  it('段落后续行首空白单独成片时不再拼进上一行', () => {
    const engine = createMarkdownEngine()
    engine.write('para one\n  ')
    expectMatchesPrefix(engine, 'para one\n  ')
    engine.write('- item')
    expectMatchesPrefix(engine, 'para one\n  - item')

    expect(engine.nodes[1]).toMatchObject({ type: 'list' })
  })

  it('列表项之间的行首空白成片不把后续文本拼进上一项', () => {
    const engine = createMarkdownEngine()
    engine.write('- item one\n  ')
    engine.write('- item two **b')
    expectMatchesPrefix(engine, '- item one\n  - item two **b')

    // 缩进 2 列的第二项是第一项的嵌套列表，而不是拼进段落文本。
    const list = engine.nodes[0] as { children: MarkdownNode[] }
    expect(list.children).toHaveLength(1)
    const item = list.children[0] as { children: MarkdownNode[] }
    expect(item.children[item.children.length - 1]).toMatchObject({ type: 'list' })
  })

  it('引用内的行首空白成片由完整解析处理新列表项', () => {
    const engine = createMarkdownEngine()
    engine.write('> - item a\n> ')
    engine.write('- ite')
    expectMatchesPrefix(engine, '> - item a\n> - ite')

    const quote = engine.nodes[0] as { children: MarkdownNode[] }
    const list = quote.children[0] as { children: MarkdownNode[] }
    expect(list.children).toHaveLength(2)
  })
})

describe('围栏代码块逐行快路径（回归）', () => {
  it('闭合围栏被行首空白拆开时不被当作代码内容', () => {
    const engine = createMarkdownEngine()
    engine.write('```ts\n  ')
    engine.write('```')

    // 拆开的 "  ```" 重新解释为闭合行，暂定的空白内容行随之消失；闭合行未换行时块保持未闭合。
    expect(engine.nodes[0]).toMatchObject({ type: 'codeBlock', value: '', closed: false })
  })

  it('缩进围栏的新行剥离缩进', () => {
    const engine = createMarkdownEngine()
    engine.write('  ```\n')
    engine.write('  ')

    expect(engine.nodes[0]).toMatchObject({ type: 'codeBlock', value: '\n' })
  })

  it('带换行的分片在围栏内逐行续接', () => {
    const source = '```ts\nconst a = 1\nconst b = 2\n```\nafter\n'
    const engine = createMarkdownEngine()
    let index = 0
    for (const chunk of ['```ts\nconst a = 1\n', 'const b = 2\n', '```\n', 'after\n']) {
      engine.write(chunk)
      index += chunk.length
      expectMatchesPrefix(engine, source.slice(0, index))
    }
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })

  it('CRLF 被拆开时行尾 CR 不进入代码内容', () => {
    const source = '```\r\ncode\r\nmore\r\n```\r\n'
    const engine = createMarkdownEngine()
    for (const chunk of ['```\r\nco', 'de\r', '\nmo', 're\r\n', '```\r', '\n']) {
      engine.write(chunk)
    }
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })
})

describe('空叶子的行首空白（回归）', () => {
  it('空标题的内容丢弃行首空白', () => {
    const engine = createMarkdownEngine()
    engine.write('##')
    engine.write(' Ti')

    const heading = engine.nodes[0] as HeadingNode
    expect(heading.children[0]).toMatchObject({ type: 'text', value: 'Ti' })
  })

  it('空表格单元格的内容丢弃行首空白', () => {
    const engine = createMarkdownEngine<string>({
      extensions: [gfm()],
      renderer: { text: (node) => [node.value] },
    })
    engine.write('| a | b |\n| - | - |\n| ')
    engine.write(' 1')

    expect(engine.render()).toEqual(['a', 'b', '1'])
  })
})

describe('围栏代码块的逐行续接复杂度', () => {
  it('内容行含行首空白拆分时零完整重解析，中间态与最终结果一致', () => {
    const source = [
      '```ts',
      '    const a = 1',
      '    const b = 2 // trailing',
      '    ',
      '',
      '    const c = [1, 2]',
      '```',
      '',
    ].join('\n')
    const engine = createMarkdownEngine()
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    engine.write('```ts\n')
    const baseline = stats.reparseCount

    let index = '```ts\n'.length
    const lines = [
      ['    ', 'const a = 1', '\n'],
      ['    ', 'const b = 2 // trailing', '\n'],
      ['    ', '', '\n'],
      ['', '', '\n'],
      ['    ', 'const c = [1, 2]', '\n'],
    ]
    for (const [indent, rest, breakChunk] of lines) {
      for (const piece of [indent, rest, breakChunk]) {
        if (piece === '') continue
        engine.write(piece)
        index += piece.length
        expectMatchesPrefix(engine, source.slice(0, index))
      }
    }
    expect(stats.reparseCount).toBe(baseline)

    engine.write('```\n')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })
})

describe('行内快路径（回归）', () => {
  it('含语法字符的行中分片续接行内解析，不触发整块重解析', () => {
    const source = 'Hello **bold** and `code` plus [link](https://example.com) tail'
    const engine = createMarkdownEngine()
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    engine.write('Hello **bo')
    const baseline = stats.reparseCount
    for (const chunk of ['ld** and `co', 'de` plus [li', 'nk](https://example.com) tail']) {
      engine.write(chunk)
      expect(stats.reparseCount).toBe(baseline)
    }
    engine.end()

    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })

  it('列表项内的行中分片同样走行内续接', () => {
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    engine.write('- item 0 with **')
    const baseline = stats.reparseCount
    engine.write('bold** and `code')

    expect(stats.reparseCount).toBe(baseline)
    expectMatchesPrefix(engine, '- item 0 with **bold** and `code', [gfm()])
  })

  it('裸链接后的标点分片退回完整解析，链接继续吸收后续文本', () => {
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    engine.write('see https://example.')
    engine.write('co')

    expectMatchesPrefix(engine, 'see https://example.co', [gfm()])
  })
})

/** 危险位置切分的用例集：每片写入后中间态都要等于前缀的非终态完整解析。 */
const dangerousSplits: { name: string; pieces: string[] }[] = [
  { name: '实体候选跨片补全', pieces: 'count &am|p;'.split('|') },
  { name: '数字实体候选跨片补全', pieces: 'code &#1|69;'.split('|') },
  { name: '悬空反斜杠后接标点', pieces: 'a\\|.'.split('|') },
  { name: '转义反斜杠后接标点', pieces: 'a\\\\|.'.split('|') },
  { name: 'www 真前缀跨片', pieces: 'ww|w.exa'.split('|') },
  { name: 'http 真前缀跨片', pieces: 'htt|ps://a.b'.split('|') },
  { name: 'www. 词尾跨片', pieces: 'see www.|example'.split('|') },
  { name: '裸链接域名尾部跨片', pieces: 'https://example|.co'.split('|') },
  { name: '裸链接悬挂句点后接新词', pieces: ['see https://example.com', '.', 'Next'] },
  { name: '未闭合链接里的括号跨片', pieces: '[a](b(c|)'.split('|') },
  { name: '链接标题跨片', pieces: '[a](/url "ti|tle")'.split('|') },
  { name: '行尾双空格后接换行成硬换行', pieces: 'abc  |\n'.split('|') },
  { name: '行尾空格后接句点', pieces: 'abc |.'.split('|') },
]

describe('惰性分片危险位置切分（回归）', () => {
  for (const { name, pieces } of dangerousSplits) {
    it(`${name}: ${JSON.stringify(pieces)}`, () => {
      const source = pieces.join('')
      const engine = createMarkdownEngine({ extensions: [gfm()] })
      let written = 0
      for (const piece of pieces) {
        engine.write(piece)
        written += piece.length
        expectMatchesPrefix(engine, source.slice(0, written), [gfm()])
      }
      engine.end()

      expect(normalize(engine.nodes)).toEqual(
        normalize(parseMarkdown(source, { extensions: [gfm()] })),
      )
    })
  }

  it('表格单元格里的裸链接域名尾部跨片', () => {
    const head = '| a | b |\n| --- | --- |\n| https://example'
    const source = `${head}.co`
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    engine.write(head)
    expectMatchesPrefix(engine, head, [gfm()])
    engine.write('.co')
    expectMatchesPrefix(engine, source, [gfm()])
    engine.end()

    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: [gfm()] })),
    )
    expect(collectTypes(engine.nodes)).toContain('table')
  })

  it('长段落惰性分片零完整重解析，中间态与前缀一致', () => {
    const sentence = 'The quick brown fox jumps over 12 lazy dogs, then rests.'
    const words: string[] = []
    let size = 0
    while (size < 20 * 1024) {
      words.push(sentence)
      size += sentence.length
    }
    const source = words.join(' ')
    expect(source.length).toBeGreaterThanOrEqual(20 * 1024)
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    const stats = readStreamStats(engine)
    expect(stats).toBeDefined()
    if (stats === undefined) return

    let index = 16
    engine.write(source.slice(0, index))
    expectMatchesPrefix(engine, source.slice(0, index), [gfm()])
    const baseline = stats.reparseCount

    let step = 0
    while (index < source.length) {
      engine.write(source.slice(index, index + 16))
      index += 16
      // 抽查若干切分点的中间态；每片都查会让测试本身退回二次方。
      if (step % 97 === 0) expectMatchesPrefix(engine, source.slice(0, index), [gfm()])
      step++
    }

    expect(stats.reparseCount).toBe(baseline)
    engine.end()
    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: [gfm()] })),
    )
  })
})

describe('表格行的增量单元格计数（回归）', () => {
  // 第二行的 `\ |`（空白截断转义，竖线分格）与 `\|`（转义，不分格）必须区分。
  const source = [
    '| a | b | c |',
    '| --- | --- | --- |',
    String.raw`| x\ |y | z \| w |`,
    String.raw`| \\ | q | r |`,
    '',
  ].join('\n')

  it('任意两段切分与固定分片下，中间态都与前缀的非终态解析一致', () => {
    for (let split = 1; split < source.length; split++) {
      const engine = createMarkdownEngine({ extensions: [gfm()] })
      engine.write(source.slice(0, split))
      expectMatchesPrefix(engine, source.slice(0, split), [gfm()])
      engine.write(source.slice(split))
      expectMatchesPrefix(engine, source, [gfm()])
    }

    const chunked = createMarkdownEngine({ extensions: [gfm()] })
    for (let index = 0; index < source.length; index += 3) {
      chunked.write(source.slice(index, index + 3))
      expectMatchesPrefix(chunked, source.slice(0, index + 3), [gfm()])
    }
    chunked.end()

    expect(normalize(chunked.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: [gfm()] })),
    )
  })
})

describe('中间态一致性（回归）', () => {
  /** 按给定切分点写入；每次写入后的中间态等于前缀的非终态完整解析，终态等于 `parseMarkdown`。 */
  function expectConsistent(
    source: string,
    cuts: number[],
    extensions?: readonly ParserExtension[],
  ) {
    const engine = createMarkdownEngine({ extensions })
    let from = 0
    for (const at of [...cuts, source.length]) {
      engine.write(source.slice(from, at))
      from = at
      expectMatchesPrefix(engine, source.slice(0, at), extensions)
    }
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
  }

  /** 按切分点写入，返回每片是否触发了完整解析（`reparseCount` 是否变化）。 */
  function parsedPerChunk(source: string, cuts: number[], extensions?: readonly ParserExtension[]) {
    const engine = createMarkdownEngine({ extensions })
    const stats = readStreamStats(engine)!
    let from = 0
    const parsed: boolean[] = []
    for (const at of [...cuts, source.length]) {
      const before = stats.reparseCount
      engine.write(source.slice(from, at))
      from = at
      parsed.push(stats.reparseCount !== before)
    }
    return parsed
  }

  it('标记还没封口的空标题不被直接追加', () => {
    expectConsistent('## a\n', [1, 4])
    expectConsistent('#\t\na\n', [2, 3])
    expectConsistent('>>#\n x\n', [4, 5, 6])
  })

  it('数学块在新行开头补换行，新行的首个分片走快路径', () => {
    const extensions = [math()]
    const source = '$$\na = b\nc = d\n$$\n'
    const cuts = [3, 4, 9, 10, 15, 17]
    expectConsistent(source, cuts, extensions)
    expectConsistent('> $\n> a\n> b\n', [5, 7, 9, 11, 13], extensions)
    // 第 4 片 `c` 是新行的首片，块值非空，走快路径并补换行。
    expect(parsedPerChunk(source, cuts, extensions)).toEqual([
      true,
      true,
      true,
      false,
      true,
      true,
      true,
    ])
  })

  it('暂定结束定界符之后同一行继续到来的文本不进入数学块与 HTML 块', () => {
    const extensions = [math(), html()]
    expectConsistent('$$x$$ is the answer\n', [5, 7], extensions)
    expectConsistent('<script>\nvar x = 1;\n</script> after\n', [9, 20, 26, 30, 36], extensions)
    expectConsistent('<!-- a -- b --> x\n', [4, 10, 16, 18], extensions)
  })

  it('HTML 块行中不含 > 的分片原样追加，含 > 的分片退回完整解析', () => {
    const extensions = [html()]
    const source = '<div data-x="1">\n  <b>bold</b> text\n</div>\n\nafter\n'
    const cuts = [17, 19, 23, 29, 30, 34, 36]
    expectConsistent(source, cuts, extensions)
    expect(parsedPerChunk(source, cuts, extensions)).toEqual([
      true,
      true,
      true,
      false,
      true,
      false,
      true,
      true,
    ])
  })

  it('上一行以反斜杠结尾（硬换行）时下一行首片走完整解析', () => {
    expectConsistent('m\\\nb\n', [3, 4])
    expectConsistent('m\\\r\nb\r\n', [4, 7])
  })

  it('被原地追加过的文本节点不会经行内复用提示进入别的叶子', () => {
    expectConsistent('bw\n* b\n', [1, 2, 6])
  })

  it('固定种子的随机文档在任意分片下中间态都与前缀的非终态解析一致', () => {
    let seed = 20261207
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed / 0x7fffffff
    }
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
    const words = ['alpha', 'see', 'the', 'www', 'htt', 'user', 'item', 'x', '中文', '12', '3.14']
    const tokens = [
      ',',
      '.',
      ';',
      ':',
      '!',
      '#',
      '-',
      '/',
      '>',
      '*',
      '**',
      '`',
      '[',
      ']',
      '(',
      '<',
      '&',
      '\\',
      '~',
      '$',
      '|',
      '@',
      '&am',
      '\\.',
      '<div>',
      '</div>',
      ':::',
      '$$',
      ' ',
    ]
    const lineStarts = [
      '',
      '- ',
      '1. ',
      '> ',
      '  ',
      '    ',
      '# ',
      '## ',
      '- [ ] ',
      '> - ',
      '| ',
      '::: note ',
      '$$ ',
      '```ts ',
      '---',
    ]
    const lineEnds = ['', '  ', '\\', ' #', ' |', '>']
    const extensions = [gfm(), math(), html(), container()]

    for (let round = 0; round < 300; round++) {
      const lines: string[] = []
      const count = 1 + Math.floor(random() * 10)
      for (let index = 0; index < count; index++) {
        let line = pick(lineStarts)
        const parts = Math.floor(random() * 7)
        for (let part = 0; part < parts; part++) {
          line += pick(words) + (random() < 0.6 ? pick(tokens) : '')
        }
        lines.push(line + pick(lineEnds))
      }
      const source = lines.join('\n')
      const engine = createMarkdownEngine({ extensions })
      let from = 0
      while (from < source.length) {
        const next = Math.min(source.length, from + 1 + Math.floor(random() * 5))
        engine.write(source.slice(from, next))
        from = next
        const prefix = source.slice(0, from)
        expect(normalize(engine.nodes, true), JSON.stringify(prefix)).toEqual(
          normalize(parseBlocks(prefix, { closed: false, extensions }).nodes, true),
        )
      }
    }
  })
})

describe('中文惰性快路径与 AI 语料热路径优化', () => {
  const allExtensions = [gfm(), math(), html(), container()]

  it('中文标点与中英混排在 literal 与 optimistic 下零重解析且中间态一致', () => {
    const pieces = [
      '网关',
      '在高并发（并发 8,000+）下',
      '出现明显掉帧，',
      '包括 UTF-8/UTF-16 边界、',
      '“表格闪烁”；',
      '建议将耗时压在 16.7ms！',
      '详见《设计规范》：「先测量」→再优化，',
      '成本 ≤ 10%–20%？',
      '结论。',
    ]
    const source = pieces.join('')
    for (const inlineUnclosed of ['literal', 'optimistic'] as const) {
      const engine = createMarkdownEngine({ extensions: allExtensions, inlineUnclosed })
      const stats = readStreamStats(engine)!
      engine.write(pieces[0]!)
      const baseline = stats.reparseCount
      let written = pieces[0]!.length

      for (let index = 1; index < pieces.length; index++) {
        const piece = pieces[index]!
        engine.write(piece)
        written += piece.length
        expect(stats.reparseCount, `${inlineUnclosed}: ${piece}`).toBe(baseline)
        if (inlineUnclosed === 'literal') {
          expectMatchesPrefix(engine, source.slice(0, written), allExtensions)
        }
      }
      engine.end()
      expect(normalize(engine.nodes)).toEqual(
        normalize(parseMarkdown(source, { extensions: allExtensions })),
      )
    }
  })

  it('全角空格紧跟 GFM 裸 URL 仍与全量解析一致', () => {
    const source = '访问 https://example.com\u3000继续阅读。'
    const engine = createMarkdownEngine({ extensions: [gfm()] })
    engine.write('访问 https://example.com')
    engine.write('\u3000继续阅读。')
    engine.end()

    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: [gfm()] })),
    )
  })

  it('加粗、行内代码、数字开头的段落行中续接零重解析', () => {
    const cases = [
      { head: '**执行摘要**：', tail: ['通过压测确认', '瓶颈集中于此，', '目标降低耗时。'] },
      { head: '- **协议层**：', tail: ['分片大小抖动、', '跨边界与滞后。'] },
      { head: '`code` ', tail: ['后面紧跟', '中文说明，', '不打穿快路径。'] },
      { head: '100% ', tail: ['流量切换完成后', '观察 P99 指标。'] },
    ]
    for (const { head, tail } of cases) {
      const engine = createMarkdownEngine({ extensions: allExtensions })
      const stats = readStreamStats(engine)!
      engine.write(head)
      const baseline = stats.reparseCount
      let prefix = head
      for (const piece of tail) {
        engine.write(piece)
        prefix += piece
        expect(stats.reparseCount, `${head}${piece}`).toBe(baseline)
        expectMatchesPrefix(engine, prefix, allExtensions)
      }
      engine.end()
      expect(normalize(engine.nodes)).toEqual(
        normalize(parseMarkdown(prefix, { extensions: allExtensions })),
      )
    }
  })

  it('optimistic 模式下标题与表格单元格纯中文续接零重解析且保留防闪烁', () => {
    const headingEngine = createMarkdownEngine({
      extensions: allExtensions,
      inlineUnclosed: 'optimistic',
    })
    const headingStats = readStreamStats(headingEngine)!
    headingEngine.write('## 高并发')
    const headingBaseline = headingStats.reparseCount
    headingEngine.write('流式对话网关，')
    headingEngine.write('架构优化方案。')
    expect(headingStats.reparseCount).toBe(headingBaseline)
    headingEngine.end()
    expect(normalize(headingEngine.nodes)).toEqual(
      normalize(
        parseMarkdown('## 高并发流式对话网关，架构优化方案。', { extensions: allExtensions }),
      ),
    )

    // 表格单元格纯中文续接零重解析
    const tableHead = '| 指标项 | 调优前 | 调优后 |\n| :--- | :---: | ---: |\n| 首字延'
    const tableEngine = createMarkdownEngine({
      extensions: allExtensions,
      inlineUnclosed: 'optimistic',
    })
    const tableStats = readStreamStats(tableEngine)!
    tableEngine.write(tableHead)
    const tableBaseline = tableStats.reparseCount
    tableEngine.write('迟，')
    tableEngine.write('（TTFT）')
    expect(tableStats.reparseCount).toBe(tableBaseline)
    tableEngine.end()
    expect(normalize(tableEngine.nodes)).toEqual(
      normalize(parseMarkdown(`${tableHead}迟，（TTFT）`, { extensions: allExtensions })),
    )

    // 未闭合行内加粗仍正常防闪烁，不误走惰性追加
    const boldEngine = createMarkdownEngine({
      extensions: allExtensions,
      inlineUnclosed: 'optimistic',
    })
    boldEngine.write('## **未闭')
    boldEngine.write('合标题')
    expect(collectTypes(boldEngine.nodes)).toContain('strong')
  })

  it('围栏代码块缩进空格续行零重解析且缩进闭合围栏正确闭合', () => {
    const source = '```ts\nconst a = 1\n  const b = 2\n  ```\n'
    const engine = createMarkdownEngine()
    const stats = readStreamStats(engine)!
    engine.write('```ts\n')
    const baseline = stats.reparseCount
    for (const piece of ['const a = 1\n', '  ', 'const b = 2\n']) {
      engine.write(piece)
      expect(stats.reparseCount, JSON.stringify(piece)).toBe(baseline)
    }
    engine.write('  ')
    expect(stats.reparseCount).toBe(baseline)
    engine.write('```\n')
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source)))
  })

  it('前驱表格闭合后 $$ 数学块跨首行换行即冻结前驱块且 LaTeX 反斜杠零重解析', () => {
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n'
    const mathOpen = '$$\n'
    const parts = ['\\text{Throughput}', ' = \\frac{N}{', '1 + [x]}']
    const mathClose = '\n$$\n'
    const source = table + mathOpen + parts.join('') + mathClose

    const engine = createMarkdownEngine({ extensions: allExtensions })
    const stats = readStreamStats(engine)!
    engine.write(table + mathOpen)
    const tableNode = engine.nodes[0]!
    expect(tableNode.closed).toBe(true)
    // 块值仍为空时首片退回完整解析以区分「无内容行」与「刚结束空行」；此后含 \ 与 ] 的分片零重解析。
    engine.write(parts[0]!)
    const baseline = stats.reparseCount
    for (let index = 1; index < parts.length; index++) {
      const part = parts[index]!
      engine.write(part)
      expect(stats.reparseCount, JSON.stringify(part)).toBe(baseline)
    }
    engine.write(mathClose)
    engine.end()
    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(source, { extensions: allExtensions })),
    )
  })

  it('中英混排综合文档在变长分片下 literal 与 optimistic 终态与全量一致', () => {
    const section = [
      '# 高并发 AI 流式网关优化方案',
      '',
      '::: thinking',
      '用户反馈在高峰期（并发 8,000+ 长连接）下，前端渲染出现明显掉帧、表格闪烁与延迟飙升。',
      '- **协议层**：SSE 分片大小抖动、跨 UTF-8/UTF-16 边界。',
      '- **解析层**：逐片全量重解析会退化为 $O(n^2)$，建议压在 `16.7ms` 以内。',
      ':::',
      '',
      '**执行摘要**：通过压测确认瓶颈集中于 *整树重建* 与 ~~无上限缓冲~~，详见 [规范](https://example.com/spec) 与 https://status.example.com 。',
      '',
      '## 1. 关键指标与代码',
      '',
      '100% 切换至新链路后，观察 P99 首字延迟（TTFT）。',
      '',
      '| 指标项 | 调优前 | 调优后 |',
      '| :--- | :---: | ---: |',
      '| 首字延迟 | 610 ms | 280 ms |',
      '| 小包占比 | 74.2% | **18.5%** |',
      '',
      '```ts',
      'export function flush(buf: string) {',
      '  if (buf.length === 0) return',
      '  return buf.trim()',
      '}',
      '```',
      '',
      '$$',
      '\\text{Throughput} = \\frac{N}{1 + [x]}',
      '$$',
      '',
      '<details>',
      '<summary>参数说明</summary>',
      '',
      '同时启用 <kbd>HTTP/2</kbd> 与 <mark>proxy_buffering off</mark>。',
      '',
      '</details>',
      '',
    ].join('\n')
    const source = section.repeat(4)
    let state = 20260417
    const chunks: string[] = []
    let cursor = 0
    while (cursor < source.length) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      const span = 2 + ((state >>> 0) % 13)
      let end = Math.min(source.length, cursor + span)
      if (end < source.length) {
        const code = source.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end++
      }
      chunks.push(source.slice(cursor, end))
      cursor = end
    }
    const expected = normalize(parseMarkdown(source, { extensions: allExtensions }))

    for (const inlineUnclosed of ['literal', 'optimistic'] as const) {
      const engine = createMarkdownEngine({ extensions: allExtensions, inlineUnclosed })
      for (const chunk of chunks) engine.write(chunk)
      engine.end()
      expect(normalize(engine.nodes), inlineUnclosed).toEqual(expected)
    }
  })
})
