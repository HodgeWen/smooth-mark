import { describe, expect, it } from 'vite-plus/test'
import {
  createMarkdownEngine,
  gfm,
  html,
  math,
  container,
  parseMarkdown,
  type ContainerNode,
  type MarkdownNode,
  type ParagraphNode,
  type TableNode,
  type TextNode,
} from '../src/index'
import { createContext, parseBlocks, parseInline, type InlineReuseHint } from '../src/parser'
import { adoptNode, type ReconcileState } from '../src/stream/reconcile'
import { readStreamStats } from '../src/stream'

const extensions = [gfm()]
const allExtensions = [gfm(), math(), html(), container()]

describe('行内复用零克隆检查点', () => {
  it('完全命中共享节点对象，open→closed 终态才深克隆并切换 closed', () => {
    const context = createContext(null, [], 'literal', true)
    const first = parseInline('a **b** c', context, { closed: false, streamReuse: true })
    const firstHint = context.capturedInlineReuse![0]!
    expect(first.map((node) => node.type)).toEqual(['text', 'strong', 'text'])

    context.capturedInlineReuse = []
    context.inlineReuse = [firstHint]
    context.inlineReuseIndex = 0
    const second = parseInline('a **b** c', context, { closed: false, streamReuse: true })
    expect(second).not.toBe(first)
    expect(second[0]).toBe(first[0])
    expect(second[1]).toBe(first[1])
    expect(second[2]).toBe(first[2])
    expect(context.capturedInlineReuse![0]!.readonlyNodes).toBe(true)

    context.capturedInlineReuse = []
    context.inlineReuse = [firstHint]
    context.inlineReuseIndex = 0
    const terminal = parseInline('a **b** c', context, { closed: true, streamReuse: true })
    expect(terminal[0]).not.toBe(first[0])
    expect(terminal[1]).not.toBe(first[1])
    expect(terminal.every((node) => node.closed)).toBe(true)
    expect(
      (terminal[1] as { children: MarkdownNode[] }).children.every((node) => node.closed),
    ).toBe(true)
    expect(first.every((node) => !node.closed)).toBe(true)
    expect(firstHint.nodes.every((node) => !node.closed)).toBe(true)
  })

  it('检查点命中共享前缀节点，后续解析不原地改写旧提示快照', () => {
    const context = createContext(null, [], 'literal', true)
    parseInline('a **b** c', context, { closed: false, streamReuse: true })
    const hint = context.capturedInlineReuse![0]!
    const snapshot = JSON.stringify(hint.nodes, (key, value) =>
      key === 'id' || key === 'version' ? undefined : value,
    )

    context.capturedInlineReuse = []
    context.inlineReuse = [hint]
    context.inlineReuseIndex = 0
    const second = parseInline('a **b** c d *e* f', context, { closed: false, streamReuse: true })
    expect(second[0]).toBe(hint.nodes[0])
    expect(second[1]).toBe(hint.nodes[1])
    const secondHint = context.capturedInlineReuse![0]!
    expect(secondHint.readonlyNodes).toBe(true)
    expect(
      JSON.stringify(hint.nodes, (key, value) =>
        key === 'id' || key === 'version' ? undefined : value,
      ),
    ).toBe(snapshot)

    const fresh = parseInline('a **b** c d *e* f', createContext(null, [], 'literal', true), {
      closed: false,
    })
    expect(normalize(second)).toEqual(normalize(fresh))
    expect(
      JSON.stringify(hint.nodes, (key, value) =>
        key === 'id' || key === 'version' ? undefined : value,
      ),
    ).toBe(snapshot)

    // 再次复用第二轮提示，确认反复追加不会污染历史前缀节点。
    const secondSnapshot = JSON.stringify(secondHint.nodes, (key, value) =>
      key === 'id' || key === 'version' ? undefined : value,
    )
    context.capturedInlineReuse = []
    context.inlineReuse = [secondHint]
    context.inlineReuseIndex = 0
    const third = parseInline('a **b** c d *e* f g', context, { closed: false, streamReuse: true })
    expect(second[2]).toBe(secondHint.nodes[2])
    expect(
      JSON.stringify(secondHint.nodes, (key, value) =>
        key === 'id' || key === 'version' ? undefined : value,
      ),
    ).toBe(secondSnapshot)
    const freshThird = parseInline(
      'a **b** c d *e* f g',
      createContext(null, [], 'literal', true),
      { closed: false },
    )
    expect(normalize(third)).toEqual(normalize(freshThird))
  })

  it('检查点前缀末尾文本合并时写时复制，不原地改写旧提示节点', () => {
    const shared: TextNode = { id: 1, version: 0, closed: false, type: 'text', value: 'a' }
    const hint: InlineReuseHint = {
      source: 'a',
      closed: false,
      definitions: 0,
      inertAppendSafe: false,
      nodes: [shared],
      checkpoints: [{ sourceLength: 1, nodeCount: 1 }],
      readonlyNodes: true,
    }
    const context = createContext(null, [], 'literal', true)
    context.inlineReuse = [hint]
    context.inlineReuseIndex = 0
    const result = parseInline('ab', context, { closed: false, streamReuse: true })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ type: 'text', value: 'ab' })
    expect(result[0]).not.toBe(shared)
    expect(shared.value).toBe('a')
    expect(hint.nodes[0]).toBe(shared)
    expect(context.capturedInlineReuse![0]!.readonlyNodes).toBe(true)
  })

  it('连续语法分片追加内容正确且旧前缀对象保持引用与版本', () => {
    const source = '前 **粗体** 后 *斜体* 与 [链接](https://example.com) 和 `code` 尾'
    const engine = createMarkdownEngine({ extensions })
    engine.write('前 **粗体** ')
    const paragraph = engine.nodes[0] as ParagraphNode
    const strong = paragraph.children[1]!
    expect(strong.type).toBe('strong')
    const strongVersion = strong.version

    const pieces = [
      '后 ',
      '*斜',
      '体* ',
      '与 [链',
      '接](https://example.com) ',
      '和 `co',
      'de` ',
      '尾',
    ]
    let prefix = '前 **粗体** '
    for (const piece of pieces) {
      engine.write(piece)
      prefix += piece
      expect(normalize(engine.nodes, true)).toEqual(
        normalize(parseBlocks(prefix, { closed: false, extensions }).nodes, true),
      )
    }

    expect(engine.nodes[0]).toBe(paragraph)
    expect(paragraph.children[1]).toBe(strong)
    expect(strong.version).toBe(strongVersion)
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
  })
})

