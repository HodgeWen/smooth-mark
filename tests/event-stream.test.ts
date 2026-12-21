import { describe, expect, it } from 'vite-plus/test'
import { createBenchmarkDocument, longBlockScenarios } from '../benchmarks/documents'
import {
  StreamAttr,
  StreamToken,
  createMarkdownStream,
  type StreamAttrType,
  type StreamTokenType,
} from '../src/index'

const tokenNames = Object.fromEntries(
  Object.entries(StreamToken).map(([name, value]) => [value, name]),
) as Record<StreamTokenType, string>

const attrNames = Object.fromEntries(
  Object.entries(StreamAttr).map(([name, value]) => [value, name]),
) as Record<StreamAttrType, string>

type Event =
  | readonly ['open', string]
  | readonly ['close', string]
  | readonly ['text', string]
  | readonly ['attr', string, string]

function collectEvents(input: string, chunkSize = 0): Event[] {
  const events: Event[] = []
  const stream = createMarkdownStream({
    open(token) {
      events.push(['open', tokenNames[token]!])
    },
    close(token) {
      events.push(['close', tokenNames[token]!])
    },
    text(value) {
      const last = events[events.length - 1]
      if (last && last[0] === 'text') {
        events[events.length - 1] = ['text', last[1] + value]
      } else {
        events.push(['text', value])
      }
    },
    attr(attr, value) {
      events.push(['attr', attrNames[attr]!, value])
    },
  })
  if (chunkSize <= 0) {
    stream.write(input)
  } else {
    for (let i = 0; i < input.length; i += chunkSize) {
      stream.write(input.slice(i, i + chunkSize))
    }
  }
  stream.end()
  return events
}

function assertBalanced(events: readonly Event[]): void {
  const stack: string[] = []
  for (const event of events) {
    if (event[0] === 'open') {
      stack.push(event[1])
    } else if (event[0] === 'close') {
      const top = stack.pop()
      expect(event[1]).toBe(top)
    }
  }
  expect(stack).toEqual([])
}

type BlockEvent = readonly ['open' | 'close', string, number]
interface BlockSpan {
  token: string
  start: number
  end: number
  events: Event[]
}

function appendMerged(list: Event[], event: Event): void {
  const last = list[list.length - 1]
  if (event[0] === 'text' && last !== undefined && last[0] === 'text') {
    list[list.length - 1] = ['text', last[1] + event[1]]
  } else {
    list.push(event)
  }
}

function collectWithBlocks(
  input: string,
  chunkSize = 0,
): { events: Event[]; blocks: BlockEvent[]; spans: BlockSpan[] } {
  const events: Event[] = []
  const blocks: BlockEvent[] = []
  const spans: BlockSpan[] = []
  let openStart = -1
  let openToken = ''
  let segment: Event[] | null = null
  const stream = createMarkdownStream({
    open(token) {
      const event: Event = ['open', tokenNames[token]!]
      appendMerged(events, event)
      if (segment !== null) appendMerged(segment, event)
    },
    close(token) {
      const event: Event = ['close', tokenNames[token]!]
      appendMerged(events, event)
      if (segment !== null) appendMerged(segment, event)
    },
    text(value) {
      const event: Event = ['text', value]
      appendMerged(events, event)
      if (segment !== null) appendMerged(segment, event)
    },
    attr(attr, value) {
      const event: Event = ['attr', attrNames[attr]!, value]
      appendMerged(events, event)
      if (segment !== null) appendMerged(segment, event)
    },
    block(phase, token, offset) {
      blocks.push([phase, tokenNames[token]!, offset])
      if (phase === 'open') {
        openStart = offset
        openToken = tokenNames[token]!
        segment = []
      } else if (segment !== null) {
        spans.push({ token: openToken, start: openStart, end: offset, events: segment })
        segment = null
      }
    },
  })
  if (chunkSize <= 0) {
    stream.write(input)
  } else {
    for (let i = 0; i < input.length; i += chunkSize) {
      stream.write(input.slice(i, i + chunkSize))
    }
  }
  stream.end()
  return { events, blocks, spans }
}

