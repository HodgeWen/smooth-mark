import { describe, expect, it } from 'vite-plus/test'
import { container } from '../src/container'
import { gfm } from '../src/gfm'
import { html } from '../src/html'
import { math } from '../src/math'
import type {
  BlockNode,
  BlockquoteNode,
  ContainerNode,
  ListNode,
  MarkdownNode,
  TableNode,
} from '../src/model'
import { getBlockBounds, parseBlocks } from '../src/parser'

const extensions = [gfm(), math(), html(), container()]

/** 支持续解析的容器块类型。 */
const resumeTypes = new Set(['list', 'blockquote', 'container', 'table'])

type ResumeContainerNode = ListNode | BlockquoteNode | ContainerNode | TableNode

function isResumeContainer(node: BlockNode): node is ResumeContainerNode {
  return resumeTypes.has(node.type)
}

const documents: string[] = [
  // 无序列表
  ['- alpha item', '- beta item', '- gamma item'].join('\n'),
  // 有序列表，起始编号非 1；前置段落覆盖「去掉前面无关块」
  ['intro paragraph', '', '3. first', '4. second', '5. third'].join('\n'),
  // 松散列表：项目内与项目间都有空行
  ['- first item', '', '  continued first', '', '- second item'].join('\n'),
  // 嵌套列表
  ['- outer one', '  - inner one', '  - inner two', '    - deep item', '- outer two'].join('\n'),
  // 行首无缩进惰性续行
  ['- lazy item', 'lazy continuation line', '- next item', 'another lazy line'].join('\n'),
  // 项目内含围栏代码与空行
  ['- code item', '', '  ```', '  fenced code', '  ```', '', '- next item', '- last item'].join(
    '\n',
  ),
  // 任务列表
  ['- [ ] open task', '- [x] done task', '- normal item'].join('\n'),
  // 引用块：`>` 空行、内部列表与代码，尾部惰性行不收编
  [
    '> quoted text',
    '> continued quote',
    '>',
    '> - list in quote',
    '>   lazy in item',
    '>',
    '> ```',
    '> code fence',
    '> ```',
    'outside paragraph',
  ].join('\n'),
  // 引用块尾部惰性续行被收编
  [
    'before block',
    '',
    '> only quote',
    '>',
    '> - one',
    '> - two',
    '  lazy tail',
    '',
    'after block',
  ].join('\n'),
  // 容器：多个段落
  ['::: thinking', 'first thought', '', 'second thought', ':::', 'after container'].join('\n'),
  // 嵌套同名容器
  [
    '::: thinking',
    'before nest',
    '::: thinking',
    'nested thought',
    ':::',
    'after nest',
    ':::',
    'tail paragraph',
  ].join('\n'),
  // 内部围栏代码里的 ::: 行
  [
    '::: thinking',
    'para before',
    '',
    '```',
    '::: inside fence',
    '```',
    '',
    'para after',
    ':::',
  ].join('\n'),
  // 未闭合容器
  ['::: thinking', 'unclosed body', '', 'still body'].join('\n'),
  // 表格：多行正文与后续段落
  [
    '| head a | head b |',
    '| :--- | ---: |',
    '| cell 1 | cell 2 |',
    '| cell 3 | cell 4 |',
    '',
    'paragraph after table',
  ].join('\n'),
  // 组合：段落 + 引用 + 表格 + 未闭合容器
  [
    'opening paragraph',
    '',
    '> quote before table',
    '',
    '| h1 | h2 |',
    '| --- | --- |',
    '| a | b |',
    '',
    '::: thinking',
    'container tail',
  ].join('\n'),
]

describe('块级续解析', () => {
  it('固定文档每个切分点的续解析与完整解析一致', () => {
    for (const doc of documents) verifyDocument(doc)
  })

  it('随机组合文档全部切分点与完整解析一致', () => {
    for (let index = 0; index < 200; index++) {
      const random = createRandom(0x85ebca6b ^ (index * 0x9e3779b1))
      verifyDocument(generateDocument(random))
    }
  })
})

