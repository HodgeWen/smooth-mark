import { describe, expect, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  createMarkdownRenderer,
  gfm,
  parseMarkdown,
  type ListItemNode,
  type ListNode,
  type MarkdownNode,
  type ParagraphNode,
  type TableNode,
  type TableRowNode,
} from '../src/index'
import { checkAutolinkCandidate } from '../src/gfm/autolink'
import { createContext, parseBlocks, parseInline } from '../src/parser'

const extensions = [gfm()]

function inline(source: string, closed = true) {
  return parseInline(source, createContext(null, extensions), { closed })
}

function blocks(source: string, closed = true) {
  return parseBlocks(source, { closed, extensions }).nodes
}

describe('GFM 表格', () => {
  it('解析表头、对齐、正文行与单元格行内语法', () => {
    const nodes = blocks(
      [
        '| left | center | right |',
        '| :--- | :---: | ---: |',
        '| a | **b** | `c` |',
        '| d \\| e | [f](/u) | ~~g~~ |',
      ].join('\n') + '\n',
    )

    expect(nodes[0]).toMatchObject({
      type: 'table',
      closed: true,
      align: ['left', 'center', 'right'],
      children: [
        {
          type: 'tableRow',
          header: true,
          closed: true,
          children: [
            { type: 'tableCell', align: 'left', children: [{ type: 'text', value: 'left' }] },
            { type: 'tableCell', align: 'center', children: [{ type: 'text', value: 'center' }] },
            { type: 'tableCell', align: 'right', children: [{ type: 'text', value: 'right' }] },
          ],
        },
        {
          type: 'tableRow',
          header: false,
          children: [
            { type: 'tableCell', children: [{ type: 'text', value: 'a' }] },
            { type: 'tableCell', children: [{ type: 'strong' }] },
            { type: 'tableCell', children: [{ type: 'codeSpan', value: 'c' }] },
          ],
        },
        {
          type: 'tableRow',
          header: false,
          children: [
            { type: 'tableCell', children: [{ type: 'text', value: 'd | e' }] },
            { type: 'tableCell', children: [{ type: 'link', destination: '/u' }] },
            { type: 'tableCell', children: [{ type: 'strikethrough' }] },
          ],
        },
      ],
    })
  })

  it('按反斜杠奇偶拆分转义竖线', () => {
    const table = blocks('a | b\n--- | ---\nx \\| y | z\nq \\\\| r\n')[0] as TableNode
    expect(table.children[1].children[0].children).toMatchObject([{ type: 'text', value: 'x | y' }])
    expect(table.children[1].children[1].children).toMatchObject([{ type: 'text', value: 'z' }])
    expect(table.children[2].children[0].children).toMatchObject([{ type: 'text', value: 'q \\' }])
    expect(table.children[2].children[1].children).toMatchObject([{ type: 'text', value: 'r' }])
  })

  it('支持无外侧竖线与缺失/多余单元格', () => {
    const nodes = blocks('a | b\n--- | ---\nx | y | z\nonly\n')
    const table = nodes[0] as TableNode
    expect(table.type).toBe('table')
    expect(table.children).toHaveLength(3)
    expect(table.children[1].children.map((cell) => cell.children)).toMatchObject([
      [{ type: 'text', value: 'x' }],
      [{ type: 'text', value: 'y' }],
    ])
    expect(table.children[2].children[0].children).toMatchObject([{ type: 'text', value: 'only' }])
    expect(table.children[2].children[1].children).toEqual([])
  })

  it('表格可紧随段落开始，且分隔行不完整时不提前确认', () => {
    expect(blocks('para\n| a | b |\n| --- | --- |\n| x | y |\n')).toMatchObject([
      { type: 'paragraph', children: [{ type: 'text', value: 'para' }] },
      { type: 'table', children: [{ header: true }, { header: false }] },
    ])

    const engine = createMarkdownEngine({ extensions })
    engine.write('| a | b |\n| --- | --- |')
    expect((engine.nodes[0] as ParagraphNode).type).toBe('paragraph')

    engine.write('\n| x | y |\n')
    expect((engine.nodes[0] as TableNode).type).toBe('table')
    expect((engine.nodes[0] as TableNode).children).toHaveLength(2)
  })

  it('表格在引用容器内解析', () => {
    expect(blocks('> | a | b |\n> | --- | --- |\n> | x | y |\n')).toMatchObject([
      {
        type: 'blockquote',
        children: [
          {
            type: 'table',
            align: [null, null],
            children: [{ header: true }, { header: false }],
          },
        ],
      },
    ])
  })
})