function stripOuterDocument(events: readonly Event[]): Event[] {
  const out = events.slice()
  if (out[0]?.[0] === 'open' && out[0][1] === 'Document') out.shift()
  const last = out[out.length - 1]
  if (last !== undefined && last[0] === 'close' && last[1] === 'Document') out.pop()
  return out
}

function topLevelTokens(events: readonly Event[]): string[] {
  const stack: string[] = []
  const tokens: string[] = []
  for (const event of events) {
    if (event[0] === 'open') {
      if (stack.length === 1 && stack[0] === 'Document') tokens.push(event[1])
      stack.push(event[1])
    } else if (event[0] === 'close') {
      stack.pop()
    }
  }
  return tokens
}

function assertBlockStructure(input: string, result: ReturnType<typeof collectWithBlocks>): void {
  let open: BlockEvent | null = null
  let prevEnd = 0
  for (const event of result.blocks) {
    const [phase, token, offset] = event
    expect(offset).toBeGreaterThanOrEqual(0)
    expect(offset).toBeLessThanOrEqual(input.length)
    if (phase === 'open') {
      expect(open).toBeNull()
      expect(offset).toBeGreaterThanOrEqual(prevEnd)
      open = event
    } else {
      expect(open).not.toBeNull()
      expect(token).toBe(open![1])
      expect(offset).toBeGreaterThanOrEqual(open![2])
      expect(offset).toBeGreaterThanOrEqual(prevEnd)
      prevEnd = offset
      open = null
    }
  }
  expect(open).toBeNull()
  const openTokens = result.blocks.filter((e) => e[0] === 'open').map((e) => e[1])
  expect(openTokens).toEqual(topLevelTokens(result.events))
}

const mixedBlockDoc = [
  '# Title',
  '',
  'Intro with **bold** and `code`.',
  '',
  '```ts',
  'const a = 1',
  '```',
  '',
  '$$',
  'E = mc^2',
  '$$',
  '',
  '$$x^2$$',
  '',
  '<div>raw html</div>',
  '',
  '::: note',
  'container body',
  ':::',
  '',
  '- one',
  '- two',
  '',
  '> quote',
  '',
  'before table',
  '| left | right |',
  '| :--- | ---: |',
  '| 1 | 2 |',
  '# After table',
  '',
  '---',
  '',
  'tail paragraph',
].join('\n')

const crlfBlockDoc = ['# Heading', '', 'para one', '', '| a |', '| - |', '| 1 |', '', 'end'].join(
  '\r\n',
)

const invalidTableDocs = [
  '| a\n| b\nnext\n',
  '| a |\n| --x |\nnext\n',
  'before\n| a\n| b\nnext\n',
  '| a\r\n| --x |\r\nnext\r\n',
]

const longLBufDoc = `# ${'a'.repeat(80)}\n\n   ${'b'.repeat(80)}\n`

const unclosedBlockCases: [string, string][] = [
  ['Paragraph', 'plain paragraph'],
  ['Paragraph', 'paragraph\nline'],
  ['Heading1', '# heading'],
  ['CodeFence', '```ts\nunclosed code'],
  ['MathBlock', '$$\nunclosed math'],
  ['HtmlBlock', '<div>unclosed html'],
  ['Container', '::: note\nunclosed container'],
  ['Blockquote', '> unclosed quote\n'],
  ['ListUnordered', '- unclosed item\n'],
  ['Table', '| a |\n| - |\n| 1 |'],
]

const blockDocs = [
  mixedBlockDoc,
  crlfBlockDoc,
  ...invalidTableDocs,
  longLBufDoc,
  ...unclosedBlockCases.map(([, input]) => input),
]