describe('open 提示到终态闭合复用', () => {
  const unclosedSources = ['a **bold', 'a *em', 'a `code', 'a [x](https://e.', 'a ~~gone', 'a $x']

  for (const mode of ['literal', 'optimistic'] as const) {
    it(`${mode}: end() 闭合未闭合语法与终态解析一致`, () => {
      for (const source of unclosedSources) {
        const engine = createMarkdownEngine({ extensions: allExtensions, inlineUnclosed: mode })
        engine.write(source)
        engine.end()
        const expected =
          mode === 'optimistic'
            ? parseBlocks(source, {
                closed: true,
                extensions: allExtensions,
                inlineUnclosed: 'optimistic',
              }).nodes
            : parseMarkdown(source, { extensions: allExtensions })
        expect(normalize(engine.nodes)).toEqual(normalize(expected))
        expectAllClosed(engine.nodes)
      }
    })

    it(`${mode}: 标题快路径追加后 end() 闭合整棵行内树`, () => {
      const engine = createMarkdownEngine({ extensions: allExtensions, inlineUnclosed: mode })
      engine.write('## 标题 **粗')
      engine.write('体')
      engine.end()
      const source = '## 标题 **粗体'
      const expected =
        mode === 'optimistic'
          ? parseBlocks(source, {
              closed: true,
              extensions: allExtensions,
              inlineUnclosed: 'optimistic',
            }).nodes
          : parseMarkdown(source, { extensions: allExtensions })
      expect(normalize(engine.nodes)).toEqual(normalize(expected))
      expectAllClosed(engine.nodes)
    })
  }

  it('open→closed 检查点复用克隆前缀且不污染旧提示', () => {
    const context = createContext(null, [], 'literal', true)
    const first = parseInline('a **b** c', context, { closed: false, streamReuse: true })
    const hint = context.capturedInlineReuse![0]!
    expect(first.every((node) => !node.closed)).toBe(true)
    context.capturedInlineReuse = []
    context.inlineReuse = [hint]
    context.inlineReuseIndex = 0
    const terminal = parseInline('a **b** c d', context, { closed: true, streamReuse: true })
    expect(terminal[0]).not.toBe(hint.nodes[0])
    expect(terminal[1]).not.toBe(hint.nodes[1])
    expect(terminal.every((node) => node.closed)).toBe(true)
    expect(hint.nodes.every((node) => !node.closed)).toBe(true)
    const fresh = parseInline('a **b** c d', createContext(null, [], 'literal', true), {
      closed: true,
    })
    expect(normalize(terminal)).toEqual(normalize(fresh))
  })
})