describe('GFM 表格流式冻结', () => {
  it('表头与已换行行保持引用，仅活跃行增量更新', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('| h |\n| --- |\n')
    const table = engine.nodes[0] as TableNode
    expect(table.type).toBe('table')
    expect(table.closed).toBe(false)
    expect(table.children).toHaveLength(1)

    engine.write('| a')
    const header = table.children[0]
    const active = table.children[1] as TableRowNode
    expect(active.closed).toBe(false)
    expect(active.children[0].children).toMatchObject([{ type: 'text', value: 'a' }])

    engine.write('b |\n')
    expect(table.children[0]).toBe(header)
    expect(table.children[1]).toBe(active)
    expect(table.children[1].closed).toBe(true)
    expect(table.children[1].children[0].children).toMatchObject([{ type: 'text', value: 'ab' }])

    engine.write('| c |\n')
    expect(table.children).toHaveLength(3)
    expect(table.children[1]).toBe(active)
    expect(table.children[0]).toBe(header)
    expect(table.closed).toBe(false)

    engine.write('\n')
    expect(engine.nodes[0]).toBe(table)
    expect(table.closed).toBe(true)
    expect(table.children).toHaveLength(3)
    expect(table.children.every((row) => row.closed)).toBe(true)
  })

  it('1 字符切分与一次性解析一致', () => {
    const source = [
      '| left | center | right |',
      '| :--- | :---: | ---: |',
      '| a | **b** | `c` |',
      '| ~~d~~ | www.example.com | foo@example.com |',
      '',
      'tail',
    ].join('\n')
    const reference = normalize(oneShot(source))
    expect(normalize(streamed(source, true))).toEqual(reference)
  })
})

