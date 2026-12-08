import { describe, expect, it } from 'vite-plus/test'
import { parseBlocks } from '../src/parser'
import {
  container,
  createMarkdownEngine,
  gfm,
  html,
  math,
  parseMarkdown,
  type MarkdownNode,
} from '../src/index'

const extensions = [gfm()]
const fullExtensions = [gfm(), math(), html(), container()]

const documents = [
  [
    '# ATX *title*',
    '',
    'Paragraph with **strong**, *em*, `code`, [link](https://e.com "t"),',
    '![alt](/i.png), <https://auto>, <a@b.c>, \\*escape\\*, &amp; and hard  ',
    'break.',
    '',
    'Setext',
    '---',
    '',
    '> quote line',
    '> continued',
  ].join('\n'),
  [
    '- item one',
    '- item two',
    '  - nested *a*',
    '  - nested b',
    '',
    '1. ordered',
    '2. second',
    '',
    '> quote',
    '>',
    '> - list in quote',
    '>   continued',
    '>',
    '> ```',
    '> code',
    '> ```',
  ].join('\n'),
  [
    '```ts title',
    'const a = 1',
    '```',
    '',
    '~~~',
    'tilde',
    '~~~',
    '',
    '    indented',
    '      more',
    '',
    '***',
    '',
    'after',
  ].join('\n'),
  [
    '[ref]: https://example.com "Title"',
    '[dup]: /first',
    '',
    'Text [ref], [text][dup], [collapsed][].',
    '',
    '> [q]: /quoted',
    '>',
    '> quote [q]',
    '',
    '[collapsed]: /c',
  ].join('\n'),
  [
    '| left | center | right |',
    '| :--- | :---: | ---: |',
    '| a ~~x~~ | `code` | [l](/u) |',
    '| www.example.com | foo@example.com | https://example.com/a_(b). |',
    '',
    '| f\\|oo |',
    '| --- |',
    '| b `\\|` az |',
    '',
    'Bare www.google.com/search?q=commonmark&hl; and www.example.com/a]',
    'a.b-c_d@a.b_ foo/bar@example.com foo@a_b.c.d.',
    '',
    '- [ ] todo',
    '- [x] done',
    '- normal',
    '',
    'Bare https://example.com/x, www.example.com and foo@example.com.',
  ].join('\n'),
  '[only]: /url "final title"\n',
  '# CRLF\r\n\r\n- a\r\n- b\r\n\r\n> q\r\n',
  'par\n  - nested\n#h\n- \n',
  '-\n\n  - b\n',
]

/** 不变量用例的文档集：现有文档加上各边界形态与让续解析真正触发的长结构。 */
const invariantDocuments = [
  ...documents,
  [
    '  ```',
    '  indented fence',
    '  ```',
    '',
    '\tcode\tline',
    '',
    '```ts',
    '  ```',
    '``` ',
    '',
    '| a | b |',
    '| --- | --- |',
    '| x | y |',
  ].join('\n'),
  '```\r\ncode line\r\n\r\n- a\r\n- b\r\n',
  ['- outer', '  - inner one', '    deep text', '  - inner two', '- back'].join('\n'),
  ['> first quote', '> continued lazy', '>', '> second', 'still lazy', '> > nested quote'].join(
    '\n',
  ),
  [
    '::: thinking topic="why"',
    'reasoning **body**',
    ':::',
    '',
    '::: note',
    '::: inner',
    'deep',
    ':::',
    ':::',
  ].join('\n'),
  longListDocument(60),
  longQuoteDocument(60),
  longContainerDocument(40),
  longTableDocument(40),
  // 危险位置切分形态：实体候选、悬空转义、真前缀尾词、链接括号与标题、悬挂标点。
  [
    'Entities &am p; and &#1 69; end, escapes a\\. plus a\\\\ b, prefixes ww w.exa.',
    'Links [a](b(c ) and titled [a](/url "ti tle") stay, abc   breaks, abc . dots.',
    'see www. example, htt ps://a.b tail, https://example .co trailing.',
  ].join('\n'),
  // 带逗号、句号与数字的长句：惰性分片密集形态。
  `${'Item 12 costs 3.50 dollars, then 45 more; total 48.50. '.repeat(30)}Done.`,
]