/** 模拟流式对接：以上一个切分点的旧块与子块起点构造提示，对照同前缀的完整解析。 */
function verifyDocument(doc: string): void {
  let kPrev = 0
  for (const k of cutPoints(doc)) {
    if (k <= kPrev) continue
    const prev = parseBlocks(doc.slice(0, kPrev), { closed: false, extensions })
    const block = prev.nodes[prev.nodes.length - 1]
    const bounds = block === undefined ? undefined : getBlockBounds(block)
    if (block !== undefined && bounds !== undefined && isResumeContainer(block)) {
      const children = block.children
      const settled = doc.charCodeAt(kPrev - 1) === 10
      const width = settled ? 1 : 2
      let from = Math.max(0, children.length - width)
      while (from > 0 && !children[from - 1].closed) from--
      if (from > 0) {
        // 列表与引用的窗口首行能重新派发同一容器；容器与表格必须从块首行给出源码。
        const windowed = block.type === 'list' || block.type === 'blockquote'
        const blockStart = prev.starts[prev.nodes.length - 1]
        const w = windowed ? bounds.childStarts[from] : blockStart
        const resumed = parseBlocks(doc.slice(w, k), {
          closed: false,
          extensions,
          resume: {
            at: 0,
            node: block,
            // 子块起点相对块真实起点；窗口起点与块首的差即续解析源码坐标平移量。
            childStarts: bounds.childStarts.map((value) => value - blockStart),
            from,
            shift: w - blockStart,
          },
        })
        const full = parseBlocks(doc.slice(0, k), { closed: false, extensions })
        expect(normalize(resumed.nodes)).toEqual(normalize(full.nodes.slice(prev.nodes.length - 1)))

        // 窗口之前的子块必须复用旧节点对象。
        const resumedBlock = resumed.nodes[0]
        expect(isResumeContainer(resumedBlock)).toBe(true)
        if (isResumeContainer(resumedBlock)) {
          for (let index = 0; index < from; index++) {
            expect(resumedBlock.children[index]).toBe(children[index])
          }
          // 子块起点与 children 平行且单调不减。
          const resumedBounds = getBlockBounds(resumedBlock)
          expect(resumedBounds?.childStarts).toHaveLength(resumedBlock.children.length)
          const starts = resumedBounds?.childStarts ?? []
          for (let index = 1; index < starts.length; index++) {
            expect(starts[index]).toBeGreaterThanOrEqual(starts[index - 1])
          }
        }
      }
    }
    kPrev = k
  }
}

/** 每行结束处、换行符前、行中各为一个切分点，外加文档末尾。 */
function cutPoints(doc: string): number[] {
  const points = new Set<number>([doc.length])
  let start = 0
  while (start < doc.length) {
    const lineBreak = doc.indexOf('\n', start)
    if (lineBreak < 0) break
    points.add(lineBreak + 1)
    points.add(lineBreak)
    if (lineBreak > start + 1) points.add(start + ((lineBreak - start) >> 1))
    start = lineBreak + 1
  }
  return [...points].sort((a, b) => a - b)
}

const fragments: string[][] = [
  ['- plain item', '- second item', '- third item'],
  ['3. ordered first', '4. ordered second', '5. ordered third'],
  ['- loose alpha', '', '  continued alpha', '', '- loose beta'],
  ['- outer item', '  - inner one', '  - inner two', '- outer two'],
  ['- lazy item', 'lazy continuation', '- next item', 'more lazy text'],
  ['- code item', '', '  ```', '  code line', '  ```', '', '- after code'],
  ['- [ ] open task', '- [x] done task', '- plain task'],
  [
    '> quoted line',
    '> more quote',
    '>',
    '> - in quote',
    '>   lazy item line',
    '>',
    '> ```',
    '> fence body',
    '> ```',
  ],
  ['::: thinking', 'thought one', '', 'thought two', ':::'],
  ['::: thinking', 'before nest', '::: thinking', 'nested thought', ':::', 'after nest', ':::'],
  ['::: thinking', 'para before', '', '```', '::: inside fence', '```', '', 'para after', ':::'],
  ['::: thinking', 'unclosed body', 'second body line'],
  [
    '| head a | head b |',
    '| --- | :---: |',
    '| cell one | cell two |',
    '| cell three | cell four |',
  ],
  ['plain paragraph line', 'second paragraph line'],
  ['### heading title', '', 'paragraph body'],
  ['```', 'bare fence body', '```'],
]

/** 随机拼接 2-4 个片段，片段间插 0-2 个空行，偶尔给片段整体加 1-2 列缩进。 */
function generateDocument(random: () => number): string {
  const count = 2 + Math.floor(random() * 3)
  let doc = ''
  for (let index = 0; index < count; index++) {
    const fragment = fragments[Math.floor(random() * fragments.length)]
    const indent = random() < 0.3 ? ' '.repeat(1 + Math.floor(random() * 2)) : ''
    if (doc !== '') doc += '\n'.repeat(1 + Math.floor(random() * 3))
    doc += fragment.map((line) => (line === '' ? line : indent + line)).join('\n')
  }
  return doc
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

/** 32 位 LCG，固定种子保证随机文档可复现。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}