describe('GFM 官方示例回归', () => {
  it('示例 200：表格单元格内代码跨度还原转义竖线', () => {
    const table = blocks(
      ['| f\\|oo  |', '| ------ |', '| b `\\|` az |', '| b **\\|** im |'].join('\n') + '\n',
    )[0] as TableNode

    expect(table.children[0].children[0].children).toMatchObject([{ type: 'text', value: 'f|oo' }])
    expect(table.children[1].children[0].children).toMatchObject([
      { type: 'text', value: 'b ' },
      { type: 'codeSpan', value: '|' },
      { type: 'text', value: ' az' },
    ])
    expect(table.children[2].children[0].children).toMatchObject([
      { type: 'text', value: 'b ' },
      { type: 'strong', children: [{ type: 'text', value: '|' }] },
      { type: 'text', value: ' im' },
    ])
  })

  it('示例 627：尾随实体整体排除且不裁剪方括号', () => {
    expect(inline('www.google.com/search?q=commonmark&hl=en')).toMatchObject([
      {
        type: 'autolink',
        value: 'www.google.com/search?q=commonmark&hl=en',
        destination: 'http://www.google.com/search?q=commonmark&hl=en',
      },
    ])
    expect(inline('www.google.com/search?q=commonmark&hl;')).toMatchObject([
      {
        type: 'autolink',
        value: 'www.google.com/search?q=commonmark',
        destination: 'http://www.google.com/search?q=commonmark',
      },
      { type: 'text', value: '&hl;' },
    ])
    expect(inline('www.example.com/a]')).toMatchObject([
      {
        type: 'autolink',
        value: 'www.example.com/a]',
        destination: 'http://www.example.com/a]',
      },
    ])
    expect(inline('www.example.com/a;')).toMatchObject([
      { type: 'autolink', value: 'www.example.com/a' },
      { type: 'text', value: ';' },
    ])
  })

  it('示例 632：邮箱结尾、本地字符集与域名下划线', () => {
    expect(inline('a.b-c_d@a.b')).toMatchObject([
      {
        type: 'autolink',
        value: 'a.b-c_d@a.b',
        destination: 'mailto:a.b-c_d@a.b',
      },
    ])
    expect(inline('a.b-c_d@a.b.')).toMatchObject([
      { type: 'autolink', value: 'a.b-c_d@a.b' },
      { type: 'text', value: '.' },
    ])
    expect(inline('a.b-c_d@a.b-')).toMatchObject([{ type: 'text', value: 'a.b-c_d@a.b-' }])
    expect(inline('a.b-c_d@a.b_')).toMatchObject([{ type: 'text', value: 'a.b-c_d@a.b_' }])
    expect(inline('foo/bar@example.com')).toMatchObject([
      { type: 'text', value: 'foo/' },
      { type: 'autolink', value: 'bar@example.com' },
    ])
    expect(inline('foo!bar@example.com')).toMatchObject([
      { type: 'text', value: 'foo!' },
      { type: 'autolink', value: 'bar@example.com' },
    ])
    expect(inline('foo@a_b.c.d')).toMatchObject([
      { type: 'autolink', value: 'foo@a_b.c.d', destination: 'mailto:foo@a_b.c.d' },
    ])
    expect(inline('hello@mail+xyz.example')).toMatchObject([
      { type: 'text', value: 'hello@mail+xyz.example' },
    ])
  })
})

describe('GFM 任务列表与删除线', () => {
  it('识别 [ ] / [x] 并写入 checked', () => {
    const list = blocks('- [ ] todo\n- [x] done\n- [X] upper\n- normal\n')[0] as ListNode
    expect(list.type).toBe('list')
    expect(list.children.map((item: ListItemNode) => item.checked)).toEqual([
      false,
      true,
      true,
      null,
    ])
    expect(itemText(list.children[0])).toBe('todo')
    expect(itemText(list.children[1])).toBe('done')
    expect(itemText(list.children[3])).toBe('normal')
  })

  it('任务列表流式闭合后翻转且保持引用', () => {
    const engine = createMarkdownEngine({ extensions })
    engine.write('- [ ] task\n')
    const list = engine.nodes[0] as ListNode
    const item = list.children[0]
    expect(list.closed).toBe(false)
    expect(item.checked).toBe(false)

    engine.end()
    expect(engine.nodes[0]).toBe(list)
    expect(list.children[0]).toBe(item)
    expect(item.checked).toBe(false)
    expect(item.closed).toBe(true)
  })

  it('删除线支持嵌套行内语法并保留未闭合字面量', () => {
    expect(inline('a ~~**b** `c`~~ d')).toMatchObject([
      { type: 'text', value: 'a ' },
      {
        type: 'strikethrough',
        children: [
          { type: 'strong', children: [{ type: 'text', value: 'b' }] },
          { type: 'text', value: ' ' },
          { type: 'codeSpan', value: 'c' },
        ],
      },
      { type: 'text', value: ' d' },
    ])
    expect(inline('~~unclosed')).toMatchObject([{ type: 'text', value: '~~unclosed' }])
    expect(inline('~single~')).toMatchObject([{ type: 'text', value: '~single~' }])
    expect(inline('\\~~not~~')).toMatchObject([{ type: 'text', value: '~~not~~' }])
  })
})

