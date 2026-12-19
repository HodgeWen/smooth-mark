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
})
