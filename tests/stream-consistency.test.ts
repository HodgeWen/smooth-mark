import { describe, expect, it } from 'vite-plus/test'
import { createMarkdownEngine, type MarkdownNode } from '../src/index'
import { gfm } from '../src/gfm'

const extensions = [gfm()]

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

const chunkSizes = [1, 2, 3, 4, 7, 16]

describe('流式分片一致性', () => {
  it('固定 1/2/3/4/7/16 字符切分与一次性 update 一致', () => {
    for (const source of documents) {
      const reference = normalize(oneShot(source))
      for (const size of chunkSizes) {
        expect(normalize(streamed(source, () => size))).toEqual(reference)
      }
    }
  })

  it('≥100 组固定种子随机切分与一次性 update 一致', () => {
    for (const [documentIndex, source] of documents.entries()) {
      const reference = normalize(oneShot(source))
      for (let group = 0; group < 120; group++) {
        const random = createRandom(0x51ed270b ^ (documentIndex * 0x9e3779b1) ^ group)
        expect(normalize(streamed(source, () => 1 + Math.floor(random() * 12)))).toEqual(reference)
      }
    }
  })
})

function oneShot(source: string): readonly MarkdownNode[] {
  const engine = createMarkdownEngine({ extensions })
  engine.update(source)
  return engine.nodes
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