describe('GFM 自动链接', () => {
  it('识别裸 URL 并裁剪尾随标点与失衡括号', () => {
    expect(inline('see https://example.com/a_(b). next')).toMatchObject([
      { type: 'text', value: 'see ' },
      {
        type: 'autolink',
        destination: 'https://example.com/a_(b)',
        value: 'https://example.com/a_(b)',
      },
      { type: 'text', value: '. next' },
    ])
    expect(inline('(https://example.com)')).toMatchObject([
      { type: 'text', value: '(' },
      { type: 'autolink', destination: 'https://example.com' },
      { type: 'text', value: ')' },
    ])
    expect(inline('http://example.com/a?b=1&c=2,')).toMatchObject([
      { type: 'autolink', destination: 'http://example.com/a?b=1&c=2' },
      { type: 'text', value: ',' },
    ])
    expect(inline('xhttps://example.com')).toMatchObject([
      { type: 'text', value: 'xhttps://example.com' },
    ])
  })

  it('识别 www. 与邮箱并生成目标地址', () => {
    expect(inline('www.example.com, ok')).toMatchObject([
      { type: 'autolink', destination: 'http://www.example.com', value: 'www.example.com' },
      { type: 'text', value: ', ok' },
    ])
    expect(inline('mail foo+tag@example.com.')).toMatchObject([
      { type: 'text', value: 'mail ' },
      {
        type: 'autolink',
        destination: 'mailto:foo+tag@example.com',
        value: 'foo+tag@example.com',
      },
      { type: 'text', value: '.' },
    ])
    expect(inline('william@example.com hello@example.com')).toMatchObject([
      { type: 'autolink', destination: 'mailto:william@example.com' },
      { type: 'text', value: ' ' },
      { type: 'autolink', destination: 'mailto:hello@example.com' },
    ])
  })

  it('未启用扩展时保持普通文本', () => {
    expect(parseInline('~~x~~ https://example.com', createContext())).toMatchObject([
      { type: 'text', value: '~~x~~ https://example.com' },
    ])
    expect(parseBlocks('| a | b |\n| --- | --- |\n| x | y |\n').nodes).toMatchObject([
      {
        type: 'paragraph',
        children: [{ type: 'text', value: '| a | b |\n| --- | --- |\n| x | y |' }],
      },
    ])
    expect(parseBlocks('- [x] task\n').nodes).toMatchObject([
      { type: 'list', children: [{ checked: null }] },
    ])
  })
})

describe('GFM 自动链接候选扫描', () => {
  const naturalText =
    'The whole story began when a wandering hawk wheeled over the harbor, while ' +
    'households withheld whatever warmth their hearths still held. Meanwhile the ' +
    'whitewashed walls, worn by weather, heard every whisper; he hardly knew how, ' +
    'or where, the hours went.'

  it('自然长文本全 index 与原实现一致', () => {
    expectSameCandidates(naturalText)
  })

  it('裸 URL 大小写混用与单词内 h/w 全 index 一致', () => {
    expectSameCandidates(
      'HTTP://Example.COM/Page, mixed: https://Case.TEST/path?x=1 www.Dots.UPPER.io ' +
        'xhttps://in-word xwww.hidden ahw what wwwx w.ww. HtTpS://UpPeR.Foo/Bar WwW.Point.Start',
    )
  })

  it('邮箱全 index 一致，含本地部分越过起点被跳过', () => {
    expectSameCandidates(
      'write to william@example.com or foo.bar_baz+tag@sub.example.org, also a@b.c ' +
        'bad@ nohost@ ok@q.io mailto:x@y.zz user@@double@@x www.mail@trap.com',
    )
  })

  it('含 ~ 文本在 includeTilde 两种取值下全 index 一致', () => {
    expectSameCandidates('a ~b ~~c~~ https://x.com ~ foo@bar.com ~~~ w~w www.~tilde')
  })

  it('空字符串与单字符全 index 一致', () => {
    expectSameCandidates('')
    expectSameCandidates('a')
    expectSameCandidates('h')
    expectSameCandidates('w')
    expectSameCandidates('H')
    expectSameCandidates('W')
    expectSameCandidates('@')
    expectSameCandidates('~')
    expectSameCandidates('.')
  })
})