/** 长列表：任务项、嵌套项、空行与行首无缩进的惰性续行交错出现。 */
function longListDocument(items: number): string {
  const lines: string[] = []
  for (let index = 0; index < items; index++) {
    switch (index % 4) {
      case 0:
        lines.push(`- [x] task item ${index} with [link](/url) text`)
        break
      case 1:
        lines.push(`- plain item ${index}`)
        lines.push(`  - nested item ${index}`)
        lines.push(`lazy continuation ${index}`)
        break
      case 2:
        lines.push(`- item ${index}`)
        lines.push('')
        lines.push(`  continued paragraph ${index}`)
        lines.push('')
        break
      default:
        lines.push(`- final item ${index}`)
    }
  }
  return lines.join('\n')
}

/** 长引用块：段落之间用 `>` 空行分隔，穿插行首无缩进的惰性续行。 */
function longQuoteDocument(paragraphs: number): string {
  const lines: string[] = []
  for (let index = 0; index < paragraphs; index++) {
    if (index > 0) lines.push('>')
    lines.push(`> quoted paragraph ${index} with *emphasis* text`)
    if (index % 5 === 0) lines.push(`lazy continuation ${index}`)
  }
  return lines.join('\n')
}

/** 长容器：普通段落、嵌套同名容器、内部围栏里的 `:::` 行与空行交错。 */
function longContainerDocument(sections: number): string {
  const lines: string[] = ['::: thinking']
  for (let index = 0; index < sections; index++) {
    switch (index % 4) {
      case 0:
        lines.push(`thought paragraph ${index}`)
        break
      case 1:
        lines.push('::: thinking')
        lines.push(`nested thought ${index}`)
        lines.push(':::')
        break
      case 2:
        lines.push('```')
        lines.push(`::: looks like a container inside fence ${index}`)
        lines.push('```')
        break
      default:
        lines.push(`paragraph after fence ${index}`)
        lines.push('')
    }
  }
  lines.push(':::')
  lines.push('paragraph after container')
  return lines.join('\n')
}

/** 长表格：表头与分隔行后接多行正文，最后空一行再接段落。 */
function longTableDocument(rows: number): string {
  const lines = ['| head a | head b |', '| :--- | ---: |']
  for (let index = 0; index < rows; index++) {
    lines.push(`| cell a ${index} | cell b ${index} |`)
  }
  lines.push('')
  lines.push('paragraph after table')
  return lines.join('\n')
}

const chunkSizes = [1, 2, 3, 4, 7, 16]

describe('流式分片一致性', () => {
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
        expect(normalize(streamed(source, () => 1 + Math.floor(random() * 12)))).toEqual(reference)
      }
    }
  })

  it('任意分片后中间态与非终态完整解析一致', () => {
    for (const [documentIndex, source] of invariantDocuments.entries()) {
      const random = createRandom(0xa5a5f00d ^ (documentIndex * 0x9e3779b1))
      const engine = createMarkdownEngine({ extensions: fullExtensions })
      let index = 0
      while (index < source.length) {
        const size = 1 + Math.floor(random() * 6)
        const chunk = source.slice(index, index + size)
        engine.write(chunk)
        index += chunk.length
        const prefix = source.slice(0, index)
        const expected = normalize(
          parseBlocks(prefix, { closed: false, extensions: fullExtensions }).nodes,
          true,
        )
        expect(normalize(engine.nodes, true)).toEqual(expected)
      }
    }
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

/** 32 位 LCG，固定种子保证随机切分可复现。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}