describe('createMarkdownStream 事件流', () => {
  it('覆盖标题、行内格式、代码、链接、图片、自动链接与裸 URL', () => {
    const md = [
      '# Title',
      '',
      'A **bold** *em* _u_ __ub__ ~~del~~ `code` $x^2$ [site](https://example.com) ![pic](https://example.com/a.png) <https://example.com/auto> https://example.com/bare.',
    ].join('\n')

    const events = collectEvents(md)
    assertBalanced(events)

    expect(events).toEqual([
      ['open', 'Document'],
      ['open', 'Heading1'],
      ['text', 'Title'],
      ['close', 'Heading1'],
      ['open', 'Paragraph'],
      ['text', 'A '],
      ['open', 'Strong'],
      ['text', 'bold'],
      ['close', 'Strong'],
      ['text', ' '],
      ['open', 'Emphasis'],
      ['text', 'em'],
      ['close', 'Emphasis'],
      ['text', ' '],
      ['open', 'Emphasis'],
      ['text', 'u'],
      ['close', 'Emphasis'],
      ['text', ' '],
      ['open', 'Strong'],
      ['text', 'ub'],
      ['close', 'Strong'],
      ['text', ' '],
      ['open', 'Strikethrough'],
      ['text', 'del'],
      ['close', 'Strikethrough'],
      ['text', ' '],
      ['open', 'CodeInline'],
      ['text', 'code'],
      ['close', 'CodeInline'],
      ['text', ' '],
      ['open', 'MathInline'],
      ['text', 'x^2'],
      ['close', 'MathInline'],
      ['text', ' '],
      ['open', 'Link'],
      ['text', 'site'],
      ['attr', 'Href', 'https://example.com'],
      ['close', 'Link'],
      ['text', ' '],
      ['open', 'Image'],
      ['text', 'pic'],
      ['attr', 'Src', 'https://example.com/a.png'],
      ['close', 'Image'],
      ['text', ' '],
      ['open', 'Autolink'],
      ['attr', 'Href', 'https://example.com/auto'],
      ['text', 'https://example.com/auto'],
      ['close', 'Autolink'],
      ['text', ' '],
      ['open', 'Autolink'],
      ['attr', 'Href', 'https://example.com/bare'],
      ['text', 'https://example.com/bare'],
      ['close', 'Autolink'],
      ['text', '.'],
      ['close', 'Paragraph'],
      ['close', 'Document'],
    ])
  })

  it('覆盖引用、无序/有序嵌套列表、任务复选框', () => {
    const md = [
      '- one',
      '  - nested',
      '- [x] done',
      '- [ ] todo',
      '',
      '3. third',
      '4. fourth',
      '',
      '> quote 1',
      '>',
      '> quote 2',
    ].join('\n')

    const events = collectEvents(md)
    assertBalanced(events)
    expect(events).toContainEqual(['attr', 'Checked', 'true'])
    expect(events).toContainEqual(['attr', 'Checked', 'false'])
    expect(events).toContainEqual(['attr', 'Start', '3'])
    expect(events).toContainEqual(['open', 'Blockquote'])
    expect(events.filter((e) => e[0] === 'open' && e[1] === 'ListUnordered')).toHaveLength(2)
    expect(events.filter((e) => e[0] === 'open' && e[1] === 'ListOrdered')).toHaveLength(1)
  })

  it('覆盖围栏代码块、缩进代码块、数学块、自定义容器、表格、HTML 与分隔线', () => {
    const md = [
      '```ts',
      'const a = 1',
      '```',
      '',
      '    indented()',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '::: note',
      'body',
      ':::',
      '',
      '| l | c | r |',
      '| :-- | :-: | --: |',
      '| 1 | **2** | `3` |',
      '',
      '<div>raw</div>',
      '',
      'inline <kbd>k</kbd>',
      '',
      '---',
      '',
      'line1\\',
      'line2 \\*ok\\*',
    ].join('\n')

    const events = collectEvents(md)
    assertBalanced(events)
    expect(events).toContainEqual(['attr', 'Lang', 'ts'])
    expect(events).toContainEqual(['open', 'CodeBlock'])
    expect(events).toContainEqual(['open', 'MathBlock'])
    expect(events).toContainEqual(['attr', 'Name', 'note'])
    expect(events).toContainEqual(['attr', 'Align', 'left'])
    expect(events).toContainEqual(['attr', 'Align', 'center'])
    expect(events).toContainEqual(['attr', 'Align', 'right'])
    expect(events).toContainEqual(['open', 'TableHeaderCell'])
    expect(events).toContainEqual(['open', 'TableCell'])
    expect(events).toContainEqual(['open', 'HtmlBlock'])
    expect(events).toContainEqual(['open', 'HtmlInline'])
    expect(events).toContainEqual(['open', 'ThematicBreak'])
    expect(events).toContainEqual(['open', 'LineBreak'])
    expect(events).toContainEqual(['text', 'line2 *ok*'])
  })

  it('在 1/2/4/8/16 字符分片与整篇输入下保持事件流一致且严格配对', () => {
    const doc = createBenchmarkDocument(4 * 1024).text
    const baseline = collectEvents(doc, 0)
    assertBalanced(baseline)

    for (const size of [1, 2, 4, 8, 16]) {
      const chunked = collectEvents(doc, size)
      assertBalanced(chunked)
      expect(chunked).toEqual(baseline)
    }
  })

  it('跨边界拆分多字符语法（**、~~、$$、:::、```、链接、表格、裸 URL、HTML）结果一致', () => {
    const cases = [
      '**bold** and ~~del~~ and foo_bar_baz',
      '$$\na + b\n$$\n',
      '::: thinking\n**step**\n:::\n',
      '```js\nconst x = 1\n```\n',
      '[title](https://en.wikipedia.org/wiki/Foo_(bar))',
      '![alt](https://example.com/a.png)',
      '| a | b |\n| :- | -: |\n| 1 | 2 |\n',
      'visit https://example.com/path/1 and http://example.com/2!',
      '<div>block</div>\n\n<kbd>inline</kbd>',
    ]

    for (const sample of cases) {
      const baseline = collectEvents(sample, 0)
      assertBalanced(baseline)
      for (const size of [1, 2, 3, 4]) {
        const chunked = collectEvents(sample, size)
        assertBalanced(chunked)
        expect(chunked).toEqual(baseline)
      }
    }
  })

  it('未闭合语法与空输入仍保证栈配对平衡', () => {
    expect(collectEvents('')).toEqual([])
    const unclosed = [
      'Unclosed **bold and ~~del and `code\n\n# after',
      '```ts\nno closing fence',
      '$$\nno closing math',
      '::: open\nno close',
      '[label](https://incomplete',
      '<div unclosed',
      'trailing http',
      'trailing \\',
      '- [x',
    ]
    for (const sample of unclosed) {
      for (const size of [0, 1, 2, 4]) {
        const events = collectEvents(sample, size)
        assertBalanced(events)
      }
    }
  })

  it('支持 reset() 复用实例且不泄漏上一轮状态', () => {
    const events: Event[] = []
    const stream = createMarkdownStream({
      open(token) {
        events.push(['open', tokenNames[token]!])
      },
      close(token) {
        events.push(['close', tokenNames[token]!])
      },
      text(value) {
        events.push(['text', value])
      },
      attr(attr, value) {
        events.push(['attr', attrNames[attr]!, value])
      },
    })

    stream.write('```ts\nunclosed code')
    stream.reset()
    events.length = 0
    stream.write('# fresh\n')
    stream.end()

    assertBalanced(events)
    expect(events).toEqual([
      ['open', 'Document'],
      ['open', 'Heading1'],
      ['text', 'fresh'],
      ['close', 'Heading1'],
      ['close', 'Document'],
    ])
  })

  it('允许省略可选 attr 回调', () => {
    let opens = 0
    let closes = 0
    const stream = createMarkdownStream({
      open() {
        opens++
      },
      close() {
        closes++
      },
      text() {},
    })
    stream.write(
      '```ts\nconst x = 1\n```\n\n[a](https://example.com) ![b](https://example.com/i.png)',
    )
    stream.end()
    expect(opens).toBe(closes)
    expect(opens).toBeGreaterThan(0)
  })

  it('长活跃块场景下事件流严格平衡', () => {
    for (const scenario of longBlockScenarios) {
      const sample = scenario.build(60)
      const events = collectEvents(sample, 16)
      assertBalanced(events)
    }
  })

  it('回归：深层嵌套块栈与内联栈扩容不越界且严格配对', () => {
    const deepBq = `${'> '.repeat(40)}deep`
    const deepIn = `${'['.repeat(40)}x${'](u)'.repeat(40)}`
    for (const sample of [deepBq, deepIn]) {
      const base = collectEvents(sample, 0)
      assertBalanced(base)
      expect(base.filter((e) => e[0] === 'open' && e[1] === 'Blockquote').length).toBe(
        sample === deepBq ? 40 : 0,
      )
      if (sample === deepIn) {
        expect(base.filter((e) => e[0] === 'open' && e[1] === 'Link').length).toBe(40)
        expect(base.filter((e) => e[0] === 'close' && e[1] === 'Link').length).toBe(40)
      }
      for (const size of [1, 2, 4, 8, 16]) {
        const chunked = collectEvents(sample, size)
        assertBalanced(chunked)
        expect(chunked).toEqual(base)
      }
    }
  })

  it('回归：enterIn 不覆写 M_TASK（- [x、- [x]\\n 与长前导空白任务项）', () => {
    const cases = ['- [x', '- [x]\n', `- ${' '.repeat(70)}[x] done\n`]
    for (const sample of cases) {
      const base = collectEvents(sample, 0)
      assertBalanced(base)
      for (const size of [1, 2, 4, 8, 16]) {
        const chunked = collectEvents(sample, size)
        assertBalanced(chunked)
        expect(chunked).toEqual(base)
      }
    }
    expect(collectEvents('- [x]\n')).toContainEqual(['attr', 'Checked', 'true'])
    expect(collectEvents(`- ${' '.repeat(70)}[x] done\n`)).toContainEqual([
      'attr',
      'Checked',
      'true',
    ])
    expect(collectEvents(`- ${' '.repeat(70)}[x] done\n`)).toContainEqual(['text', 'done\n'])
    expect(collectEvents('- [x')).toContainEqual(['open', 'Link'])
    expect(collectEvents('- [x')).toContainEqual(['text', 'x'])
  })

  it('回归：跨行未闭合 $ 在任意分片下行为一致', () => {
    const sample = 'a $x\ny$'
    const base = collectEvents(sample, 0)
    assertBalanced(base)
    for (const size of [1, 2, 4, 8, 16]) {
      const chunked = collectEvents(sample, size)
      assertBalanced(chunked)
      expect(chunked).toEqual(base)
    }
  })

  it('回归：end() 回退非表格表头时不丢失后续 | b 行', () => {
    const sample = '| a\n| b'
    const base = collectEvents(sample, 0)
    assertBalanced(base)
    expect(
      base
        .filter((e) => e[0] === 'text')
        .map((e) => e[1])
        .join(''),
    ).toContain('| a')
    expect(
      base
        .filter((e) => e[0] === 'text')
        .map((e) => e[1])
        .join(''),
    ).toContain('| b')
    for (const size of [1, 2, 4, 8, 16]) {
      const chunked = collectEvents(sample, size)
      assertBalanced(chunked)
      expect(chunked).toEqual(base)
    }
  })

  it('回归：ATX 标题遇硬换行闭合标题，表格单元格分隔符清理临时缓冲', () => {
    const text70 = 'a'.repeat(70)
    const heading = `# ${text70}\\\nnext\n`
    const hBase = collectEvents(heading, 0)
    assertBalanced(hBase)
    expect(hBase).toContainEqual(['open', 'Heading1'])
    expect(hBase).toContainEqual(['open', 'Paragraph'])
    expect(hBase).toContainEqual(['text', 'next\n'])
    for (const size of [1, 2, 4, 8, 16]) {
      const evs = collectEvents(heading, size)
      assertBalanced(evs)
      const hCloseIdx = evs.findIndex((e) => e[0] === 'close' && e[1] === 'Heading1')
      const pOpenIdx = evs.findIndex((e) => e[0] === 'open' && e[1] === 'Paragraph')
      expect(hCloseIdx).toBeGreaterThan(-1)
      expect(pOpenIdx).toBeGreaterThan(hCloseIdx)
      if (size !== 16) expect(evs).toContainEqual(['open', 'LineBreak'])
      expect(evs).toContainEqual(['text', 'next\n'])
    }
    // 显式触发 wInline 与 flushPend 两条 \\\n 硬换行闭合 ATX 标题分支
    for (const parts of [
      [`# ${text70}`, '\\\nnext\n'],
      [`# ${text70}\\`, '\nnext\n'],
    ]) {
      const evs: Event[] = []
      const s = createMarkdownStream({
        open: (t) => evs.push(['open', tokenNames[t]!]),
        close: (t) => evs.push(['close', tokenNames[t]!]),
        text: (v) => evs.push(['text', v]),
      })
      for (const p of parts) s.write(p)
      s.end()
      assertBalanced(evs)
      expect(evs).toContainEqual(['open', 'LineBreak'])
      const hCloseIdx = evs.findIndex((e) => e[0] === 'close' && e[1] === 'Heading1')
      const pOpenIdx = evs.findIndex((e) => e[0] === 'open' && e[1] === 'Paragraph')
      expect(hCloseIdx).toBeGreaterThan(-1)
      expect(pOpenIdx).toBeGreaterThan(hCloseIdx)
    }

    const table = '| a | b |\n| - | - |\n| <tag | a>b |\n| [l](http://x | c)d |\n| `code | e`f |\n'
    const tBase = collectEvents(table, 0)
    assertBalanced(tBase)
    expect(tBase).toContainEqual(['text', 'a>b '])
    expect(tBase).toContainEqual(['text', 'c)d '])
    expect(tBase).toContainEqual(['text', 'e'])
    expect(tBase).toContainEqual(['text', 'f '])
    for (const size of [1, 2, 4, 8, 16]) {
      const chunked = collectEvents(table, size)
      assertBalanced(chunked)
      expect(chunked).toEqual(tBase)
    }
  })

  it('block 钩子：顶层块配对、偏移合法且仅顶层触发，不改变原有事件', () => {
    for (const input of blockDocs) {
      const result = collectWithBlocks(input)
      assertBlockStructure(input, result)
      expect(result.events).toEqual(collectEvents(input, 0))
    }
    const mixed = collectWithBlocks(mixedBlockDoc)
    const tokens = mixed.blocks.filter((e) => e[0] === 'open').map((e) => e[1])
    expect(tokens).toEqual([
      'Heading1',
      'Paragraph',
      'CodeFence',
      'MathBlock',
      'MathBlock',
      'HtmlBlock',
      'Container',
      'ListUnordered',
      'Blockquote',
      'Paragraph',
      'Table',
      'Heading1',
      'ThematicBreak',
      'Paragraph',
    ])
    expect(tokens).not.toContain('Document')
    expect(tokens).not.toContain('ListItem')
    expect(tokens).not.toContain('TableRow')
    expect(tokens).not.toContain('TableCell')
  })

  it('block 钩子：段落/标题/表格/围栏/容器与 CRLF 精确边界偏移', () => {
    const expectSpans = (input: string, expected: BlockSpan[]) => {
      const result = collectWithBlocks(input, 0)
      expect(result.blocks).toEqual(
        expected.flatMap((span) => [
          ['open', span.token, span.start],
          ['close', span.token, span.end],
        ]),
      )
    }
    expectSpans('para one\n\npara two\n', [
      { token: 'Paragraph', start: 0, end: 9, events: [] },
      { token: 'Paragraph', start: 10, end: 19, events: [] },
    ])
    expectSpans('# H\n\nbody\n', [
      { token: 'Heading1', start: 0, end: 4, events: [] },
      { token: 'Paragraph', start: 5, end: 10, events: [] },
    ])
    expectSpans('| a |\n| - |\n| 1 |\nafter\n', [
      { token: 'Table', start: 0, end: 18, events: [] },
      { token: 'Paragraph', start: 18, end: 24, events: [] },
    ])
    expectSpans('```ts\nx\n```\nnext\n', [
      { token: 'CodeFence', start: 0, end: 12, events: [] },
      { token: 'Paragraph', start: 12, end: 17, events: [] },
    ])
    expectSpans('::: note\nbody\n:::\nafter\n', [
      { token: 'Container', start: 0, end: 18, events: [] },
      { token: 'Paragraph', start: 18, end: 24, events: [] },
    ])
    expectSpans('para\r\n\r\n# H\r\n', [
      { token: 'Paragraph', start: 0, end: 6, events: [] },
      { token: 'Heading1', start: 8, end: 13, events: [] },
    ])
  })

  it('block 钩子：任意分片下事件序列完全一致', () => {
    for (const input of blockDocs) {
      const base = collectWithBlocks(input, 0).blocks
      for (const size of [1, 2, 3, 4, 5, 8, 16]) {
        expect(collectWithBlocks(input, size).blocks).toEqual(base)
      }
    }
  })

  it('block 钩子：每个顶层块 slice 独立重放与块内事件一致', () => {
    for (const input of blockDocs) {
      const result = collectWithBlocks(input, 0)
      expect(result.spans.length).toBeGreaterThan(0)
      for (const span of result.spans) {
        const slice = input.slice(span.start, span.end)
        expect(stripOuterDocument(collectEvents(slice, 0))).toEqual(span.events)
      }
    }
  })

  it('block 钩子：未闭合顶层块在 end 时以输入总长度闭合', () => {
    for (const [token, input] of unclosedBlockCases) {
      const result = collectWithBlocks(input, 0)
      assertBlockStructure(input, result)
      expect(result.blocks[0]).toEqual(['open', token, 0])
      expect(result.blocks[result.blocks.length - 1]).toEqual(['close', token, input.length])
    }
  })

  it('block 钩子：open 先于 open(token)，close 后于 close(token)', () => {
    const log: string[] = []
    const stream = createMarkdownStream({
      open(token) {
        log.push(`open:${tokenNames[token]}`)
      },
      close(token) {
        log.push(`close:${tokenNames[token]}`)
      },
      text(value) {
        log.push(`text:${value}`)
      },
      attr(attr, value) {
        log.push(`attr:${attrNames[attr]}=${value}`)
      },
      block(phase, token, offset) {
        log.push(`block-${phase}:${tokenNames[token]}@${offset}`)
      },
    })
    stream.write('# h\n\n---\n\np')
    stream.end()
    expect(log).toEqual([
      'open:Document',
      'block-open:Heading1@0',
      'open:Heading1',
      'text:h',
      'close:Heading1',
      'block-close:Heading1@4',
      'block-open:ThematicBreak@5',
      'open:ThematicBreak',
      'close:ThematicBreak',
      'block-close:ThematicBreak@9',
      'block-open:Paragraph@10',
      'open:Paragraph',
      'text:p',
      'close:Paragraph',
      'block-close:Paragraph@11',
      'close:Document',
    ])
  })

  it('block 钩子可与 attr/text 同时使用，空输入不触发，reset 后偏移归零', () => {
    let emptyCalls = 0
    const empty = createMarkdownStream({
      open() {},
      close() {},
      text() {},
      block() {
        emptyCalls++
      },
    })
    empty.write('')
    empty.end()
    expect(emptyCalls).toBe(0)

    const blocks: BlockEvent[] = []
    const attrLog: string[] = []
    const stream = createMarkdownStream({
      open() {},
      close() {},
      text() {},
      attr(attr, value) {
        attrLog.push(`${attrNames[attr]}=${value}`)
      },
      block(phase, token, offset) {
        blocks.push([phase, tokenNames[token]!, offset])
      },
    })
    stream.write('```ts\nunclosed')
    stream.reset()
    blocks.length = 0
    attrLog.length = 0
    stream.write('# h\n\np')
    stream.end()
    expect(blocks).toEqual([
      ['open', 'Heading1', 0],
      ['close', 'Heading1', 4],
      ['open', 'Paragraph', 5],
      ['close', 'Paragraph', 6],
    ])
    expect(attrLog).toEqual([])

    blocks.length = 0
    attrLog.length = 0
    stream.write('```ts\nx\n```\n')
    stream.end()
    expect(attrLog).toEqual(['Lang=ts'])
    expect(blocks).toEqual([
      ['open', 'CodeFence', 0],
      ['close', 'CodeFence', 12],
    ])
  })
})