describe('GFM 按需子特性开关', () => {
  const sample = '| a |\n| - |\n| 1 |\n\n- [x] done\n\n~~del~~ https://example.com\n'

  it('gfm(options) 可单独关闭任意子特性', () => {
    const noAutolink = parseMarkdown(sample, { extensions: [gfm({ autolink: false })] })
    const serialized = JSON.stringify(noAutolink)
    expect(serialized).toContain('"table"')
    expect(serialized).toContain('"checked":true')
    expect(serialized).toContain('"strikethrough"')
    expect(serialized).not.toContain('"autolink"')

    const noStrike = parseMarkdown(sample, { extensions: [gfm({ strikethrough: false })] })
    const noStrikeStr = JSON.stringify(noStrike)
    expect(noStrikeStr).not.toContain('"strikethrough"')
    expect(noStrikeStr).toContain('"autolink"')

    const noTableNoTask = parseMarkdown(sample, {
      extensions: [gfm({ table: false, taskList: false })],
    })
    const noTableNoTaskStr = JSON.stringify(noTableNoTask)
    expect(noTableNoTaskStr).not.toContain('"table"')
    expect(noTableNoTaskStr).toContain('"checked":null')
  })

  it('关闭部分子特性后流式与全量结果一致', () => {
    const onlyTableAndStrike = [gfm({ autolink: false, taskList: false })]
    const engine = createMarkdownEngine({ extensions: onlyTableAndStrike })
    for (const ch of sample) engine.write(ch)
    engine.end()
    expect(normalize(engine.nodes)).toEqual(
      normalize(parseMarkdown(sample, { extensions: onlyTableAndStrike })),
    )
  })
})

describe('GFM 渲染分发', () => {
  it('新节点类型可路由到渲染函数并复用默认兜底', () => {
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        table: (node, context) => `<table>${context.renderText(node.children)}</table>`,
        tableRow: (node, context) => `<tr>${context.renderText(node.children)}</tr>`,
        tableCell: (node, context) => `<td>${context.renderText(node.children)}</td>`,
        strikethrough: (node, context) => `<del>${context.renderText(node.children)}</del>`,
        text: (node) => node.value,
      },
    })
    const nodes = parseMarkdown('| a |\n| --- |\n| ~~b~~ |\n', { extensions })
    expect(renderer.render(nodes)).toEqual([
      '<table><tr><td>a</td></tr><tr><td><del>b</del></td></tr></table>',
    ])
  })
})

function itemText(item: ListItemNode): string {
  const paragraph = item.children[0] as ParagraphNode
  return paragraph.children.map((node) => ('value' in node ? node.value : '')).join('')
}

function oneShot(source: string): readonly MarkdownNode[] {
  return parseMarkdown(source, { extensions })
}

function streamed(source: string, closed: boolean): readonly MarkdownNode[] {
  const engine = createMarkdownEngine({ extensions })
  for (const char of source) engine.write(char)
  if (closed) engine.end()
  return engine.nodes
}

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

// ===== 自动链接候选确认对照基准：逐位置 checkAutolinkCandidate 对照重构前的
// ===== nextAutolinkCandidate（原实现原样拷贝为 oracle），聚合后必须逐位一致 =====

const ORACLE_UNDERSCORE = 95
const ORACLE_UPPER_A = 65
const ORACLE_UPPER_Z = 90
const ORACLE_LOWER_A = 97
const ORACLE_LOWER_Z = 122
const ORACLE_DIGIT_0 = 48
const ORACLE_DIGIT_9 = 57