describe('标题行内快路径', () => {
  it('行中分片含行内语法且不含 # 时走快路径', () => {
    const source = '## 标题 **粗体** 与 *斜体* 及 _下划_ `code` 尾'
    const pieces = [
      '## 标题 ',
      '**粗',
      '体** ',
      '与 *斜',
      '体* ',
      '及 _下',
      '划_ ',
      '`co',
      'de` ',
      '尾',
    ]
    const engine = createMarkdownEngine({ extensions })
    const stats = readStreamStats(engine)!
    engine.write(pieces[0]!)
    const baseline = stats.reparseCount
    let prefix = pieces[0]!
    for (let index = 1; index < pieces.length; index++) {
      const piece = pieces[index]!
      engine.write(piece)
      prefix += piece
      expect(stats.reparseCount, piece).toBe(baseline)
      expect(normalize(engine.nodes, true)).toEqual(
        normalize(parseBlocks(prefix, { closed: false, extensions }).nodes, true),
      )
    }
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
  })

  it('含 # 的分片退回完整解析仍保持正确', () => {
    const pieces = ['## 标题 **粗', '** # 尾']
    const engine = createMarkdownEngine({ extensions })
    const stats = readStreamStats(engine)!
    engine.write(pieces[0]!)
    const baseline = stats.reparseCount
    engine.write(pieces[1]!)
    expect(stats.reparseCount).toBeGreaterThan(baseline)
    const source = pieces.join('')
    expect(normalize(engine.nodes)).toEqual(
      normalize(parseBlocks(source, { closed: false, extensions }).nodes),
    )

    const closing = createMarkdownEngine({ extensions })
    closing.write('## 标题 **粗')
    closing.write('** ##')
    closing.end()
    expect(normalize(closing.nodes)).toEqual(
      normalize(parseMarkdown('## 标题 **粗** ##', { extensions })),
    )
  })

  it('标题行首分片退回完整解析并正确生成新标题', () => {
    const source = '## 第一\n## 第二 **粗**'
    const engine = createMarkdownEngine({ extensions })
    engine.write('## 第一')
    engine.write('\n')
    engine.write('## 第二 **粗**')
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
  })
})