function nextAutolinkCandidateOracle(source: string, index: number, includeTilde = false): number {
  const length = source.length
  let candidate = length

  if (includeTilde) {
    const tilde = source.indexOf('~', index)
    if (tilde >= 0) candidate = tilde
  }

  let cursor = index
  while (cursor < length && cursor < candidate) {
    const found = nextUrlLikeStart(source, cursor)
    if (found < 0 || found >= candidate) break
    if (!oracleIsWordBefore(source, found)) {
      if (
        oracleStartsWithIgnoreCase(source, found, 'http://') ||
        oracleStartsWithIgnoreCase(source, found, 'https://') ||
        oracleStartsWithIgnoreCase(source, found, 'www.')
      ) {
        candidate = found
        break
      }
    }
    cursor = found + 1
  }

  let at = source.indexOf('@', index)
  while (at >= 0 && at < candidate) {
    let localStart = at
    while (localStart > 0 && oracleIsEmailLocalChar(source.charCodeAt(localStart - 1))) localStart--
    if (localStart >= index && localStart < at && !oracleIsWordBefore(source, localStart)) {
      candidate = localStart
      break
    }
    at = source.indexOf('@', at + 1)
  }

  return candidate
}

/** 用逐位置确认函数复现「下一个候选位置」；等价于重构前的整体扫描。 */
function nextCandidateViaCheck(source: string, index: number, includeTilde: boolean): number {
  for (let position = index; position < source.length; position++) {
    const found = checkAutolinkCandidate(source, position, index, includeTilde)
    if (found >= 0) return found
  }
  return source.length
}

function nextUrlLikeStart(source: string, index: number): number {
  let best = -1
  for (const char of 'hHwW') {
    const found = source.indexOf(char, index)
    if (found >= 0 && (best < 0 || found < best)) best = found
  }
  return best
}

function oracleStartsWithIgnoreCase(source: string, start: number, value: string): boolean {
  if (start + value.length > source.length) return false
  for (let index = 0; index < value.length; index++) {
    const code = source.charCodeAt(start + index)
    const expected = value.charCodeAt(index)
    if (oracleToLower(code) !== expected) return false
  }
  return true
}

function oracleToLower(code: number): number {
  return code >= ORACLE_UPPER_A && code <= ORACLE_UPPER_Z ? code + 32 : code
}

function oracleIsWordBefore(source: string, index: number): boolean {
  if (index === 0) return false
  const code = source.charCodeAt(index - 1)
  return oracleIsAsciiAlnum(code) || code === ORACLE_UNDERSCORE
}

function oracleIsAsciiAlnum(code: number): boolean {
  return (
    (code >= ORACLE_DIGIT_0 && code <= ORACLE_DIGIT_9) ||
    (code >= ORACLE_UPPER_A && code <= ORACLE_UPPER_Z) ||
    (code >= ORACLE_LOWER_A && code <= ORACLE_LOWER_Z)
  )
}

function oracleIsEmailLocalChar(code: number): boolean {
  return (
    oracleIsAsciiAlnum(code) ||
    code === 46 ||
    code === 45 ||
    code === ORACLE_UNDERSCORE ||
    code === 43
  )
}

function expectSameCandidates(source: string): void {
  for (const includeTilde of [false, true]) {
    for (let index = 0; index <= source.length; index++) {
      expect(
        nextCandidateViaCheck(source, index, includeTilde),
        `index=${index} includeTilde=${includeTilde}`,
      ).toBe(nextAutolinkCandidateOracle(source, index, includeTilde))
    }
  }
}

describe('流式行内复用', () => {
  it('裸链接之后的位置不作为稳定前缀', () => {
    const first = parseBlocks('see https://example.', {
      closed: false,
      extensions,
      streamState: true,
    })
    const second = parseBlocks('see https://example.co', {
      closed: false,
      extensions,
      streamState: true,
      inlineReuse: first.inlineReuse,
    })

    expect(second.nodes).toMatchObject(blocks('see https://example.co', false))
  })
})