describe('表格单元格行内快路径', () => {
  it('多列表格单元格逐片追加含行内语法且不触发整块重解析', () => {
    const pieces = [
      '| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| a **bo',
      'ld** b',
      ' | c *x',
      'y* d',
      ' | e `co',
      'de` f',
    ]
    const engine = createMarkdownEngine({ extensions })
    const stats = readStreamStats(engine)!
    engine.write(pieces[0]!)
    let source = pieces[0]!
    let baseline = stats.reparseCount
    for (let index = 1; index < pieces.length; index++) {
      const piece = pieces[index]!
      const before = stats.reparseCount
      engine.write(piece)
      source += piece
      if (!piece.includes('|')) expect(stats.reparseCount, piece).toBe(before)
      if (piece.includes('|')) baseline = stats.reparseCount
      expect(normalize(engine.nodes, true)).toEqual(
        normalize(parseBlocks(source, { closed: false, extensions }).nodes, true),
      )
      expect(stats.reparseCount).toBe(baseline)
    }
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
    expect(JSON.stringify(normalize(engine.nodes))).toContain('"strong"')
    expect(JSON.stringify(normalize(engine.nodes))).toContain('"emphasis"')
    expect(JSON.stringify(normalize(engine.nodes))).toContain('"codeSpan"')
  })

  it('含 | 或 \\ 的分片退回完整解析且结果一致', () => {
    const head = '| a | b |\n| --- | --- |\n| x'
    const engine = createMarkdownEngine({ extensions })
    const stats = readStreamStats(engine)!
    engine.write(head)
    const baseline = stats.reparseCount
    engine.write('\\')
    expect(stats.reparseCount).toBeGreaterThan(baseline)
    const withEscape = `${head}\\`
    expect(normalize(engine.nodes, true)).toEqual(
      normalize(parseBlocks(withEscape, { closed: false, extensions }).nodes, true),
    )

    engine.write('| y | z **bold**')
    const source = `${withEscape}| y | z **bold**`
    expect(normalize(engine.nodes, true)).toEqual(
      normalize(parseBlocks(source, { closed: false, extensions }).nodes, true),
    )
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
  })

  it('嵌套容器中的表格不误走顶层快路径', () => {
    const head = '> | a | b |\n> | --- | --- |\n> | c'
    const engine = createMarkdownEngine({ extensions })
    const stats = readStreamStats(engine)!
    engine.write(head)
    const baseline = stats.reparseCount
    engine.write(' **x**')
    expect(stats.reparseCount).toBeGreaterThan(baseline)
    const source = `${head} **x**`
    expect(normalize(engine.nodes, true)).toEqual(
      normalize(parseBlocks(source, { closed: false, extensions }).nodes, true),
    )
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
  })

  it('正文行首演化为围栏或列表标记时退回完整解析', () => {
    const cases = [
      {
        pieces: ['| a | b |\n| --- | --- |', '\n``', '` #'],
        expectedType: 'codeBlock',
      },
      {
        pieces: ['| a | b |\n| --- | --- |\n-', ' '],
        expectedType: 'list',
      },
    ]
    for (const { pieces, expectedType } of cases) {
      const engine = createMarkdownEngine({ extensions })
      let source = ''
      for (const piece of pieces) {
        engine.write(piece)
        source += piece
        expect(normalize(engine.nodes, true)).toEqual(
          normalize(parseBlocks(source, { closed: false, extensions }).nodes, true),
        )
      }
      engine.end()
      expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
      expect(engine.nodes.some((node) => node.type === expectedType)).toBe(true)
    }
  })

  it('单元格内带前置标点的裸链接真前缀跨惰性分片不误追加', () => {
    const pieces = ['| a | b |\n| --- | --- |\n| 体* [l](htt', 'ps:/', '/e.co']
    const engine = createMarkdownEngine({ extensions })
    let source = ''
    for (const piece of pieces) {
      engine.write(piece)
      source += piece
      expect(normalize(engine.nodes, true)).toEqual(
        normalize(parseBlocks(source, { closed: false, extensions }).nodes, true),
      )
    }
    engine.end()
    expect(normalize(engine.nodes)).toEqual(normalize(parseMarkdown(source, { extensions })))
    expect(JSON.stringify(normalize(engine.nodes))).toContain('"autolink"')
  })

  it('标题与单元格在乐观未闭合代码下不把尾随空格带入内容', () => {
    const headingPieces = ['## 标题 ', '`co', ' ']
    const heading = createMarkdownEngine({
      extensions: allExtensions,
      inlineUnclosed: 'optimistic',
    })
    let headingSource = ''
    for (const piece of headingPieces) {
      heading.write(piece)
      headingSource += piece
      expect(normalize(heading.nodes, true)).toEqual(
        normalize(
          parseBlocks(headingSource, {
            closed: false,
            extensions: allExtensions,
            inlineUnclosed: 'optimistic',
          }).nodes,
          true,
        ),
      )
    }
    heading.end()
    expect(normalize(heading.nodes)).toEqual(
      normalize(
        parseBlocks(headingSource, {
          closed: true,
          extensions: allExtensions,
          inlineUnclosed: 'optimistic',
        }).nodes,
      ),
    )

    const cellPieces = ['| a |\n| --- |\n| `co', ' ']
    const cell = createMarkdownEngine({ extensions: allExtensions, inlineUnclosed: 'optimistic' })
    let cellSource = ''
    for (const piece of cellPieces) {
      cell.write(piece)
      cellSource += piece
      expect(normalize(cell.nodes, true)).toEqual(
        normalize(
          parseBlocks(cellSource, {
            closed: false,
            extensions: allExtensions,
            inlineUnclosed: 'optimistic',
          }).nodes,
          true,
        ),
      )
    }
    cell.end()
    expect(normalize(cell.nodes)).toEqual(
      normalize(
        parseBlocks(cellSource, {
          closed: true,
          extensions: allExtensions,
          inlineUnclosed: 'optimistic',
        }).nodes,
      ),
    )
  })
})

describe('reconcile 单态字段对账', () => {
  it('table align 元素相同但数组新引用不产生伪变更', () => {
    const oldTable: TableNode = {
      id: 5,
      version: 0,
      closed: false,
      type: 'table',
      align: ['left', null],
      children: [],
    }
    const freshTable: TableNode = {
      id: 0,
      version: 0,
      closed: false,
      type: 'table',
      align: ['left', null],
      children: [],
    }
    const state = createState()
    const adopted = adoptNode(oldTable, freshTable, state, false)
    expect(adopted).toBe(oldTable)
    expect(oldTable.version).toBe(0)
    expect(state.lastChanged).toBe(false)
    expect(state.contentChanged).toBe(false)
    expect(state.stats.reparsedNodeCount).toBe(0)

    const changedTable: TableNode = {
      id: 0,
      version: 0,
      closed: false,
      type: 'table',
      align: ['right', 'center'],
      children: [],
    }
    const changed = adoptNode(oldTable, changedTable, state, false)
    expect(changed).toBe(oldTable)
    expect(oldTable.align).toEqual(['right', 'center'])
    expect(oldTable.version).toBe(1)
    expect(state.lastChanged).toBe(true)
    expect(state.contentChanged).toBe(true)
    expect(state.stats.reparsedNodeCount).toBe(1)
  })

  it('container params 按 key/value 比较且值变化时正确更新', () => {
    const oldContainer: ContainerNode = {
      id: 9,
      version: 0,
      closed: false,
      type: 'container',
      name: 'note',
      title: null,
      params: { topic: 'why', level: '1' },
      children: [],
    }
    const sameContainer: ContainerNode = {
      id: 0,
      version: 0,
      closed: false,
      type: 'container',
      name: 'note',
      title: null,
      params: { topic: 'why', level: '1' },
      children: [],
    }
    const state = createState()
    expect(adoptNode(oldContainer, sameContainer, state, false)).toBe(oldContainer)
    expect(oldContainer.version).toBe(0)
    expect(state.lastChanged).toBe(false)
    expect(state.contentChanged).toBe(false)

    const changedContainer: ContainerNode = {
      id: 0,
      version: 0,
      closed: false,
      type: 'container',
      name: 'note',
      title: 'title',
      params: { topic: 'why', level: '2', extra: 'x' },
      children: [],
    }
    expect(adoptNode(oldContainer, changedContainer, state, false)).toBe(oldContainer)
    expect(oldContainer.title).toBe('title')
    expect(oldContainer.params).toEqual({ topic: 'why', level: '2', extra: 'x' })
    expect(oldContainer.version).toBe(1)
    expect(state.contentChanged).toBe(true)
    expect(state.stats.reparsedNodeCount).toBe(1)
  })

  it('old === fresh 直接返回且不产生变更信号', () => {
    const node: TextNode = { id: 1, version: 3, closed: false, type: 'text', value: 'x' }
    const state = createState()
    state.lastChanged = true
    const adopted = adoptNode(node, node, state, true)
    expect(adopted).toBe(node)
    expect(node.version).toBe(3)
    expect(state.lastChanged).toBe(false)
    expect(state.contentChanged).toBe(false)
    expect(state.stats.reparsedNodeCount).toBe(0)
  })

  it('old === fresh 快速跳过共享前缀节点且不重建数组', () => {
    const shared: TextNode = { id: 3, version: 0, closed: false, type: 'text', value: 'a' }
    const oldText: TextNode = { id: 4, version: 0, closed: false, type: 'text', value: 'b' }
    const oldChildren = [shared, oldText]
    const oldParagraph: ParagraphNode = {
      id: 2,
      version: 0,
      closed: false,
      type: 'paragraph',
      children: oldChildren,
    }
    const freshText: TextNode = { id: 0, version: 0, closed: false, type: 'text', value: 'b' }
    const freshParagraph: ParagraphNode = {
      id: 0,
      version: 0,
      closed: false,
      type: 'paragraph',
      children: [shared, freshText],
    }
    const state = createState()
    state.lastChanged = true
    const adopted = adoptNode(oldParagraph, freshParagraph, state, false)
    expect(adopted).toBe(oldParagraph)
    expect(oldParagraph.children).toBe(oldChildren)
    expect(oldParagraph.children[0]).toBe(shared)
    expect(oldParagraph.children[1]).toBe(oldText)
    expect(oldParagraph.version).toBe(0)
    expect(state.lastChanged).toBe(false)
    expect(state.contentChanged).toBe(false)
  })
})

function createState(): ReconcileState {
  return {
    nextId: 100,
    stats: {
      reparsedNodeCount: 0,
      createdNodeCount: 0,
      reparseCount: 0,
      parsedNodeCount: 0,
    },
    lastChanged: true,
  }
}

function expectAllClosed(nodes: readonly MarkdownNode[]): void {
  for (const node of nodes) {
    expect(node.closed).toBe(true)
    const children = (node as { children?: MarkdownNode[] }).children
    if (children !== undefined) expectAllClosed(children)
  }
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
